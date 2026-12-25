import { createHash } from 'node:crypto';

const NONCE_DOMAIN = 'KARBANCO:DELETION-APPROVAL-REPLAY-NONCE:V1\n';
const NONCE_PATTERN = /^[A-Za-z0-9_-]{22,128}$/;

/** Hashes a high-entropy base64url nonce before it is persisted as a tombstone. */
export function hashDeletionApprovalReplayNonce(nonce: string): string {
  if (typeof nonce !== 'string' || !NONCE_PATTERN.test(nonce)) {
    throw new Error('nonce_invalid');
  }
  return createHash('sha256').update(NONCE_DOMAIN + nonce, 'utf8').digest('hex');
}
