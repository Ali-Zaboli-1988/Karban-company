import { describe, expect, it } from 'vitest';
import { hashDeletionApprovalReplayNonce } from './deletion-governance-replay-tombstone';

describe('deletion approval replay tombstone nonce hash — Stage 202', () => {
  it('produces a stable SHA-256 digest for the same valid nonce', () => {
    const nonce = '0123456789abcdefghijklmnopqrstuv';
    const first = hashDeletionApprovalReplayNonce(nonce);
    expect(first).toBe(hashDeletionApprovalReplayNonce(nonce));
    expect(first).toMatch(/^[a-f0-9]{64}$/);
  });

  it('produces different digests for different nonces', () => {
    expect(hashDeletionApprovalReplayNonce('0123456789abcdefghijklmnopqrstuv'))
      .not.toBe(hashDeletionApprovalReplayNonce('1123456789abcdefghijklmnopqrstuv'));
  });

  it.each(['', 'short', 'contains spaces 1234567890123', 'contains/slash/and?query'])('rejects malformed nonce input %j', (nonce) => {
    expect(() => hashDeletionApprovalReplayNonce(nonce)).toThrow('nonce_invalid');
  });
});
