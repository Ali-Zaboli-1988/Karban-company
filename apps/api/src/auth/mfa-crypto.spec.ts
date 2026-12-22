import {
  decodeBase32,
  decryptTotpSecret,
  encodeBase32,
  encryptTotpSecret,
  generateRecoveryCodes,
  generateTotpCode,
  generateTotpSecret,
  hashRecoveryCode,
  parseMfaEncryptionKey,
  verifyTotpCode,
} from './mfa-crypto.js';

describe('MFA cryptographic primitives', () => {
  it('round-trips canonical Base32 values', () => {
    const original = Buffer.from('12345678901234567890', 'utf8');
    const encoded = encodeBase32(original);

    expect(encoded).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(decodeBase32(encoded)).toEqual(original);
  });

  it('rejects malformed or non-canonical Base32 input', () => {
    expect(() => decodeBase32('INVALID0')).toThrow('Invalid base32 secret.');
    expect(() => decodeBase32('MZ')).toThrow('Non-canonical base32 secret.');
  });

  it('generates a fresh 160-bit Base32 TOTP secret', () => {
    const first = generateTotpSecret();
    const second = generateTotpSecret();

    expect(first).toMatch(/^[A-Z2-7]+$/);
    expect(decodeBase32(first)).toHaveLength(20);
    expect(second).not.toBe(first);
  });

  it('matches the RFC 6238 SHA-1 test vector for six digits', () => {
    const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

    expect(generateTotpCode(secret, 1)).toBe('287082');
    expect(verifyTotpCode(secret, '287082', 59_000)).toBe(1);
  });

  it('accepts one adjacent time step but rejects an already accepted counter', () => {
    const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

    expect(verifyTotpCode(secret, generateTotpCode(secret, 0), 30_000)).toBe(0);
    expect(verifyTotpCode(secret, generateTotpCode(secret, 2), 30_000)).toBe(2);
    expect(verifyTotpCode(secret, generateTotpCode(secret, 1), 59_000, 1)).toBeNull();
    expect(verifyTotpCode(secret, '000000', 59_000)).toBeNull();
    expect(verifyTotpCode(secret, '12345', 59_000)).toBeNull();
  });

  it('encrypts TOTP secrets with authenticated AES-256-GCM envelopes', () => {
    const key = Buffer.from('11'.repeat(32), 'hex');
    const envelope = encryptTotpSecret('JBSWY3DPEHPK3PXP', key);

    expect(envelope).toMatch(/^v1\./);
    expect(decryptTotpSecret(envelope, key)).toBe('JBSWY3DPEHPK3PXP');
    expect(decryptTotpSecret(encryptTotpSecret('JBSWY3DPEHPK3PXP', key), key))
      .toBe('JBSWY3DPEHPK3PXP');
  });

  it('rejects altered ciphertext, wrong encryption keys and malformed envelopes', () => {
    const key = Buffer.from('22'.repeat(32), 'hex');
    const otherKey = Buffer.from('33'.repeat(32), 'hex');
    const envelope = encryptTotpSecret('JBSWY3DPEHPK3PXP', key);
    const parts = envelope.split('.');
    parts[3] = (parts[3] ?? '') + 'AA';

    expect(() => decryptTotpSecret(parts.join('.'), key)).toThrow();
    expect(() => decryptTotpSecret(envelope, otherKey)).toThrow();
    expect(() => decryptTotpSecret('v2.invalid.invalid.invalid', key))
      .toThrow('Unsupported MFA secret envelope.');
  });

  it('accepts only an exact 32-byte hexadecimal encryption key', () => {
    expect(parseMfaEncryptionKey('ab'.repeat(32))).toHaveLength(32);
    expect(() => parseMfaEncryptionKey(undefined)).toThrow('MFA_ENCRYPTION_KEY must be exactly 64 hexadecimal characters.');
    expect(() => parseMfaEncryptionKey('ab'.repeat(31))).toThrow('MFA_ENCRYPTION_KEY must be exactly 64 hexadecimal characters.');
    expect(() => parseMfaEncryptionKey('zz'.repeat(32))).toThrow('MFA_ENCRYPTION_KEY must be exactly 64 hexadecimal characters.');
  });

  it('generates unique high-entropy recovery codes and stores only normalized hashes', () => {
    const codes = generateRecoveryCodes();

    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    expect(codes.every((code) => /^[A-F0-9]{6}(?:-[A-F0-9]{6}){3}$/.test(code))).toBe(true);
    expect(hashRecoveryCode(codes[0]!)).toMatch(/^[a-f0-9]{64}$/);
    expect(hashRecoveryCode(codes[0]!)).toBe(hashRecoveryCode(codes[0]!.replace(/-/g, '').toLowerCase()));
    expect(hashRecoveryCode('not-a-recovery-code')).toBeNull();
  });
});
