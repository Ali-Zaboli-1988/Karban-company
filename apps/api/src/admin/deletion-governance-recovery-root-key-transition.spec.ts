import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { hashRecoveryGovernanceRootKeyTransition, recoveryGovernanceRootKeyFingerprint,
  signableRecoveryGovernanceRootKeyTransitionNewRootProof, signableRecoveryGovernanceRootKeyTransitionOldRoot,
  verifyRecoveryGovernanceRootKeyTransition, type SignedRecoveryGovernanceRootKeyTransition } from './deletion-governance-recovery-root-key-transition.js';

const ZERO = '0'.repeat(64);
const authorityId = 'karbanco-recovery-authority';
const oldRoot = generateKeyPairSync('ed25519');
const newRoot = generateKeyPairSync('ed25519');
const otherRoot = generateKeyPairSync('ed25519');
const pem = (pair: typeof oldRoot) => pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const oldPem = pem(oldRoot);
const newPem = pem(newRoot);
const now = '2026-12-26T00:00:00.000Z';

function transition(): SignedRecoveryGovernanceRootKeyTransition {
  const value: SignedRecoveryGovernanceRootKeyTransition = {
    version: 1, authorityId, generation: 1, previousTransitionHash: ZERO,
    oldRootKeyId: 'offline-root-2026-a', oldRootFingerprint: recoveryGovernanceRootKeyFingerprint(oldPem),
    newRootKeyId: 'offline-root-2026-b', newRootPublicKeyPem: newPem,
    newRootFingerprint: recoveryGovernanceRootKeyFingerprint(newPem),
    issuedAt: '2026-12-25T23:00:00.000Z', notBefore: '2026-12-26T00:00:00.000Z',
    expiresAt: '2027-01-01T00:00:00.000Z', oldRootSignatureBase64: '', newRootProofBase64: '',
  };
  value.oldRootSignatureBase64 = sign(null, Buffer.from(signableRecoveryGovernanceRootKeyTransitionOldRoot(value)), oldRoot.privateKey).toString('base64');
  value.newRootProofBase64 = sign(null, Buffer.from(signableRecoveryGovernanceRootKeyTransitionNewRootProof(value)), newRoot.privateKey).toString('base64');
  return value;
}
function input(value = transition()) {
  return { transition: value, authorityId, pinnedCurrentRootKeyId: 'offline-root-2026-a',
    pinnedCurrentRootPublicKeyPem: oldPem, expectedGeneration: 0, expectedPreviousTransitionHash: ZERO, now };
}

describe('cross-signed recovery governance root-key transition — Stage 234', () => {
  it('accepts a contiguous transition signed by the old root and proven by the new root', () => {
    const value = transition(); const result = verifyRecoveryGovernanceRootKeyTransition(input(value));
    expect(result.status).toBe('VERIFIED');
    expect(result.currentRoot).toEqual({ keyId: 'offline-root-2026-b', publicKeyPem: newPem,
      fingerprint: recoveryGovernanceRootKeyFingerprint(newPem) });
    expect(result.retiredRoot).toEqual({ keyId: 'offline-root-2026-a',
      fingerprint: recoveryGovernanceRootKeyFingerprint(oldPem), validUntil: value.notBefore });
    expect(result.automaticMutationAllowed).toBe(false);
  });
  it('rejects an invalid old-root cross-signature', () => {
    const value = transition(); value.oldRootSignatureBase64 = sign(null, Buffer.from('forged transition'), otherRoot.privateKey).toString('base64');
    expect(verifyRecoveryGovernanceRootKeyTransition(input(value)).errors).toContain('root_transition_old_root_signature_invalid');
  });
  it('rejects missing or forged proof of possession by the new root', () => {
    const value = transition(); value.newRootProofBase64 = sign(null, Buffer.from('not the transition'), otherRoot.privateKey).toString('base64');
    expect(verifyRecoveryGovernanceRootKeyTransition(input(value)).errors).toContain('root_transition_new_root_proof_invalid');
  });
  it('rejects a replay, generation gap, stale parent and fork', () => {
    const value = transition(); const accepted = verifyRecoveryGovernanceRootKeyTransition(input(value));
    expect(accepted.status).toBe('VERIFIED');
    expect(verifyRecoveryGovernanceRootKeyTransition({ ...input(value), expectedGeneration: 1,
      expectedPreviousTransitionHash: accepted.transitionHash }).errors).toContain('root_transition_generation_or_parent_invalid');
    const fork = transition(); fork.previousTransitionHash = 'f'.repeat(64);
    fork.oldRootSignatureBase64 = sign(null, Buffer.from(signableRecoveryGovernanceRootKeyTransitionOldRoot(fork)), oldRoot.privateKey).toString('base64');
    fork.newRootProofBase64 = sign(null, Buffer.from(signableRecoveryGovernanceRootKeyTransitionNewRootProof(fork)), newRoot.privateKey).toString('base64');
    expect(verifyRecoveryGovernanceRootKeyTransition(input(fork)).errors).toContain('root_transition_generation_or_parent_invalid');
  });
  it('rejects an unchained replacement signed by an unrelated key', () => {
    const value = transition();
    expect(verifyRecoveryGovernanceRootKeyTransition({ ...input(value), pinnedCurrentRootKeyId: 'other-root',
      pinnedCurrentRootPublicKeyPem: pem(otherRoot) }).errors).toContain('root_transition_key_id_pin_invalid');
  });
  it('rejects rollback, expired transitions and malformed time windows', () => {
    const value = transition();
    expect(verifyRecoveryGovernanceRootKeyTransition({ ...input(value), expectedGeneration: 2 }).errors)
      .toContain('root_transition_generation_or_parent_invalid');
    const expired = transition(); expired.expiresAt = '2026-12-25T23:30:00.000Z';
    expired.oldRootSignatureBase64 = sign(null, Buffer.from(signableRecoveryGovernanceRootKeyTransitionOldRoot(expired)), oldRoot.privateKey).toString('base64');
    expired.newRootProofBase64 = sign(null, Buffer.from(signableRecoveryGovernanceRootKeyTransitionNewRootProof(expired)), newRoot.privateKey).toString('base64');
    expect(verifyRecoveryGovernanceRootKeyTransition(input(expired)).errors).toContain('root_transition_time_window_invalid');
  });
  it('binds both signatures and all key identity fields into the transition hash', () => {
    const value = transition(); const original = hashRecoveryGovernanceRootKeyTransition(value);
    value.newRootKeyId = 'substituted-root';
    expect(hashRecoveryGovernanceRootKeyTransition(value)).not.toBe(original);
    expect(verifyRecoveryGovernanceRootKeyTransition(input(value)).status).toBe('REJECTED');
  });
});