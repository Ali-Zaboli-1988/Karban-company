import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { RecoveryAuthorityContract } from './deletion-governance-recovery-authority-contract.js';
import { hashRecoveryGovernanceSignerBundle, signableRecoveryGovernanceSignerBundle,
  verifyRecoveryGovernanceSignerBundle, type SignedRecoveryGovernanceSignerBundle } from './deletion-governance-recovery-governance-signer-trust.js';

const authority: RecoveryAuthorityContract = { authorityId: 'governance-bundle-stage-227', contractVersion: 1,
  active: true, minimumWitnesses: 1, allowedWitnessIds: ['witness-a'],
  allowedSignerKeyIds: ['gov-a', 'gov-b', 'gov-c'], createdAt: '2026-12-20T00:00:00.000Z' };
const root = generateKeyPairSync('ed25519');
const pairs = [generateKeyPairSync('ed25519'), generateKeyPairSync('ed25519'), generateKeyPairSync('ed25519')];
const pem = (pair: ReturnType<typeof generateKeyPairSync>) => pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
function bundle(): SignedRecoveryGovernanceSignerBundle {
  const value: SignedRecoveryGovernanceSignerBundle = { version: 1, authorityId: authority.authorityId, epoch: 1,
    previousBundleHash: '0'.repeat(64), issuedAt: '2026-12-26T00:00:00.000Z', expiresAt: '2026-12-26T12:00:00.000Z',
    rootKeyId: 'offline-root-1', signers: [
      { keyId: 'gov-a', publicKeyPem: pem(pairs[0]), status: 'ACTIVE', validFrom: '2026-12-20T00:00:00.000Z', validUntil: null },
      { keyId: 'gov-b', publicKeyPem: pem(pairs[1]), status: 'ACTIVE', validFrom: '2026-12-20T00:00:00.000Z', validUntil: null },
      { keyId: 'gov-c', publicKeyPem: pem(pairs[2]), status: 'RETIRED', validFrom: '2026-12-20T00:00:00.000Z', validUntil: '2026-12-25T00:00:00.000Z' },
    ], signatureBase64: '' };
  value.signatureBase64 = sign(null, Buffer.from(signableRecoveryGovernanceSignerBundle(value)), root.privateKey).toString('base64');
  return value;
}
function verifyBundle(value: SignedRecoveryGovernanceSignerBundle, overrides: Partial<Parameters<typeof verifyRecoveryGovernanceSignerBundle>[0]> = {}) {
  return verifyRecoveryGovernanceSignerBundle({ bundle: value, authority, pinnedRootKeyId: 'offline-root-1',
    pinnedRootPublicKeyPem: pem(root), expectedEpoch: 1, expectedPreviousBundleHash: '0'.repeat(64),
    now: '2026-12-26T01:00:00.000Z', ...overrides });
}
function resign(value: SignedRecoveryGovernanceSignerBundle) {
  value.signatureBase64 = sign(null, Buffer.from(signableRecoveryGovernanceSignerBundle(value)), root.privateKey).toString('base64');
}

describe('offline-root-signed governance signer trust bundle — Stage 227', () => {
  it('verifies a pinned root signature, authority, epoch and active quorum', () => {
    const result = verifyBundle(bundle());
    expect(result.status).toBe('VERIFIED');
    expect(result.activeSigners.map((signer) => signer.keyId)).toEqual(['gov-a', 'gov-b']);
    expect(result.historicalSigners).toHaveLength(1);
    expect(result.bundleHash).toMatch(/^[a-f0-9]{64}$/);
    expect(result.automaticMutationAllowed).toBe(false);
  });
  it('rejects a changed payload and a different pinned root', () => {
    const changed = bundle(); changed.signers[0].keyId = 'gov-x';
    expect(verifyBundle(changed).status).toBe('REJECTED');
    expect(verifyBundle(bundle(), { pinnedRootKeyId: 'other-root' }).status).toBe('REJECTED');
  });
  it('rejects rollback, wrong epoch and wrong parent hash', () => {
    const value = bundle();
    expect(verifyBundle(value, { expectedEpoch: 2 }).status).toBe('REJECTED');
    expect(verifyBundle(value, { expectedPreviousBundleHash: 'f'.repeat(64) }).status).toBe('REJECTED');
    value.epoch = 2; resign(value);
    expect(verifyBundle(value).status).toBe('REJECTED');
  });
  it('rejects expired or excessively long-lived bundles', () => {
    const expired = bundle(); expired.expiresAt = '2026-12-26T00:30:00.000Z'; resign(expired);
    expect(verifyBundle(expired).status).toBe('REJECTED');
    const long = bundle(); long.expiresAt = '2026-12-28T00:00:00.000Z'; resign(long);
    expect(verifyBundle(long).status).toBe('REJECTED');
  });
  it('rejects duplicate identities, duplicate public keys and unauthorized signers', () => {
    const duplicateId = bundle(); duplicateId.signers[1].keyId = 'gov-a'; resign(duplicateId);
    expect(verifyBundle(duplicateId).status).toBe('REJECTED');
    const duplicateKey = bundle(); duplicateKey.signers[1].publicKeyPem = duplicateKey.signers[0].publicKeyPem; resign(duplicateKey);
    expect(verifyBundle(duplicateKey).status).toBe('REJECTED');
    const unauthorized = bundle(); unauthorized.signers[2].keyId = 'rogue'; resign(unauthorized);
    expect(verifyBundle(unauthorized).status).toBe('REJECTED');
  });
  it('rejects a malformed signer validity interval and insufficient active quorum', () => {
    const invalid = bundle(); invalid.signers[0].validUntil = '2026-12-25T00:00:00.000Z'; resign(invalid);
    expect(verifyBundle(invalid).status).toBe('REJECTED');
    const noQuorum = bundle(); noQuorum.signers[1].status = 'REVOKED';
    noQuorum.signers[1].validUntil = '2026-12-25T00:00:00.000Z'; resign(noQuorum);
    expect(verifyBundle(noQuorum).status).toBe('REJECTED');
  });
  it('binds the bundle digest to the root signature and rejects future issuance', () => {
    const value = bundle(); const original = hashRecoveryGovernanceSignerBundle(value);
    value.issuedAt = '2026-12-27T00:00:00.000Z'; resign(value);
    expect(hashRecoveryGovernanceSignerBundle(value)).not.toBe(original);
    expect(verifyBundle(value).status).toBe('REJECTED');
  });
});
