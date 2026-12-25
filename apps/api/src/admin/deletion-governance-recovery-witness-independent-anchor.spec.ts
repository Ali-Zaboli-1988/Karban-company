import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createSignedRecoveryWitnessSegmentAnchor, hashSignedRecoveryWitnessSegmentAnchor,
  verifySignedRecoveryWitnessSegmentAnchor } from './deletion-governance-recovery-witness-independent-anchor.js';

const pair = generateKeyPairSync('ed25519');
const input = { anchorId: randomUUID(), authorityId: 'authority-a', segmentCount: 2, generation: 257,
  headEventHash: 'a'.repeat(64), headCheckpointHash: 'b'.repeat(64), checkpointId: randomUUID(),
  previousAnchorHash: 'c'.repeat(64), issuedAt: '2026-12-26T00:00:00.000Z', keyId: 'independent-anchor-key',
  privateKeyPem: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() };

describe('independent segmented recovery anchors — Stage 224', () => {
  it('creates and verifies a signed terminal anchor', () => {
    const anchor = createSignedRecoveryWitnessSegmentAnchor(input);
    expect(verifySignedRecoveryWitnessSegmentAnchor(anchor, pair.publicKey.export({ type: 'spki', format: 'pem' }).toString())).toBe(true);
    expect(anchor.anchorHash).toBe(hashSignedRecoveryWitnessSegmentAnchor(anchor));
  });
  it('rejects tampering with the terminal event hash', () => {
    const anchor = createSignedRecoveryWitnessSegmentAnchor(input);
    expect(verifySignedRecoveryWitnessSegmentAnchor({ ...anchor, headEventHash: 'd'.repeat(64) },
      pair.publicKey.export({ type: 'spki', format: 'pem' }).toString())).toBe(false);
  });
  it('rejects tampering with the signature or predecessor anchor', () => {
    const anchor = createSignedRecoveryWitnessSegmentAnchor(input);
    const publicKey = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    expect(verifySignedRecoveryWitnessSegmentAnchor({ ...anchor, signatureBase64: Buffer.alloc(64).toString('base64') }, publicKey)).toBe(false);
    expect(verifySignedRecoveryWitnessSegmentAnchor({ ...anchor, previousAnchorHash: 'e'.repeat(64) }, publicKey)).toBe(false);
  });
  it('rejects malformed anchor generation and hash fields', () => {
    expect(() => createSignedRecoveryWitnessSegmentAnchor({ ...input, generation: 0 })).toThrow();
    expect(() => createSignedRecoveryWitnessSegmentAnchor({ ...input, headCheckpointHash: 'bad' })).toThrow();
  });
  it('rejects a signature verified with a different key', () => {
    const anchor = createSignedRecoveryWitnessSegmentAnchor(input);
    const other = generateKeyPairSync('ed25519');
    expect(verifySignedRecoveryWitnessSegmentAnchor(anchor, other.publicKey.export({ type: 'spki', format: 'pem' }).toString())).toBe(false);
  });
});