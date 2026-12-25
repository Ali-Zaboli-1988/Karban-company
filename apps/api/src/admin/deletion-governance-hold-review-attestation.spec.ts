import { generateKeyPairSync, sign } from 'node:crypto';
import { verifyDeletionHoldReviewAttestation } from './deletion-governance-hold-review-attestation.js';
import type {
  DeletionHoldReviewAttestationPayload,
  TrustedDeletionHoldAttester,
} from './deletion-governance-hold-review-attestation.js';

const DOMAIN = 'KARBANCO:DELETION-HOLD-REVIEW-ATTESTATION:V1\n';
const keys = generateKeyPairSync('ed25519');
const trusted: TrustedDeletionHoldAttester = {
  publicKeyPem: keys.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  authorityId: 'independent-compliance-office',
  role: 'independent_hold_reviewer',
  active: true,
};

function makePayload(overrides: Partial<DeletionHoldReviewAttestationPayload> = {}) {
  const payload: DeletionHoldReviewAttestationPayload = {
    reviewId: '11111111-1111-4111-8111-111111111111',
    deletionRequestId: '22222222-2222-4222-8222-222222222222',
    originalReviewerUserId: '33333333-3333-4333-8333-333333333333',
    action: 'confirm_hold',
    holdCode: 'legal_review',
    reviewRecordSha256: 'a'.repeat(64),
    attesterUserId: '44444444-4444-4444-8444-444444444444',
    attesterAuthorityId: trusted.authorityId,
    keyId: 'compliance-ed25519-2026-01',
    signatureBase64: '',
    ...overrides,
  };
  const canonical = JSON.stringify({
    action: payload.action,
    attesterAuthorityId: payload.attesterAuthorityId,
    attesterUserId: payload.attesterUserId,
    deletionRequestId: payload.deletionRequestId,
    holdCode: payload.holdCode,
    keyId: payload.keyId,
    originalReviewerUserId: payload.originalReviewerUserId,
    reviewId: payload.reviewId,
    reviewRecordSha256: payload.reviewRecordSha256.toLowerCase(),
    version: 1,
  });
  payload.signatureBase64 = sign(null, Buffer.from(DOMAIN + canonical), keys.privateKey).toString('base64');
  return payload;
}

const trustedMap = { '44444444-4444-4444-8444-444444444444': trusted };

describe('independent deletion hold review attestation — Stage 198', () => {
  it('verifies a trusted Ed25519 attestation bound to the review digest', () => {
    const result = verifyDeletionHoldReviewAttestation(makePayload(), trustedMap);
    expect(result.status).toBe('attested');
    expect(result.attestationHash).toMatch(/^[a-f0-9]{64}$/);
    expect(result.errors).toEqual([]);
  });

  it('rejects the original reviewer acting as the independent attester', () => {
    const result = verifyDeletionHoldReviewAttestation(
      makePayload({ attesterUserId: '33333333-3333-4333-8333-333333333333' }),
      { '33333333-3333-4333-8333-333333333333': trusted },
    );
    expect(result.status).toBe('rejected');
    expect(result.errors).toContain('attester_not_independent');
  });

  it('rejects untrusted, inactive, or unauthorized attesters', () => {
    const inactive = { ...trusted, active: false };
    const result = verifyDeletionHoldReviewAttestation(makePayload(), {
      '44444444-4444-4444-8444-444444444444': inactive,
    });
    expect(result.errors).toContain('attester_not_trusted_or_inactive');

    const wrongRole = { ...trusted, role: 'ordinary_reviewer' as 'independent_hold_reviewer' };
    const roleResult = verifyDeletionHoldReviewAttestation(makePayload(), {
      '44444444-4444-4444-8444-444444444444': wrongRole,
    });
    expect(roleResult.errors).toContain('attester_role_not_permitted');
  });

  it('rejects signature tampering and digest substitution', () => {
    const payload = makePayload();
    payload.reviewRecordSha256 = 'b'.repeat(64);
    const result = verifyDeletionHoldReviewAttestation(payload, trustedMap);
    expect(result.status).toBe('rejected');
    expect(result.errors).toContain('signature_invalid');
  });

  it('rejects authority mismatch and malformed payloads', () => {
    const result = verifyDeletionHoldReviewAttestation(
      makePayload({ attesterAuthorityId: 'different-authority', reviewId: 'bad-id' }),
      trustedMap,
    );
    expect(result.errors).toContain('attester_authority_mismatch');
    expect(result.errors).toContain('invalid_review_id');
  });

  it('never grants release, deletion, replay, or automatic mutation', () => {
    const result = verifyDeletionHoldReviewAttestation(makePayload(), trustedMap);
    expect(result).toMatchObject({
      automaticMutationAllowed: false,
      replayAllowed: false,
      deletionAllowed: false,
      releaseAllowed: false,
    });
  });
});
