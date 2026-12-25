export type DeletionGovernanceAction =
  | 'review_hold'
  | 'attest_hold_review'
  | 'read_deletion_audit'
  | 'grant_privilege'
  | 'revoke_privilege'
  | 'release_hold'
  | 'delete_data'
  | 'replay_deletion';

export interface DeletionGovernancePrincipal {
  userId: string;
  role: string;
  active: boolean;
  mfaVerified: boolean;
  authorityId: string;
}

export interface DeletionGovernancePolicyInput {
  action: string;
  deletionRequestId: string | null;
  requestStatus: string | null;
  actor: DeletionGovernancePrincipal | null;
  requesterUserId?: string | null;
  originalReviewerUserId?: string | null;
  originalReviewerAuthorityId?: string | null;
}

export interface DeletionGovernancePolicyDecision {
  policyVersion: 'deletion-governance-v1';
  decision: 'allow' | 'deny';
  action: string;
  reasonCodes: string[];
  automaticMutationAllowed: false;
  privilegeGrantAllowed: false;
  privilegeRevokeAllowed: false;
  holdReleaseAllowed: false;
  deletionAllowed: false;
  replayAllowed: false;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ALLOWED_ACTIONS = new Set([
  'review_hold', 'attest_hold_review', 'read_deletion_audit', 'grant_privilege',
  'revoke_privilege', 'release_hold', 'delete_data', 'replay_deletion',
]);
const DISABLED_ACTIONS = new Set([
  'grant_privilege', 'revoke_privilege', 'release_hold', 'delete_data', 'replay_deletion',
]);

/**
 * Stage 199 is a pure policy contract. Actor and request facts are not
 * authenticated here; callers must resolve them from trusted server-side
 * identity, MFA, authority and database state before any future integration.
 */
export function evaluateDeletionGovernancePolicy(
  input: DeletionGovernancePolicyInput,
): DeletionGovernancePolicyDecision {
  const reasons: string[] = [];
  const actor = input.actor;
  const actionKnown = ALLOWED_ACTIONS.has(input.action);

  if (!actionKnown) reasons.push('unknown_action');
  if (!input.deletionRequestId || !UUID_PATTERN.test(input.deletionRequestId)) reasons.push('invalid_deletion_request_id');
  if (!actor) reasons.push('actor_missing');
  else {
    if (!UUID_PATTERN.test(actor.userId)) reasons.push('invalid_actor_user_id');
    if (!actor.active) reasons.push('actor_inactive');
    if (!actor.mfaVerified) reasons.push('mfa_not_verified');
    if (!actor.authorityId.trim() || actor.authorityId.length > 128) reasons.push('invalid_actor_authority');
  }

  const expectedRole: Record<string, string> = {
    review_hold: 'deletion_hold_reviewer',
    attest_hold_review: 'independent_hold_reviewer',
    read_deletion_audit: 'deletion_auditor',
  };

  if (DISABLED_ACTIONS.has(input.action)) reasons.push('action_disabled_by_policy');
  else if (actionKnown && expectedRole[input.action] && actor?.role !== expectedRole[input.action]) {
    reasons.push('role_not_permitted');
  }

  if (['review_hold', 'attest_hold_review'].includes(input.action) && input.requestStatus !== 'on_hold') {
    reasons.push('request_not_on_hold');
  }
  if (input.action === 'review_hold' && !input.requesterUserId) reasons.push('requester_id_required');
  else if (input.requesterUserId && !UUID_PATTERN.test(input.requesterUserId)) reasons.push('invalid_requester_user_id');
  if (input.originalReviewerUserId && !UUID_PATTERN.test(input.originalReviewerUserId)) {
    reasons.push('invalid_original_reviewer_user_id');
  }

  if (input.action === 'review_hold' && input.requesterUserId === actor?.userId) {
    reasons.push('requester_cannot_review_own_request');
  }
  if (input.action === 'attest_hold_review') {
    if (!input.originalReviewerUserId) reasons.push('original_reviewer_required');
    else if (input.originalReviewerUserId === actor?.userId) reasons.push('attester_not_independent');
    if (!input.originalReviewerAuthorityId?.trim()) reasons.push('original_reviewer_authority_required');
    else if (actor && input.originalReviewerAuthorityId === actor.authorityId) {
      reasons.push('attester_authority_not_independent');
    }
  }

  return {
    policyVersion: 'deletion-governance-v1',
    decision: reasons.length === 0 ? 'allow' : 'deny',
    action: input.action,
    reasonCodes: reasons,
    automaticMutationAllowed: false,
    privilegeGrantAllowed: false,
    privilegeRevokeAllowed: false,
    holdReleaseAllowed: false,
    deletionAllowed: false,
    replayAllowed: false,
  };
}
{Ͳ֭ڍ