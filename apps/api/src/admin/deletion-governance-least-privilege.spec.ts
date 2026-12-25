import { evaluateDeletionGovernancePolicy } from './deletion-governance-least-privilege.js';
import type { DeletionGovernancePolicyInput } from './deletion-governance-least-privilege.js';

const actorId = '11111111-1111-4111-8111-111111111111';
const requestId = '22222222-2222-4222-8222-222222222222';
const requesterId = '33333333-3333-4333-8333-333333333333';
const reviewerId = '44444444-4444-4444-8444-444444444444';

const base: DeletionGovernancePolicyInput = {
  action: 'review_hold',
  deletionRequestId: requestId,
  requestStatus: 'on_hold',
  actor: { userId: actorId, role: 'deletion_hold_reviewer', active: true, mfaVerified: true, authorityId: 'authority-review-a' },
  requesterUserId: requesterId,
};

describe('deletion governance least-privilege policy — Stage 199', () => {
  it('allows an active MFA-verified reviewer to review a held request', () => {
    expect(evaluateDeletionGovernancePolicy(base)).toMatchObject({ decision: 'allow', policyVersion: 'deletion-governance-v1', reasonCodes: [] });
  });

  it('allows independent attestation only for a different reviewer and authority', () => {
    const result = evaluateDeletionGovernancePolicy({
      ...base, action: 'attest_hold_review',
      actor: { ...base.actor!, role: 'independent_hold_reviewer', authorityId: 'authority-review-b' },
      originalReviewerUserId: reviewerId, originalReviewerAuthorityId: 'authority-review-a',
    });
    expect(result.decision).toBe('allow');
  });

  it('requires original reviewer identity and authority for independent attestation', () => {
    const missingAuthority = evaluateDeletionGovernancePolicy({
      ...base, action: 'attest_hold_review',
      actor: { ...base.actor!, role: 'independent_hold_reviewer' },
      originalReviewerUserId: reviewerId,
    });
    const sameAuthority = evaluateDeletionGovernancePolicy({
      ...base, action: 'attest_hold_review',
      actor: { ...base.actor!, role: 'independent_hold_reviewer' },
      originalReviewerUserId: reviewerId, originalReviewerAuthorityId: base.actor!.authorityId,
    });
    expect(missingAuthority.reasonCodes).toContain('original_reviewer_authority_required');
    expect(sameAuthority.reasonCodes).toContain('attester_authority_not_independent');
  });

  it('allows audit reads only to the dedicated auditor role', () => {
    const result = evaluateDeletionGovernancePolicy({ ...base, action: 'read_deletion_audit', actor: { ...base.actor!, role: 'deletion_auditor' } });
    expect(result.decision).toBe('allow');
    const wrongRole = evaluateDeletionGovernancePolicy({ ...base, action: 'read_deletion_audit' });
    expect(wrongRole.reasonCodes).toContain('role_not_permitted');
  });

  it.each(['grant_privilege', 'revoke_privilege', 'release_hold', 'delete_data', 'replay_deletion'])(
    'always denies %s even to a privilege administrator', (action) => {
      const result = evaluateDeletionGovernancePolicy({ ...base, action, actor: { ...base.actor!, role: 'privilege_administrator' } });
      expect(result.decision).toBe('deny');
      expect(result.reasonCodes).toContain('action_disabled_by_policy');
    },
  );

  it('fails closed for unknown actions, roles, inactive actors, and missing MFA', () => {
    const unknown = evaluateDeletionGovernancePolicy({ ...base, action: 'grant_superuser' });
    const wrongRole = evaluateDeletionGovernancePolicy({ ...base, actor: { ...base.actor!, role: 'admin' } });
    const inactive = evaluateDeletionGovernancePolicy({ ...base, actor: { ...base.actor!, active: false } });
    const noMfa = evaluateDeletionGovernancePolicy({ ...base, actor: { ...base.actor!, mfaVerified: false } });
    expect(unknown.reasonCodes).toContain('unknown_action');
    expect(wrongRole.reasonCodes).toContain('role_not_permitted');
    expect(inactive.reasonCodes).toContain('actor_inactive');
    expect(noMfa.reasonCodes).toContain('mfa_not_verified');
    expect([unknown, wrongRole, inactive, noMfa].every((item) => item.decision === 'deny')).toBe(true);
  });

  it('requires the request to remain on hold for review and attestation', () => {
    const review = evaluateDeletionGovernancePolicy({ ...base, requestStatus: 'queued' });
    const attestation = evaluateDeletionGovernancePolicy({
      ...base, action: 'attest_hold_review', requestStatus: 'completed',
      actor: { ...base.actor!, role: 'independent_hold_reviewer' },
      originalReviewerUserId: reviewerId, originalReviewerAuthorityId: 'authority-review-a',
    });
    expect(review.reasonCodes).toContain('request_not_on_hold');
    expect(attestation.reasonCodes).toContain('request_not_on_hold');
  });

  it('enforces separation of duties and requires requester identity', () => {
    const requesterReview = evaluateDeletionGovernancePolicy({ ...base, requesterUserId: actorId });
    const selfAttestation = evaluateDeletionGovernancePolicy({
      ...base, action: 'attest_hold_review', actor: { ...base.actor!, role: 'independent_hold_reviewer' },
      originalReviewerUserId: actorId, originalReviewerAuthorityId: 'authority-review-a',
    });
    expect(requesterReview.reasonCodes).toContain('requester_cannot_review_own_request');
    expect(evaluateDeletionGovernancePolicy({ ...base, requesterUserId: null }).reasonCodes).toContain('requester_id_required');
    expect(selfAttestation.reasonCodes).toContain('attester_not_independent');
  });

  it('fails closed when the actor context is missing', () => {
    const result = evaluateDeletionGovernancePolicy({ ...base, actor: null });
    expect(result.decision).toBe('deny');
    expect(result.reasonCodes).toContain('actor_missing');
  });

  it('denies malformed identifiers and always disables privileged side effects', () => {
    const result = evaluateDeletionGovernancePolicy({ ...base, deletionRequestId: 'bad' });
    expect(result.decision).toBe('deny');
    expect(result.reasonCodes).toContain('invalid_deletion_request_id');
    expect(result).toMatchObject({ automaticMutationAllowed: false, privilegeGrantAllowed: false, privilegeRevokeAllowed: false, holdReleaseAllowed: false, deletionAllowed: false, replayAllowed: false });
  });
});
{Ͳ֭ڍ