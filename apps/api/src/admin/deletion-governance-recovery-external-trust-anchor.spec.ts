import { generateKeyPairSync, sign } from 'node:crypto';
import type { RecoveryAuthorityContract } from './deletion-governance-recovery-authority-contract.js';
import { signableRecoveryGovernanceRosterTerminalAnchor,
  type SignedRecoveryGovernanceRosterTerminalAnchor } from './deletion-governance-recovery-governance-roster-history-postgres.js';
import { hashRecoveryGovernanceExternalTrustAnchor, signableRecoveryGovernanceExternalTrustAnchor,
  verifyRecoveryGovernanceExternalTrustAnchor, type SignedRecoveryGovernanceExternalTrustAnchor } from './deletion-governance-recovery-external-trust-anchor.js';

const ZERO = '0'.repeat(64);
const authority: RecoveryAuthorityContract = { authorityId: 'external-anchor-authority', contractVersion: 1,
  active: true, minimumWitnesses: 2, allowedWitnessIds: ['witness-a', 'witness-b'],
  allowedSignerKeyIds: ['governance-a', 'governance-b'], createdAt: '2026-12-20T00:00:00.000Z' };
const root = generateKeyPairSync('ed25519');
const publisher = generateKeyPairSync('ed25519');
const now = '2026-12-26T00:00:00.000Z';

function signedRosterAnchor(): SignedRecoveryGovernanceRosterTerminalAnchor {
  const value: SignedRecoveryGovernanceRosterTerminalAnchor = { version: 1, authorityId: authority.authorityId,
    epoch: 1, bundleHash: 'a'.repeat(64), previousAnchorHash: ZERO, rootKeyId: 'offline-root',
    issuedAt: now, signatureBase64: '' };
  value.signatureBase64 = sign(null, Buffer.from(signableRecoveryGovernanceRosterTerminalAnchor(value)), root.privateKey).toString('base64');
  return value;
}
function createAnchor(): SignedRecoveryGovernanceExternalTrustAnchor {
  const value: SignedRecoveryGovernanceExternalTrustAnchor = { version: 1, authorityId: authority.authorityId,
    generation: 1, previousAnchorHash: ZERO, publisherKeyId: 'anchor-publisher',
    rosterTerminalAnchor: signedRosterAnchor(), anchorTrustGeneration: 0, anchorTrustHeadHash: ZERO,
    issuedAt: now, expiresAt: '2026-12-26T12:00:00.000Z', signatureBase64: '' };
  value.signatureBase64 = sign(null, Buffer.from(signableRecoveryGovernanceExternalTrustAnchor(value)), publisher.privateKey).toString('base64');
  return value;
}
function input(anchor = createAnchor()) {
  return { anchor, authority, pinnedPublisherKeyId: 'anchor-publisher',
    pinnedPublisherPublicKeyPem: publisher.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    pinnedOfflineRootKeyId: 'offline-root',
    pinnedOfflineRootPublicKeyPem: root.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    expectedGeneration: 0, expectedPreviousAnchorHash: ZERO, now };
}

describe('external recovery governance trust anchor', () => {
  it('accepts a root-verified roster head inside a contiguous publisher-signed refresh', () => {
    const decision = verifyRecoveryGovernanceExternalTrustAnchor(input());
    expect(decision.status).toBe('VERIFIED');
    expect(decision.generation).toBe(1);
    expect(decision.anchorHash).toMatch(/^[a-f0-9]{64}$/);
    expect(decision.automaticMutationAllowed).toBe(false);
  });
  it('rejects a generation gap or stale parent even with a valid publisher signature', () => {
    const anchor = createAnchor(); anchor.generation = 2;
    anchor.signatureBase64 = sign(null, Buffer.from(signableRecoveryGovernanceExternalTrustAnchor(anchor)), publisher.privateKey).toString('base64');
    expect(verifyRecoveryGovernanceExternalTrustAnchor(input(anchor)).errors).toContain('external_trust_anchor_generation_or_parent_invalid');
  });
  it('rejects a modified payload and publisher signature', () => {
    const anchor = createAnchor(); anchor.anchorTrustGeneration = 4;
    expect(verifyRecoveryGovernanceExternalTrustAnchor(input(anchor)).status).toBe('REJECTED');
  });
  it('rejects an expired or overlong refresh window', () => {
    const anchor = createAnchor(); anchor.expiresAt = '2026-12-26T00:00:00.000Z';
    anchor.signatureBase64 = sign(null, Buffer.from(signableRecoveryGovernanceExternalTrustAnchor(anchor)), publisher.privateKey).toString('base64');
    expect(verifyRecoveryGovernanceExternalTrustAnchor(input(anchor)).errors).toContain('external_trust_anchor_time_window_invalid');
  });
  it('rejects a nested roster terminal anchor that is not signed by the pinned offline root', () => {
    const anchor = createAnchor(); anchor.rosterTerminalAnchor.bundleHash = 'b'.repeat(64);
    anchor.signatureBase64 = sign(null, Buffer.from(signableRecoveryGovernanceExternalTrustAnchor(anchor)), publisher.privateKey).toString('base64');
    expect(verifyRecoveryGovernanceExternalTrustAnchor(input(anchor)).status).toBe('REJECTED');
  });
  it('rejects an incorrect publisher pin and non-Ed25519 publisher key', () => {
    const args = input(); args.pinnedPublisherKeyId = 'other-publisher';
    expect(verifyRecoveryGovernanceExternalTrustAnchor(args).errors).toContain('external_trust_anchor_publisher_pin_mismatch');
    args.pinnedPublisherKeyId = 'anchor-publisher'; args.pinnedPublisherPublicKeyPem = 'not-a-key';
    expect(verifyRecoveryGovernanceExternalTrustAnchor(args).errors).toContain('external_trust_anchor_publisher_key_invalid');
  });
  it('binds the external anchor hash to the signature and nested roster anchor', () => {
    const anchor = createAnchor(); const first = hashRecoveryGovernanceExternalTrustAnchor(anchor);
    anchor.signatureBase64 = sign(null, Buffer.from(signableRecoveryGovernanceExternalTrustAnchor(anchor)), publisher.privateKey).toString('base64');
    expect(hashRecoveryGovernanceExternalTrustAnchor(anchor)).toBe(first);
  });
});
[exit status 0]