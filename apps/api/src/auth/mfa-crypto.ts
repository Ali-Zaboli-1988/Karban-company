import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const ENCRYPTION_VERSION = 'v1';
const ENCRYPTION_AAD = Buffer.from('karban-mfa-secret:v1', 'utf8');
const TOTP_PERIOD_SECONDS = 30;
const TOTP_DIGITS = 6;

export function parseMfaEncryptionKey(value: string | undefined): Buffer {
  if (!value || !/^[a-fA-F0-9]{64}$/.test(value)) {
    throw new Error('MFA_ENCRYPTION_KEY must be exactly 64 hexadecimal characters.');
  }
  return Buffer.from(value, 'hex');
}

export function generateTotpSecret(): string {
  return encodeBase32(randomBytes(20));
}

export function encodeBase32(input: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of input) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return output;
}

export function decodeBase32(input: string): Buffer {
  const normalized = input.toUpperCase().replace(/=+$/, '');
  if (!normalized || !/^[A-Z2-7]+$/.test(normalized)) {
    throw new Error('Invalid base32 secret.');
  }
  let bits = 0;
  let value = 0;
  const output: number[] = [];
  for (const character of normalized) {
    const index = BASE32_ALPHABET.indexOf(character);
    if (index < 0) throw new Error('Invalid base32 secret.');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      output.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  if (bits > 0 && (value & ((1 << bits) - 1)) !== 0) {
    throw new Error('Non-canonical base32 secret.');
  }
  return Buffer.from(output);
}

export function encryptTotpSecret(secret: string, key: Buffer): string {
  if (key.byteLength !== 32) throw new Error('MFA encryption key must be 32 bytes.');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(ENCRYPTION_AAD);
  const ciphertext = Buffer.concat([
    cipher.update(secret, 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return [
    ENCRYPTION_VERSION,
    iv.toString('base64url'),
    tag.toString('base64url'),
    ciphertext.toString('base64url'),
  ].join('.');
}

export function decryptTotpSecret(envelope: string, key: Buffer): string {
  if (key.byteLength !== 32) throw new Error('MFA encryption key must be 32 bytes.');
  const parts = envelope.split('.');
  if (parts.length !== 4 || parts[0] !== ENCRYPTION_VERSION) {
    throw new Error('Unsupported MFA secret envelope.');
  }
  const iv = Buffer.from(parts[1]!, 'base64url');
  const tag = Buffer.from(parts[2]!, 'base64url');
  const ciphertext = Buffer.from(parts[3]!, 'base64url');
  if (iv.byteLength !== 12 || tag.byteLength !== 16 || ciphertext.byteLength === 0) {
    throw new Error('Malformed MFA secret envelope.');
  }
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(ENCRYPTION_AAD);
  decipher.setAuthTag(tag);
  return Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]).toString('utf8');
}

export function generateTotpCode(secret: string, counter: number): string {
  if (!Number.isSafeInteger(counter) || counter < 0) throw new Error('Invalid TOTP counter.');
  const key = decodeBase32(secret);
  const counterBuffer = Buffer.alloc(8);
  counterBuffer.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac('sha1', key).update(counterBuffer).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const binary = (
    ((digest[offset]! & 0x7f) << 24) |
    ((digest[offset + 1]! & 0xff) << 16) |
    ((digest[offset + 2]! & 0xff) << 8) |
    (digest[offset + 3]! & 0xff)
  ) >>> 0;
  return String(binary % (10 ** TOTP_DIGITS)).padStart(TOTP_DIGITS, '0');
}

export function verifyTotpCode(
  secret: string,
  suppliedCode: string,
  nowMs = Date.now(),
  lastAcceptedCounter = -1,
): number | null {
  if (!/^\d{6}$/.test(suppliedCode) || !Number.isFinite(nowMs) || nowMs < 0) return null;
  const currentCounter = Math.floor(nowMs / 1000 / TOTP_PERIOD_SECONDS);
  for (const counter of [currentCounter - 1, currentCounter, currentCounter + 1]) {
    if (counter < 0 || counter <= lastAcceptedCounter) continue;
    const expected = Buffer.from(generateTotpCode(secret, counter), 'ascii');
    const provided = Buffer.from(suppliedCode, 'ascii');
    if (expected.byteLength === provided.byteLength && timingSafeEqual(expected, provided)) {
      return counter;
    }
  }
  return null;
}

export function generateRecoveryCodes(count = 10): string[] {
  if (!Number.isInteger(count) || count < 1 || count > 20) {
    throw new Error('Recovery code count must be between 1 and 20.');
  }
  return Array.from({ length: count }, () => {
    const value = randomBytes(12).toString('hex').toUpperCase();
    return value.match(/.{6}/g)!.join('-');
  });
}

export function normalizeRecoveryCode(value: string): string | null {
  const normalized = value.replace(/-/g, '').replace(/\s/g, '').toUpperCase();
  return /^[A-F0-9]{24}$/.test(normalized) ? normalized : null;
}

export function hashRecoveryCode(value: string): string | null {
  const normalized = normalizeRecoveryCode(value);
  if (!normalized) return null;
  return createHash('sha256').update(normalized, 'utf8').digest('hex');
}
