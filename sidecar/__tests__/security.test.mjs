import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { isAllowedCoverHost, isAllowedLocalHost, isPrivateOrReservedIp, sidecarAuthMiddleware } from '../security.mjs';
import { encryptJsonPayload, decryptJsonPayload, readSecretJson, writeSecretJson } from '../secret-store.mjs';
import { getSanitizedChildEnv } from '../paths.mjs';
import { stripSidecarToken } from '../../src/services/api';

describe('sidecar cover-proxy SSRF defense', () => {
  it('allows trusted music cover CDNs and blocks arbitrary hosts or raw IPs', () => {
    expect(isAllowedCoverHost('p1.music.126.net')).toBe(true);
    expect(isAllowedCoverHost('y.gtimg.cn')).toBe(true);
    expect(isAllowedCoverHost('is1-ssl.mzstatic.com')).toBe(true);
    expect(isAllowedCoverHost('127.0.0.1')).toBe(false);
    expect(isAllowedCoverHost('internal.corp.local')).toBe(false);
    expect(isAllowedCoverHost('evil-music.126.net.attacker.com')).toBe(false);
  });

  it('blocks private, loopback, link-local, and IPv4-mapped IPv6 addresses', () => {
    expect(isPrivateOrReservedIp('127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('10.0.0.5')).toBe(true);
    expect(isPrivateOrReservedIp('172.16.4.1')).toBe(true);
    expect(isPrivateOrReservedIp('192.168.1.1')).toBe(true);
    expect(isPrivateOrReservedIp('169.254.169.254')).toBe(true);
    expect(isPrivateOrReservedIp('::1')).toBe(true);
    expect(isPrivateOrReservedIp('::ffff:127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('fc00::1')).toBe(true);
    expect(isPrivateOrReservedIp('fe80::1')).toBe(true);
    expect(isPrivateOrReservedIp('8.8.8.8')).toBe(false);
    expect(isPrivateOrReservedIp('114.114.114.114')).toBe(false);
  });

  it('validates local Host header and fails closed when MELO_SIDECAR_TOKEN is unset', () => {
    expect(isAllowedLocalHost('127.0.0.1:41921')).toBe(true);
    expect(isAllowedLocalHost('localhost:41921')).toBe(true);
    expect(isAllowedLocalHost('[::1]:41921')).toBe(true);
    expect(isAllowedLocalHost('evil.example:41921')).toBe(false);
    expect(isAllowedLocalHost('')).toBe(false);

    const makeRes = () => {
      const out = { statusCode: 200, body: null };
      return {
        out,
        status(code) { out.statusCode = code; return this; },
        json(payload) { out.body = payload; return this; },
      };
    };

    const prevToken = process.env.MELO_SIDECAR_TOKEN;
    const prevDev = process.env.MELO_ALLOW_INSECURE_DEV;
    try {
      delete process.env.MELO_SIDECAR_TOKEN;
      delete process.env.MELO_ALLOW_INSECURE_DEV;

      let nextCalled = false;
      const r1 = makeRes();
      sidecarAuthMiddleware({ method: 'GET', path: '/api/cache/stats', headers: { host: '127.0.0.1:41921' } }, r1, () => { nextCalled = true; });
      expect(nextCalled).toBe(false);
      expect(r1.out.statusCode).toBe(403);

      const r2 = makeRes();
      sidecarAuthMiddleware({ method: 'GET', path: '/api/health', headers: { host: 'evil.example:41921' } }, r2, () => { nextCalled = true; });
      expect(nextCalled).toBe(false);
      expect(r2.out.statusCode).toBe(403);
    } finally {
      if (prevToken === undefined) delete process.env.MELO_SIDECAR_TOKEN; else process.env.MELO_SIDECAR_TOKEN = prevToken;
      if (prevDev === undefined) delete process.env.MELO_ALLOW_INSECURE_DEV; else process.env.MELO_ALLOW_INSECURE_DEV = prevDev;
    }
  });
});

describe('sidecar secret-store DPAPI-backed AES-256-GCM encryption', () => {
  it('round-trips encrypted JSON and auto-migrates legacy plaintext on read', () => {
    const key = crypto.randomBytes(32);
    const enc = encryptJsonPayload({ cookie: 'MUSIC_U=secret123' }, key);
    expect(enc).not.toContain('secret123');
    const dec = decryptJsonPayload(enc, key);
    expect(dec.wasPlaintext).toBe(false);
    expect(dec.value).toEqual({ cookie: 'MUSIC_U=secret123' });

    const tmpFile = path.join(os.tmpdir(), `melo-secret-test-${Date.now()}.json`);
    fs.writeFileSync(tmpFile, JSON.stringify({ cookie: 'OLD_PLAIN=abc' }), 'utf8');
    const prevKey = process.env.MELO_VAULT_KEY;
    try {
      process.env.MELO_VAULT_KEY = key.toString('hex');
      const loaded = readSecretJson(tmpFile, {});
      expect(loaded).toEqual({ cookie: 'OLD_PLAIN=abc' });
      const diskAfter = fs.readFileSync(tmpFile, 'utf8');
      expect(diskAfter).not.toContain('OLD_PLAIN=abc');
      expect(diskAfter).toContain('aes-256-gcm-dpapi-v1');
    } finally {
      if (prevKey === undefined) delete process.env.MELO_VAULT_KEY;
      else process.env.MELO_VAULT_KEY = prevKey;
      try { fs.unlinkSync(tmpFile); } catch {}
    }
  });

  it('refuses to write plaintext when MELO_VAULT_KEY is missing and never overwrites existing ciphertext', () => {
    const key = crypto.randomBytes(32);
    const tmpFile = path.join(os.tmpdir(), `melo-secret-nokey-${Date.now()}.json`);
    const prevKey = process.env.MELO_VAULT_KEY;
    const prevDev = process.env.MELO_ALLOW_PLAINTEXT_DEV;
    try {
      process.env.MELO_VAULT_KEY = key.toString('hex');
      writeSecretJson(tmpFile, { cookie: 'TOP_SECRET=1' });
      const originalCiphertext = fs.readFileSync(tmpFile, 'utf8');
      expect(originalCiphertext).toContain('aes-256-gcm-dpapi-v1');

      delete process.env.MELO_VAULT_KEY;
      delete process.env.MELO_ALLOW_PLAINTEXT_DEV;
      expect(() => writeSecretJson(tmpFile, { cookie: 'OVERWRITE' })).toThrow(/Vault key unavailable/i);
      expect(fs.readFileSync(tmpFile, 'utf8')).toBe(originalCiphertext);

      // Even with MELO_ALLOW_PLAINTEXT_DEV=1, never downgrade existing ciphertext on disk
      process.env.MELO_ALLOW_PLAINTEXT_DEV = '1';
      expect(() => writeSecretJson(tmpFile, { cookie: 'DOWNGRADE' })).toThrow(/Vault key unavailable|encrypted/i);
      expect(fs.readFileSync(tmpFile, 'utf8')).toBe(originalCiphertext);

      // Brand-new file without key and without dev flag must also refuse plaintext
      delete process.env.MELO_ALLOW_PLAINTEXT_DEV;
      const freshFile = `${tmpFile}.fresh.json`;
      expect(() => writeSecretJson(freshFile, { cookie: 'FRESH' })).toThrow(/MELO_VAULT_KEY|plaintext/i);
      expect(fs.existsSync(freshFile)).toBe(false);
    } finally {
      if (prevKey === undefined) delete process.env.MELO_VAULT_KEY;
      else process.env.MELO_VAULT_KEY = prevKey;
      if (prevDev === undefined) delete process.env.MELO_ALLOW_PLAINTEXT_DEV;
      else process.env.MELO_ALLOW_PLAINTEXT_DEV = prevDev;
      try { fs.unlinkSync(tmpFile); } catch {}
    }
  });

  it('preserves ciphertext file on disk when decryption fails with wrong key', () => {
    const key1 = crypto.randomBytes(32);
    const key2 = crypto.randomBytes(32);
    const tmpFile = path.join(os.tmpdir(), `melo-secret-wrongkey-${Date.now()}.json`);
    const prevKey = process.env.MELO_VAULT_KEY;
    try {
      process.env.MELO_VAULT_KEY = key1.toString('hex');
      writeSecretJson(tmpFile, { cookie: 'KEEP_ME' });
      const cipherBefore = fs.readFileSync(tmpFile, 'utf8');

      process.env.MELO_VAULT_KEY = key2.toString('hex');
      const fallback = readSecretJson(tmpFile, { fallback: true });
      expect(fallback).toEqual({ fallback: true });
      expect(fs.readFileSync(tmpFile, 'utf8')).toBe(cipherBefore);
    } finally {
      if (prevKey === undefined) delete process.env.MELO_VAULT_KEY;
      else process.env.MELO_VAULT_KEY = prevKey;
      try { fs.unlinkSync(tmpFile); } catch {}
    }
  });
});

describe('child process env sanitization and URL token stripping', () => {
  it('strips sensitive sidecar secrets from child process env', () => {
    const prevVault = process.env.MELO_VAULT_KEY;
    const prevToken = process.env.MELO_SIDECAR_TOKEN;
    try {
      process.env.MELO_VAULT_KEY = 'deadbeef'.repeat(8);
      process.env.MELO_SIDECAR_TOKEN = 'secret-token-123';
      const childEnv = getSanitizedChildEnv({ CUSTOM_FLAG: '1' });
      expect(childEnv.MELO_VAULT_KEY).toBeUndefined();
      expect(childEnv.MELO_SIDECAR_TOKEN).toBeUndefined();
      expect(childEnv.CUSTOM_FLAG).toBe('1');
    } finally {
      if (prevVault === undefined) delete process.env.MELO_VAULT_KEY; else process.env.MELO_VAULT_KEY = prevVault;
      if (prevToken === undefined) delete process.env.MELO_SIDECAR_TOKEN; else process.env.MELO_SIDECAR_TOKEN = prevToken;
    }
  });

  it('strips sidecar token query parameter from persisted local URLs', () => {
    expect(
      stripSidecarToken('http://127.0.0.1:41920/api/cover-proxy?url=https%3A%2F%2Fa.b%2Fc.jpg&token=abc123')
    ).toBe('http://127.0.0.1:41920/api/cover-proxy?url=https%3A%2F%2Fa.b%2Fc.jpg');
    expect(
      stripSidecarToken('http://127.0.0.1:41920/api/audio-proxy?token=abc123')
    ).toBe('http://127.0.0.1:41920/api/audio-proxy');
    expect(
      stripSidecarToken('https://p1.music.126.net/cover.jpg?param=200y200')
    ).toBe('https://p1.music.126.net/cover.jpg?param=200y200');
  });
});
