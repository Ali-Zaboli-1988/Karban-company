export type DeletionGovernanceHoldCode =
  | 'legal_review'
  | 'open_case'
  | 'ownership_conflict'
  | 'retention_review'
  | 'manual_review';

export interface DeletionGovernancePreflightEvidence {
  subjectExists: boolean;
  legalHoldCheckComplete: boolean;
  openCaseCheckComplete: boolean;
  ownershipCheckComplete: boolean;
  retentionCheckComplete: boolean;
  legalHoldActive: boolean;
  openCaseActive: boolean;
  ownershipConflict: boolean;
  retentionObligation: boolean;
}

export interface DeletionGovernancePreflightDecision {
  status: 'on_hold';
  holdCode: DeletionGovernanceHoldCode;
  automaticMutationAllowed: false;
  replayAllowed: false;
  deletionAllowed: false;
  reasons: string[];
}

/**
 * Stage 196 deliberately establishes a fail-closed boundary only. A clear
 * preflight is not deletion authorization: all requests remain on hold until
 * a separately reviewed, independently evidenced release workflow exists.
 */
export function evaluateDeletionGovernancePreflight(
  evidence: DeletionGovernancePreflightEvidence,
): DeletionGovernancePreflightDecision {
  const reasons: string[] = [];

  if (!evidence.subjectExists) reasons.push('subject_missing_or_unverified');
  if (!evidence.legalHoldCheckComplete) reasons.push('legal_hold_check_incomplete');
  if (!evidence.openCaseCheckComplete) reasons.push('open_case_check_incomplete');
  if (!evidence.ownershipCheckComplete) reasons.push('ownership_check_incomplete');
  if (!evidence.retentionCheckComplete) reasons.push('retention_check_incomplete');
  if (evidence.legalHoldActive) reasons.push('legal_hold_active');
  if (evidence.openCaseActive) reasons.push('open_case_active');
  if (evidence.ownershipConflict) reasons.push('ownership_conflict');
  if (evidence.retentionObligation) reasons.push('retention_obligation');

  const holdCode: DeletionGovernanceHoldCode =
    evidence.legalHoldActive || !evidence.legalHoldCheckComplete
      ? 'legal_review'
      : evidence.openCaseActive || !evidence.openCaseCheckComplete
        ? 'open_case'
        : evidence.ownershipConflict || !evidence.ownershipCheckComplete
          ? 'ownership_conflict'
          : evidence.retentionObligation || !evidence.retentionCheckComplete
            ? 'retention_review'
            : 'manual_review';

  if (!evidence.subjectExists && reasons.length === 1) {
    reasons.push('manual_identity_review_required');
  }
  if (reasons.length === 0) reasons.push('independent_release_authority_not_implemented');

  return {
    status: 'on_hold',
    holdCode,
    automaticMutationAllowed: false,
    replayAllowed: false,
    deletionAllowed: false,
    reasons,
  };
}
