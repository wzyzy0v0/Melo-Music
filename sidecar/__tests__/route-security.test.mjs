import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { safeFetchRemote, isPrivateOrReservedIp } from '../security.mjs';

const sidecarDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN = 'route-security-test-token';

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHealth(baseUrl, child) {
  for (let i = 0; i < 60; i += 1) {
    if (child.exitCode !== null) throw new Error('sidecar exited early with ' + child.exitCode);
    try {
      const res = await fetch(baseUrl + '/api/health');
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('sidecar health timeout');
}

describe('v1.2.3 route-level security regressions', () => {
  let tempRoot;
  let allowedDir;
  let insideFile;
  let outsideFile;
  let sidecar;
  let sidecarBase;
  let ssrfServer;
  let ssrfPort;
  let ssrfHits = 0;
  let ssrfBase;
  let sidecarLogs = '';

  beforeAll(async () => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'melo-security-route-'));
    allowedDir = path.join(tempRoot, 'allowed');
    const outsideDir = path.join(tempRoot, 'outside');
    fs.mkdirSync(allowedDir, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
    insideFile = path.join(allowedDir, 'allowed.mp3');
    outsideFile = path.join(outsideDir, 'outside.mp3');
    fs.writeFileSync(insideFile, Buffer.from('ID3-allowed-audio-test'));
    fs.writeFileSync(outsideFile, Buffer.from('ID3-outside-secret'));

    ssrfServer = http.createServer((req, res) => {
      ssrfHits += 1;
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('private-service-secret');
    });
    await new Promise((resolve) => ssrfServer.listen(0, '127.0.0.1', resolve));
    ssrfPort = ssrfServer.address().port;
    ssrfBase = 'http://127.0.0.1:' + ssrfPort;

    const sidecarPort = await freePort();
    sidecarBase = 'http://127.0.0.1:' + sidecarPort;
    sidecar = spawn(process.execPath, [path.join(sidecarDir, 'server.mjs')], {
      cwd: sidecarDir,
      windowsHide: true,
      env: {
        ...process.env,
        LOCALAPPDATA: tempRoot,
        MELO_SIDECAR_PORT: String(sidecarPort),
        MELO_SIDECAR_TOKEN: TOKEN,
        MELO_VAULT_KEY: 'a'.repeat(64),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    sidecar.stdout.on('data', (d) => { sidecarLogs += String(d); });
    sidecar.stderr.on('data', (d) => { sidecarLogs += String(d); });
    await waitForHealth(sidecarBase, sidecar);
  }, 30000);

  afterAll(async () => {
    if (sidecar && sidecar.exitCode === null) {
      sidecar.kill();
      await Promise.race([
        new Promise((resolve) => sidecar.once('exit', resolve)),
        new Promise((resolve) => setTimeout(resolve, 2000)),
      ]);
    }
    if (ssrfServer) await new Promise((resolve) => ssrfServer.close(resolve));
    if (tempRoot) {
      for (let i = 0; i < 4; i += 1) {
        try { fs.rmSync(tempRoot, { recursive: true, force: true }); break; }
        catch { await new Promise((r) => setTimeout(r, 150)); }
      }
    }
  });

  it('blocks unauthenticated requests with 403 before allowlist or SSRF logic', async () => {
    const local = await fetch(sidecarBase + '/api/local-audio?path=' + encodeURIComponent(insideFile));
    expect(local.status).toBe(403);
    const ssrf = await fetch(sidecarBase + '/api/cover-proxy?url=' + encodeURIComponent(ssrfBase + '/secret'));
    expect(ssrf.status).toBe(403);
    expect(ssrfHits).toBe(0);
    expect(sidecarLogs).toContain('Melo Sidecar');
  });

  it('/api/local-audio is fail-closed: empty allowlist, outside dir and traversal all return 403', async () => {
    const headers = { 'X-Melo-Token': TOKEN };
    const beforeRegister = await fetch(
      sidecarBase + '/api/local-audio?path=' + encodeURIComponent(insideFile),
      { headers }
    );
    expect(beforeRegister.status).toBe(403);

    const register = await fetch(sidecarBase + '/api/local-dirs', {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ dirs: [allowedDir] }),
    });
    expect(register.status).toBe(200);
    expect(await register.json()).toEqual({ ok: true, count: 1 });

    const inside = await fetch(
      sidecarBase + '/api/local-audio?path=' + encodeURIComponent(insideFile),
      { headers }
    );
    expect(inside.status).toBe(200);
    expect(await inside.text()).toBe('ID3-allowed-audio-test');

    const outside = await fetch(
      sidecarBase + '/api/local-audio?path=' + encodeURIComponent(outsideFile),
      { headers }
    );
    expect(outside.status).toBe(403);

    const traversal = path.join(allowedDir, '..', 'outside', 'outside.mp3');
    const escaped = await fetch(
      sidecarBase + '/api/local-audio?path=' + encodeURIComponent(traversal),
      { headers }
    );
    expect(escaped.status).toBe(403);
  });

  it('safeFetchRemote blocks literal loopback, localhost DNS and cloud metadata without opening a socket', async () => {
    const hitsBefore = ssrfHits;
    await expect(
      safeFetchRemote(ssrfBase + '/metadata', { requireCoverHost: false, timeoutMs: 2000 })
    ).rejects.toThrow(/Private IP blocked/i);
    await expect(
      safeFetchRemote('http://localhost:' + ssrfPort + '/metadata', { requireCoverHost: false, timeoutMs: 2000 })
    ).rejects.toThrow(/private IP blocked/i);
    await expect(
      safeFetchRemote('http://169.254.169.254/latest/meta-data/', { requireCoverHost: false, timeoutMs: 2000 })
    ).rejects.toThrow(/Private IP blocked/i);
    await new Promise((r) => setTimeout(r, 120));
    expect(ssrfHits).toBe(hitsBefore);
    expect(isPrivateOrReservedIp('100.64.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('8.8.8.8')).toBe(false);
  });

  it('LX isolated worker routes lx.request through safeFetchRemote and never touches a loopback service', async () => {
    const privateUrl = ssrfBase + '/lx-private';
    const script = [
      '/** @name SSRF Guard Probe */',
      'const lx = globalThis.lx;',
      'lx.on(lx.EVENT_NAMES.request, () => new Promise((resolve, reject) => {',
      '  lx.request(' + JSON.stringify(privateUrl) + ', {}, (err) => {',
      '    if (err) reject(err);',
      "    else resolve('https://example.com/not-reached.mp3');",
      '  });',
      '}));',
      "lx.send(lx.EVENT_NAMES.inited, { status: true, sources: { wy: { name: 'WY', type: 'music', qualitys: ['128k'] } } });",
    ].join('\n');
    const headers = { 'X-Melo-Token': TOKEN, 'Content-Type': 'application/json' };
    const importedRes = await fetch(sidecarBase + '/api/lx/import', {
      method: 'POST',
      headers,
      body: JSON.stringify({ script, filename: 'ssrf-guard-probe.js' }),
    });
    const imported = await importedRes.json();
    expect(importedRes.status).toBe(200);
    expect(imported.source && imported.source.status).toBe('ready');

    const hitsBefore = ssrfHits;
    const resolveRes = await fetch(sidecarBase + '/api/lx/music-url', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        sourceId: imported.source.id,
        platform: 'wy',
        quality: '128k',
        musicInfo: { songmid: '1', id: '1', interval: 180 },
      }),
    });
    const resolved = await resolveRes.json();
    expect(resolveRes.status).toBe(500);
    expect(resolved.ok).toBe(false);
    expect(String(resolved.error || '')).toMatch(/blocked|not allowed|private/i);
    await new Promise((r) => setTimeout(r, 120));
    expect(ssrfHits).toBe(hitsBefore);
    console.info('[route-security] observed logs:', JSON.stringify({ sidecarLogs: sidecarLogs.trim().split(/\r?\n/).slice(0, 8), ssrfHits }));
  }, 15000);
});

