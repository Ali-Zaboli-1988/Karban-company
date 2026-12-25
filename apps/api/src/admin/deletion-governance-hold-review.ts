export type DeletionHoldReviewAction = 'confirm_hold' | 'escalate';

export interface DeletionHoldReviewInput {
  deletionRequestId: string;
  reviewerUserId: string;
  action: DeletionHoldReviewAction;
  holdCode: 'legal_review' | 'open_case' | 'ownership_conflict' | 'retention_review' | 'manual_review';
  rationale: string;
  evidenceReference: string;
}

export interface DeletionHoldReviewDecision {
  accepted: boolean;
  status: 'on_hold';
  action: DeletionHoldReviewAction | null;
  automaticMutationAllowed: false;
  replayAllowed: false;
  deletionAllowed: false;
  releaseAllowed: false;
  errors: string[];
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Stage 197 validates a controlled review event only. Persistence must use the
 * append-only deletion_hold_reviews ledger; neither action can release a hold.
 */
export function evaluateDeletionHoldReview(
  input: DeletionHoldReviewInput,
): DeletionHoldReviewDecision {
  const errors: string[] = [];
  if (!UUID_PATTERN.test(input.deletionRequestId)) errors.push('invalid_deletion_request_id');
  if (!UUID_PATTERN.test(input.reviewerUserId)) errors.push('invalid_reviewer_user_id');
  if (input.action !== 'confirm_hold' && input.action !== 'escalate') {
    errors.push('invalid_review_action');
  }
  if (input.rationale.trim().length < 20 || input.rationale.trim().length > 4000) {
    errors.push('rationale_length_out_of_range');
  }
  if (input.evidenceReference.trim().length < 1 || input.evidenceReference.trim().length > 512) {
    errors.push('evidence_reference_length_out_of_range');
  }

  return {
    accepted: errors.length === 0,
    status: 'on_hold',
    action: errors.length === 0 ? input.action : null,
    automaticMutationAllowed: false,
    replayAllowed: false,
    deletionAllowed: false,
    releaseAllowed: false,
    errors,
  };
}
