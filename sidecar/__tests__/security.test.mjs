import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { isAllowedCoverHost, isPrivateOrReservedIp } from '../security.mjs';
import { encryptJsonPayload, decryptJsonPayload, readSecretJson } from '../secret-store.mjs';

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
});
