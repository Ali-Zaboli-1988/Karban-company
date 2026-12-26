import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { RecoveryAuthorityContract } from './deletion-governance-recovery-authority-contract.js';
import { hashRecoveryAnchorTrustEvent, signableRecoveryAnchorTrustEvent, type RecoveryAnchorTrustEvent } from './deletion-governance-recovery-witness-anchor-trust-registry.js';
import { hashRecoveryGovernanceSignerBundle, signableRecoveryGovernanceSignerBundle, type SignedRecoveryGovernanceSignerBundle } from './deletion-governance-recovery-governance-signer-trust.js';
import { evaluateRecoveryAnchorTrustRegistryWithRosterHistory } from './deletion-governance-recovery-anchor-trust-roster-history.js';

const authority: RecoveryAuthorityContract = { authorityId: 'anchor-roster-history-stage-229', contractVersion: 1,
  active: true, minimumWitnesses: 1, allowedWitnessIds: ['witness-a'],
  allowedSignerKeyIds: ['gov-a', 'gov-b', 'gov-old'], createdAt: '2026-12-20T00:00:00.000Z' };
const root = generateKeyPairSync('ed25519'); const govA = generateKeyPairSync('ed25519');
const govB = generateKeyPairSync('ed25519'); const govOld = generateKeyPairSync('ed25519');
const anchor = generateKeyPairSync('ed25519');
const pem = (pair: ReturnType<typeof generateKeyPairSync>) => pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
function makeBundle(epoch: number, parent: string, issued: string, expires: string, oldStatus: 'ACTIVE' | 'RETIRED') {
  const value: SignedRecoveryGovernanceSignerBundle = { version: 1, authorityId: authority.authorityId, epoch,
    previousBundleHash: parent, issuedAt: issued, expiresAt: expires, rootKeyId: 'offline-root', signers: [
      { keyId: 'gov-a', publicKeyPem: pem(govA), status: 'ACTIVE', validFrom: '2026-12-20T00:00:00.000Z', validUntil: null },
      { keyId: 'gov-b', publicKeyPem: pem(govB), status: 'ACTIVE', validFrom: '2026-12-20T00:00:00.000Z', validUntil: null },
      { keyId: 'gov-old', publicKeyPem: pem(govOld), status: oldStatus, validFrom: '2026-12-20T00:00:00.000Z',
        validUntil: oldStatus === 'ACTIVE' ? null : '2026-12-25T12:00:00.000Z' },
    ], signatureBase64: '' };
  value.signatureBase64 = sign(null, Buffer.from(signableRecoveryGovernanceSignerBundle(value)), root.privateKey).toString('base64');
  return value;
}
const bundle1 = makeBundle(1, '0'.repeat(64), '2026-12-25T00:00:00.000Z', '2026-12-25T12:00:00.000Z', 'ACTIVE');
const bundle1Hash = hashRecoveryGovernanceSignerBundle(bundle1);
const bundle2 = makeBundle(2, bundle1Hash, '2026-12-26T00:00:00.000Z', '2026-12-26T12:00:00.000Z', 'RETIRED');
const bundle2Hash = hashRecoveryGovernanceSignerBundle(bundle2);
function makeEvent(): RecoveryAnchorTrustEvent {
  const value: RecoveryAnchorTrustEvent = { version: 2, eventId: 'b1c2d3e4-f5a6-4789-8abc-1234567890ab',
    authorityId: authority.authorityId, generation: 1, previousEventHash: '0'.repeat(64),
    governanceBundleEpoch: 1, governanceBundleHash: bundle1Hash, action: 'REGISTER', keyId: 'anchor-1',
    occurredAt: '2026-12-25T05:00:00.000Z', reasonCode: 'initial_registration', previousKeyFingerprint: null,
    nextKeyId: 'anchor-1', nextPublicKeyPem: pem(anchor), approvals: [] };
  value.approvals = [
    { signerKeyId: 'gov-old', signatureBase64: sign(null, Buffer.from(signableRecoveryAnchorTrustEvent(value)), govOld.privateKey).toString('base64') },
    { signerKeyId: 'gov-a', signatureBase64: sign(null, Buffer.from(signableRecoveryAnchorTrustEvent(value)), govA.privateKey).toString('base64') },
  ];
  return value;
}
function evaluate(events: readonly RecoveryAnchorTrustEvent[], history = [bundle1, bundle2], terminalEpoch = 2, terminalHash = bundle2Hash) {
  return evaluateRecoveryAnchorTrustRegistryWithRosterHistory({ authority, pinnedRootKeyId: 'offline-root',
    pinnedRootPublicKeyPem: pem(root), now: '2026-12-26T01:00:00.000Z', rosterHistory: history.map((bundle) => ({ bundle })),
    expectedCurrentBundleEpoch: terminalEpoch, expectedCurrentBundleHash: terminalHash,
    events, minimumApprovals: 2, expectedRegistryGeneration: events.length,
    expectedRegistryHeadHash: events.length ? hashRecoveryAnchorTrustEvent(events[events.length - 1]) : '0'.repeat(64) });
}

describe('event-bound governance roster history — Stage 229', () => {
  it('verifies an old event with a signer who was active in its exact expired roster epoch', () => {
    const result = evaluate([makeEvent()]);
    expect(result.status).toBe('VERIFIED');
    expect(result.verifiedRosterEpochs).toBe(2);
    expect(result.registry?.registry?.generation).toBe(1);
  });
  it('rejects an event whose roster hash or epoch is substituted', () => {
    const event = makeEvent(); event.governanceBundleEpoch = 2;
    expect(evaluate([event]).status).toBe('REJECTED');
    const changed = makeEvent(); changed.governanceBundleHash = 'f'.repeat(64);
    expect(evaluate([changed]).status).toBe('REJECTED');
  });
  it('rejects legacy v1 events in the roster-history verifier', () => {
    const event = makeEvent(); event.version = 1; delete event.governanceBundleEpoch; delete event.governanceBundleHash;
    expect(evaluate([event]).status).toBe('REJECTED');
  });
  it('rejects roster history gaps, parent substitution and terminal rollback', () => {
    expect(evaluate([makeEvent()], [bundle2]).status).toBe('REJECTED');
    const fork = makeBundle(2, 'f'.repeat(64), '2026-12-26T00:00:00.000Z', '2026-12-26T12:00:00.000Z', 'RETIRED');
    expect(evaluate([makeEvent()], [bundle1, fork]).status).toBe('REJECTED');
    expect(evaluate([makeEvent()], [bundle1, bundle2], 1, bundle1Hash).status).toBe('REJECTED');
  });
  it('rejects a tampered event signature and a signer outside the event-time validity interval', () => {
    const tampered = makeEvent(); tampered.governanceBundleHash = 'e'.repeat(64);
    expect(evaluate([tampered]).status).toBe('REJECTED');
    const outOfTime = makeEvent(); outOfTime.occurredAt = '2026-12-25T13:00:00.000Z';
    outOfTime.approvals = [
      { signerKeyId: 'gov-old', signatureBase64: sign(null, Buffer.from(signableRecoveryAnchorTrustEvent(outOfTime)), govOld.privateKey).toString('base64') },
      { signerKeyId: 'gov-a', signatureBase64: sign(null, Buffer.from(signableRecoveryAnchorTrustEvent(outOfTime)), govA.privateKey).toString('base64') },
    ];
    expect(evaluate([outOfTime]).status).toBe('REJECTED');
  });
});
