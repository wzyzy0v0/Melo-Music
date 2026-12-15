import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ensureDir } from './paths.mjs';

const ENVELOPE_MAGIC = 'aes-256-gcm-dpapi-v1';

function getVaultKeyBuffer() {
  const hexKey = String(process.env.MELO_VAULT_KEY || '').trim();
  if (!/^[0-9a-fA-F]{64}$/.test(hexKey)) return null;
  return Buffer.from(hexKey, 'hex');
}

export function encryptJsonPayload(value, keyBuf = getVaultKeyBuffer()) {
  if (!keyBuf) return JSON.stringify(value, null, 2);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyBuf, iv);
  const plaintext = Buffer.from(JSON.stringify(value), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return JSON.stringify(
    {
      __melo_enc: ENVELOPE_MAGIC,
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      data: encrypted.toString('base64'),
    },
    null,
    2
  );
}

export function decryptJsonPayload(rawText, keyBuf = getVaultKeyBuffer()) {
  const parsed = JSON.parse(rawText);
  if (parsed && typeof parsed === 'object' && parsed.__melo_enc === ENVELOPE_MAGIC) {
    if (!keyBuf) {
      throw new Error('Encrypted credential file cannot be decrypted without vault key');
    }
    const iv = Buffer.from(String(parsed.iv || ''), 'base64');
    const tag = Buffer.from(String(parsed.tag || ''), 'base64');
    const data = Buffer.from(String(parsed.data || ''), 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', keyBuf, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
    return { value: JSON.parse(decrypted.toString('utf8')), wasPlaintext: false };
  }
  return { value: parsed, wasPlaintext: true };
}

/**
 * Write credentials atomically; encrypted with DPAPI-protected vault key when available.
 */
export function writeSecretJson(filePath, value) {
  ensureDir(path.dirname(filePath));
  const payload = encryptJsonPayload(value);
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, payload, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

/**
 * Read credentials from disk. If a legacy plaintext JSON file is found while DPAPI vault key
 * is active, it is automatically re-encrypted in place so plaintext is removed from disk.
 */
export function readSecretJson(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) return fallback;
    const keyBuf = getVaultKeyBuffer();
    const { value, wasPlaintext } = decryptJsonPayload(raw, keyBuf);
    if (wasPlaintext && keyBuf) {
      try {
        writeSecretJson(filePath, value);
      } catch {
        // Non-fatal migration write error
      }
    }
    return value;
  } catch {
    return fallback;
  }
}
