import { evaluateDeletionGovernancePreflight } from './deletion-governance-preflight.js';
import type { DeletionGovernancePreflightEvidence } from './deletion-governance-preflight.js';

const completeEvidence: DeletionGovernancePreflightEvidence = {
  subjectExists: true,
  legalHoldCheckComplete: true,
  openCaseCheckComplete: true,
  ownershipCheckComplete: true,
  retentionCheckComplete: true,
  legalHoldActive: false,
  openCaseActive: false,
  ownershipConflict: false,
  retentionObligation: false,
};

describe('deletion governance preflight — Stage 196', () => {
  it('keeps even a fully checked, clear request on hold until release authority exists', () => {
    expect(evaluateDeletionGovernancePreflight(completeEvidence)).toEqual({
      status: 'on_hold',
      holdCode: 'manual_review',
      automaticMutationAllowed: false,
      replayAllowed: false,
      deletionAllowed: false,
      reasons: ['independent_release_authority_not_implemented'],
    });
  });

  it('fails closed when any evidence check is incomplete', () => {
    const result = evaluateDeletionGovernancePreflight({
      ...completeEvidence,
      legalHoldCheckComplete: false,
      ownershipCheckComplete: false,
    });
    expect(result.status).toBe('on_hold');
    expect(result.holdCode).toBe('legal_review');
    expect(result.reasons).toContain('legal_hold_check_incomplete');
    expect(result.reasons).toContain('ownership_check_incomplete');
    expect(result.deletionAllowed).toBe(false);
  });

  it('prioritizes an active legal hold over other review conditions', () => {
    const result = evaluateDeletionGovernancePreflight({
      ...completeEvidence,
      legalHoldActive: true,
      openCaseActive: true,
      ownershipConflict: true,
      retentionObligation: true,
    });
    expect(result.holdCode).toBe('legal_review');
    expect(result.reasons).toEqual([
      'legal_hold_active',
      'open_case_active',
      'ownership_conflict',
      'retention_obligation',
    ]);
  });

  it('requires identity review when the subject cannot be established', () => {
    const result = evaluateDeletionGovernancePreflight({
      ...completeEvidence,
      subjectExists: false,
    });
    expect(result.status).toBe('on_hold');
    expect(result.reasons).toContain('subject_missing_or_unverified');
    expect(result.reasons).toContain('manual_identity_review_required');
  });

  it('never permits mutation, replay, or deletion for any input', () => {
    const result = evaluateDeletionGovernancePreflight({
      ...completeEvidence,
      subjectExists: false,
      legalHoldCheckComplete: false,
      openCaseCheckComplete: false,
      ownershipCheckComplete: false,
      retentionCheckComplete: false,
      legalHoldActive: true,
      openCaseActive: true,
      ownershipConflict: true,
      retentionObligation: true,
    });
    expect(result).toMatchObject({
      automaticMutationAllowed: false,
      replayAllowed: false,
      deletionAllowed: false,
      status: 'on_hold',
    });
  });
});
