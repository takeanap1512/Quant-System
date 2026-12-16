import { signaturePayload } from '@qts/shared';
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'crypto';

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function randomToken(bytes: number): string {
  return randomBytes(bytes).toString('hex');
}

function parseKey(masterKeyHex: string): Buffer {
  const key = Buffer.from(masterKeyHex, 'hex');
  if (key.length !== 32) {
    throw new Error('API_SECRET_MASTER_KEY must be 32 bytes encoded as 64 hex characters');
  }
  return key;
}

/** AES-256-GCM. Output format: iv.tag.ciphertext, each base64. */
export function encryptSecret(plaintext: string, masterKeyHex: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', parseKey(masterKeyHex), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), ciphertext].map((b) => b.toString('base64')).join('.');
}

export function decryptSecret(encoded: string, masterKeyHex: string): string {
  const [iv, tag, ciphertext] = encoded.split('.').map((part) => Buffer.from(part, 'base64'));
  const decipher = createDecipheriv('aes-256-gcm', parseKey(masterKeyHex), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

/** Hex HMAC-SHA256 over the canonical signature payload (see signaturePayload in @qts/shared). */
export function signRequest(secret: string, timestamp: string | number, method: string, pathWithQuery: string, body = ''): string {
  return createHmac('sha256', secret).update(signaturePayload(timestamp, method, pathWithQuery, body)).digest('hex');
}
