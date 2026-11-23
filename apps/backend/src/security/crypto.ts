import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

let cachedKey: Buffer | null = null;

function getSecretKey(dataDir: string): Buffer {
  if (cachedKey) return cachedKey;

  const envKey = process.env.APP_SECRET_KEY;
  if (envKey && envKey.trim().length > 0) {
    cachedKey = crypto.createHash('sha256').update(envKey.trim()).digest();
    return cachedKey;
  }

  fs.mkdirSync(dataDir, { recursive: true });
  const keyFile = path.join(dataDir, '.secret.key');
  if (fs.existsSync(keyFile)) {
    const hex = fs.readFileSync(keyFile, 'utf8').trim();
    if (hex.length === 64) {
      cachedKey = Buffer.from(hex, 'hex');
      return cachedKey;
    }
  }

  const generated = crypto.randomBytes(32);
  fs.writeFileSync(keyFile, generated.toString('hex'), { mode: 0o600 });
  cachedKey = generated;
  return cachedKey;
}

export function encryptText(plainText: string, dataDir: string): string {
  const key = getSecretKey(dataDir);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptText(cipherText: string, dataDir: string): string {
  if (!cipherText.startsWith('enc:v1:')) {
    return cipherText;
  }
  const parts = cipherText.split(':');
  if (parts.length !== 5) return '';
  const [, , ivB64, tagB64, dataB64] = parts;
  const key = getSecretKey(dataDir);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataB64, 'base64')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

export function maskSecretValue(value: string): string {
  if (!value) return '';
  if (value.length <= 6) return '******';
  return `${value.slice(0, 3)}****${value.slice(-4)}`;
}

const SENSITIVE_HEADER_PATTERN = /(key|token|auth|secret|password|cookie|signature)/i;

export function maskHeadersForAudit(
  headers: Record<string, string>,
  explicitSecretKeys: Set<string> = new Set()
): Record<string, string> {
  const lowerSecrets = new Set(Array.from(explicitSecretKeys).map((k) => k.toLowerCase()));
  const masked: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    const isSensitive = lowerSecrets.has(k.toLowerCase()) || SENSITIVE_HEADER_PATTERN.test(k);
    masked[k] = isSensitive ? maskSecretValue(v) : v;
  }
  return masked;
}
