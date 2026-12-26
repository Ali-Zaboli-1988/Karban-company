import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { RecoveryAuthorityContract } from './deletion-governance-recovery-authority-contract.js';
import { hashRecoveryAnchorTrustEvent, signableRecoveryAnchorTrustEvent, type RecoveryAnchorTrustEvent } from './deletion-governance-recovery-witness-anchor-trust-registry.js';
import { signableRecoveryGovernanceSignerBundle, type SignedRecoveryGovernanceSignerBundle } from './deletion-governance-recovery-governance-signer-trust.js';
import { evaluateRecoveryAnchorTrustRegistryWithSignedBundle } from './deletion-governance-recovery-anchor-trust-bundle-bridge.js';

const authority: RecoveryAuthorityContract = { authorityId: 'anchor-bundle-bridge-stage-228', contractVersion: 1,
  active: true, minimumWitnesses: 1, allowedWitnessIds: ['witness-a'],
  allowedSignerKeyIds: ['gov-a', 'gov-b', 'gov-old'], createdAt: '2026-12-20T00:00:00.000Z' };
const root = generateKeyPairSync('ed25519');
const activeA = generateKeyPairSync('ed25519'); const activeB = generateKeyPairSync('ed25519');
const retired = generateKeyPairSync('ed25519'); const anchorKey = generateKeyPairSync('ed25519');
const pem = (pair: ReturnType<typeof generateKeyPairSync>) => pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const rootPem = pem(root);
function bundle(): SignedRecoveryGovernanceSignerBundle {
  const value: SignedRecoveryGovernanceSignerBundle = { version: 1, authorityId: authority.authorityId,
    epoch: 1, previousBundleHash: '0'.repeat(64), issuedAt: '2026-12-26T00:00:00.000Z',
    expiresAt: '2026-12-26T12:00:00.000Z', rootKeyId: 'offline-root', signers: [
      { keyId: 'gov-a', publicKeyPem: pem(activeA), status: 'ACTIVE', validFrom: '2026-12-20T00:00:00.000Z', validUntil: null },
      { keyId: 'gov-b', publicKeyPem: pem(activeB), status: 'ACTIVE', validFrom: '2026-12-20T00:00:00.000Z', validUntil: null },
      { keyId: 'gov-old', publicKeyPem: pem(retired), status: 'RETIRED', validFrom: '2026-12-20T00:00:00.000Z', validUntil: '2026-12-25T00:00:00.000Z' },
    ], signatureBase64: '' };
  value.signatureBase64 = sign(null, Buffer.from(signableRecoveryGovernanceSignerBundle(value)), root.privateKey).toString('base64');
  return value;
}
function event(approver: 'active' | 'retired' = 'active'): RecoveryAnchorTrustEvent {
  const value: RecoveryAnchorTrustEvent = { version: 1, eventId: 'a1b2c3d4-e5f6-4789-8abc-1234567890ab',
    authorityId: authority.authorityId, generation: 1, previousEventHash: '0'.repeat(64), action: 'REGISTER',
    keyId: 'anchor-key-1', occurredAt: '2026-12-26T00:30:00.000Z', reasonCode: 'initial_registration',
    previousKeyFingerprint: null, nextKeyId: 'anchor-key-1', nextPublicKeyPem: pem(anchorKey), approvals: [] };
  const signers = approver === 'active' ? [
    { signerKeyId: 'gov-a', privateKey: activeA.privateKey }, { signerKeyId: 'gov-b', privateKey: activeB.privateKey },
  ] : [
    { signerKeyId: 'gov-old', privateKey: retired.privateKey }, { signerKeyId: 'gov-a', privateKey: activeA.privateKey },
  ];
  value.approvals = signers.map((signer) => ({ signerKeyId: signer.signerKeyId,
    signatureBase64: sign(null, Buffer.from(signableRecoveryAnchorTrustEvent(value)), signer.privateKey).toString('base64') }));
  return value;
}
function evaluate(events: readonly RecoveryAnchorTrustEvent[] = []) {
  return evaluateRecoveryAnchorTrustRegistryWithSignedBundle({ bundle: bundle(), authority,
    pinnedRootKeyId: 'offline-root', pinnedRootPublicKeyPem: rootPem, expectedEpoch: 1,
    expectedPreviousBundleHash: '0'.repeat(64), now: '2026-12-26T01:00:00.000Z',
    events, minimumApprovals: 2, expectedRegistryGeneration: events.length,
    expectedRegistryHeadHash: events.length ? hashRecoveryAnchorTrustEvent(events[events.length - 1]) : '0'.repeat(64) });
}

describe('signed governance bundle to anchor trust registry bridge — Stage 228', () => {
  it('verifies the signed roster before evaluating an empty anchored registry', () => {
    const result = evaluate();
    expect(result.status).toBe('VERIFIED');
    expect(result.trustBundleEpoch).toBe(1);
    expect(result.registry?.registry?.generation).toBe(0);
    expect(result.automaticMutationAllowed).toBe(false);
  });
  it('evaluates anchor trust events using only the active root-signed roster', () => {
    const result = evaluate([event()]);
    expect(result.status).toBe('VERIFIED');
    expect(result.registry?.registry?.keys[0].status).toBe('ACTIVE');
  });
  it('rejects historical approvals until the event schema binds a roster epoch', () => {
    const result = evaluate([event('retired')]);
    expect(result.status).toBe('REJECTED');
    expect(result.errors).toContain('historical_signer_approval_requires_event_bound_roster_epoch');
  });
  it('rejects a modified bundle before registry evaluation', () => {
    const value = bundle(); value.signers[0].keyId = 'untrusted-key';
    const result = evaluateRecoveryAnchorTrustRegistryWithSignedBundle({ bundle: value, authority,
      pinnedRootKeyId: 'offline-root', pinnedRootPublicKeyPem: rootPem, expectedEpoch: 1,
      expectedPreviousBundleHash: '0'.repeat(64), now: '2026-12-26T01:00:00.000Z',
      events: [], minimumApprovals: 2, expectedRegistryGeneration: 0, expectedRegistryHeadHash: '0'.repeat(64) });
    expect(result.status).toBe('REJECTED');
    expect(result.registry).toBeNull();
  });
  it('rejects events whose approval identity is absent from the signed roster', () => {
    const value = event(); value.approvals[0].signerKeyId = 'unknown';
    const result = evaluate([value]);
    expect(result.status).toBe('REJECTED');
  });
});
