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

function isPlaintextDevAllowed() {
  return String(process.env.MELO_ALLOW_PLAINTEXT_DEV || '').trim() === '1';
}

function isFileEncryptedEnvelope(filePath) {
  try {
    if (!fs.existsSync(filePath)) return false;
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    return Boolean(parsed && typeof parsed === 'object' && parsed.__melo_enc === ENVELOPE_MAGIC);
  } catch {
    return false;
  }
}

export function encryptJsonPayload(value, keyBuf = getVaultKeyBuffer()) {
  if (!keyBuf) {
    throw new Error('Vault key missing: refusing to serialize plaintext credentials');
  }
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
 * Write credentials atomically with fsync.
 * NEVER writes plaintext unless MELO_ALLOW_PLAINTEXT_DEV=1 AND target is not already encrypted.
 */
export function writeSecretJson(filePath, value) {
  ensureDir(path.dirname(filePath));
  const keyBuf = getVaultKeyBuffer();
  if (!keyBuf) {
    if (isFileEncryptedEnvelope(filePath)) {
      throw new Error('Vault key unavailable: refusing to overwrite existing encrypted credentials');
    }
    if (!isPlaintextDevAllowed()) {
      throw new Error('Vault key unavailable: refusing to store credentials in plaintext');
    }
    console.warn(`[Melo Vault] DEV mode plaintext write enabled for ${path.basename(filePath)}`);
    const tmpPath = `${filePath}.tmp`;
    const fd = fs.openSync(tmpPath, 'w');
    try {
      fs.writeFileSync(fd, JSON.stringify(value, null, 2), 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmpPath, filePath);
    return;
  }

  const payload = encryptJsonPayload(value, keyBuf);
  const tmpPath = `${filePath}.tmp`;
  const fd = fs.openSync(tmpPath, 'w');
  try {
    fs.writeFileSync(fd, payload, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpPath, filePath);
}

/**
 * Read credentials from disk.
 * - If encrypted and decryption fails, logs an explicit error and preserves the file untouched.
 * - If legacy plaintext is found while vault key is active, atomically encrypts it in place.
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
      } catch (err) {
        console.warn(`[Melo Vault] Plaintext migration failed for ${path.basename(filePath)}:`, err?.message);
      }
    }
    return value;
  } catch (err) {
    console.error(
      `[Melo Vault] Failed to decrypt ${path.basename(filePath)} (original file preserved):`,
      err?.message || err
    );
    return fallback;
  }
}
