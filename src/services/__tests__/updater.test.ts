import { describe, it, expect } from 'vitest';
import {
  isMatchingInstallerAsset,
  isTrustedDownloadUrl,
  isTrustedReleaseUrl,
  parseSha256Sums,
} from '../updater';

describe('updater origin, asset, and SHA256 verification', () => {
  it('accepts only official GitHub release and download URLs', () => {
    expect(isTrustedReleaseUrl('https://github.com/wzyzy0v0/Melo-Music/releases')).toBe(true);
    expect(
      isTrustedReleaseUrl('https://github.com/wzyzy0v0/Melo-Music/releases/tag/v1.5.1')
    ).toBe(true);
    expect(
      isTrustedDownloadUrl(
        'https://github.com/wzyzy0v0/Melo-Music/releases/download/v1.5.1/Melo-Setup-1.5.1-x64.exe'
      )
    ).toBe(true);

    // Reject untrusted domains, HTTP, other repos, or traversal
    expect(isTrustedReleaseUrl('http://github.com/wzyzy0v0/Melo-Music/releases')).toBe(false);
    expect(isTrustedReleaseUrl('https://evil.example/wzyzy0v0/Melo-Music/releases')).toBe(false);
    expect(isTrustedReleaseUrl('https://github.com/attacker/Melo-Music/releases')).toBe(false);
    expect(
      isTrustedDownloadUrl(
        'https://github.com/wzyzy0v0/Melo-Music/releases/download/../../evil/Melo.exe'
      )
    ).toBe(false);
    expect(
      isTrustedDownloadUrl('https://github.com/wzyzy0v0/Melo-Music/releases/tag/v1.5.1')
    ).toBe(false);
  });

  it('validates installer asset filename against target version and .exe extension', () => {
    expect(isMatchingInstallerAsset('Melo-Setup-1.5.1-x64.exe', 'v1.5.1')).toBe(true);
    expect(isMatchingInstallerAsset('Melo-Setup-1.5.0-x64.exe', 'v1.5.1')).toBe(false);
    expect(isMatchingInstallerAsset('Melo-Setup-1.5.1-x64.zip', 'v1.5.1')).toBe(false);
    expect(isMatchingInstallerAsset('../Melo-Setup-1.5.1-x64.exe', 'v1.5.1')).toBe(false);
  });

  it('parses SHA256SUMS.txt across standard and binary-asterisk formats', () => {
    const hashA = 'a'.repeat(64);
    const hashB = 'B'.repeat(64);
    const sample = [
      '\uFEFF# Melo release checksums',
      `${hashA}  Melo-Setup-1.5.1-x64.exe`,
      `${hashB} *dist-release/Melo-Portable-1.5.1-win-x64.zip`,
    ].join('\n');

    expect(parseSha256Sums(sample, 'Melo-Setup-1.5.1-x64.exe')).toBe(hashA);
    expect(parseSha256Sums(sample, 'Melo-Portable-1.5.1-win-x64.zip')).toBe(hashB.toLowerCase());
    expect(parseSha256Sums(sample, 'Melo-Setup-1.5.2-x64.exe')).toBeNull();
    expect(parseSha256Sums('not-a-valid-hash  Melo-Setup-1.5.1-x64.exe', 'Melo-Setup-1.5.1-x64.exe')).toBeNull();
  });
});
