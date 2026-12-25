import { evaluateDeletionHoldReview } from './deletion-governance-hold-review.js';
import type { DeletionHoldReviewInput } from './deletion-governance-hold-review.js';

const validReview: DeletionHoldReviewInput = {
  deletionRequestId: '11111111-1111-4111-8111-111111111111',
  reviewerUserId: '22222222-2222-4222-8222-222222222222',
  action: 'confirm_hold',
  holdCode: 'legal_review',
  rationale: 'Legal review remains pending; maintain the existing hold.',
  evidenceReference: 'case-record:LEGAL-2026-0042',
};

describe('deletion governance controlled hold review — Stage 197', () => {
  it('accepts a well-formed confirmation while preserving the hold', () => {
    expect(evaluateDeletionHoldReview(validReview)).toEqual({
      accepted: true,
      status: 'on_hold',
      action: 'confirm_hold',
      automaticMutationAllowed: false,
      replayAllowed: false,
      deletionAllowed: false,
      releaseAllowed: false,
      errors: [],
    });
  });

  it('accepts escalation without changing the held state', () => {
    const result = evaluateDeletionHoldReview({ ...validReview, action: 'escalate' });
    expect(result.accepted).toBe(true);
    expect(result.action).toBe('escalate');
    expect(result.status).toBe('on_hold');
    expect(result.releaseAllowed).toBe(false);
  });

  it('rejects malformed request and reviewer identifiers', () => {
    const result = evaluateDeletionHoldReview({
      ...validReview,
      deletionRequestId: 'not-a-uuid',
      reviewerUserId: 'also-invalid',
    });
    expect(result.accepted).toBe(false);
    expect(result.errors).toContain('invalid_deletion_request_id');
    expect(result.errors).toContain('invalid_reviewer_user_id');
    expect(result.action).toBeNull();
  });

  it('rejects missing or out-of-range rationale and evidence reference', () => {
    const result = evaluateDeletionHoldReview({
      ...validReview,
      rationale: 'too short',
      evidenceReference: ' ',
    });
    expect(result.accepted).toBe(false);
    expect(result.errors).toContain('rationale_length_out_of_range');
    expect(result.errors).toContain('evidence_reference_length_out_of_range');
  });

  it('never authorizes release, deletion, replay, or automatic mutation', () => {
    const result = evaluateDeletionHoldReview(validReview);
    expect(result).toMatchObject({
      releaseAllowed: false,
      deletionAllowed: false,
      replayAllowed: false,
      automaticMutationAllowed: false,
      status: 'on_hold',
    });
  });
});
