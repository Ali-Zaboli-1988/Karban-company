import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  buildIndependentDeletionApprovalSigningMessage,
  calculateIndependentDeletionApprovalHash,
  verifyIndependentDeletionApproval,
} from './deletion-governance-independent-approval';
import type {
  IndependentDeletionApprovalPayload,
  IndependentDeletionApprovalSigner,
  TrustedDeletionApprover,
} from './deletion-governance-independent-approval';

const payload: IndependentDeletionApprovalPayload = {
  approvalId: '11111111-1111-4111-8111-111111111111',
  deletionRequestId: '22222222-2222-4222-8222-222222222222',
  subjectType: 'user',
  subjectId: '33333333-3333-4333-8333-333333333333',
  requestVersion: 7,
  requestDigestSha256: 'a'.repeat(64),
  holdCode: 'manual_review',
  requestStatus: 'on_hold',
  requiredApprovalCount: 2,
};

function makeSigner(userId: string, authorityId: string, role: string) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const unsigned = { userId, authorityId, role, keyId: `key-${userId.slice(0, 8)}` };
  const signatureBase64 = sign(null, buildIndependentDeletionApprovalSigningMessage(payload, unsigned), privateKey).toString('base64');
  const approval: IndependentDeletionApprovalSigner = { ...unsigned, signatureBase64 };
  const trusted: TrustedDeletionApprover = {
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    keyId: unsigned.keyId,
    authorityId,
    role: role as TrustedDeletionApprover['role'],
    active: true,
  };
  return { approval, trusted };
}

function validEvidence() {
  const first = makeSigner('44444444-4444-4444-8444-444444444444', 'authority-a', 'deletion_approver');
  const second = makeSigner('55555555-5555-4555-8555-555555555555', 'authority-b', 'independent_deletion_authority');
  return {
    approvals: [first.approval, second.approval],
    trusted: { [first.approval.userId]: first.trusted, [second.approval.userId]: second.trusted },
  };
}

describe('independent deletion approval verifier — Stage 200', () => {
  it('verifies two Ed25519 approvals from distinct users, authorities and roles', () => {
    const evidence = validEvidence();
    const result = verifyIndependentDeletionApproval(payload, evidence.approvals, evidence.trusted);
    expect(result).toMatchObject({ status: 'verified', verifiedApproverCount: 2, requiredApprovalCount: 2, errors: [] });
    expect(result.approvalHash).toBe(calculateIndependentDeletionApprovalHash(payload));
  });

  it('rejects thresholds below two, above the role set, or not met', () => {
    const evidence = validEvidence();
    expect(verifyIndependentDeletionApproval({ ...payload, requiredApprovalCount: 1 }, evidence.approvals, evidence.trusted).errors)
      .toContain('approval_threshold_out_of_range');
    expect(verifyIndependentDeletionApproval({ ...payload, requiredApprovalCount: 3 }, evidence.approvals, evidence.trusted).errors)
      .toContain('approval_threshold_not_met');
  });

  it('rejects duplicate users, authorities and roles', () => {
    const evidence = validEvidence();
    const duplicateUser = [evidence.approvals[0], { ...evidence.approvals[1], userId: evidence.approvals[0].userId }];
    const duplicateAuthority = [evidence.approvals[0], { ...evidence.approvals[1], authorityId: evidence.approvals[0].authorityId }];
    const duplicateRole = [evidence.approvals[0], { ...evidence.approvals[1], role: evidence.approvals[0].role }];
    expect(verifyIndependentDeletionApproval(payload, duplicateUser, evidence.trusted).errors).toContain('duplicate_approver_user');
    expect(verifyIndependentDeletionApproval(payload, duplicateAuthority, evidence.trusted).errors).toContain('duplicate_approver_authority');
    expect(verifyIndependentDeletionApproval(payload, duplicateRole, evidence.trusted).errors).toContain('duplicate_approver_role');
  });

  it('rejects untrusted, inactive, mismatched-role and mismatched-authority signers', () => {
    const evidence = validEvidence();
    const untrusted = verifyIndependentDeletionApproval(payload, evidence.approvals, {});
    expect(untrusted.errors).toContain('approver_not_trusted_or_inactive');
    const trusted = { ...evidence.trusted };
    trusted[evidence.approvals[0].userId] = { ...trusted[evidence.approvals[0].userId], active: false };
    expect(verifyIndependentDeletionApproval(payload, evidence.approvals, trusted).errors).toContain('approver_not_trusted_or_inactive');
    const roleMismatch = { ...evidence.trusted };
    roleMismatch[evidence.approvals[0].userId] = { ...roleMismatch[evidence.approvals[0].userId], role: 'legal_deletion_authority' };
    expect(verifyIndependentDeletionApproval(payload, evidence.approvals, roleMismatch).errors).toContain('approver_role_mismatch');
    const keyMismatch = { ...evidence.trusted };
    keyMismatch[evidence.approvals[0].userId] = { ...keyMismatch[evidence.approvals[0].userId], keyId: 'rotated-key' };
    expect(verifyIndependentDeletionApproval(payload, evidence.approvals, keyMismatch).errors).toContain('approver_key_id_mismatch');
    const authorityMismatch = { ...evidence.trusted };
    authorityMismatch[evidence.approvals[0].userId] = { ...authorityMismatch[evidence.approvals[0].userId], authorityId: 'authority-other' };
    expect(verifyIndependentDeletionApproval(payload, evidence.approvals, authorityMismatch).errors).toContain('approver_authority_mismatch');
  });

  it('binds each signature to the approval payload and signer identity', () => {
    const evidence = validEvidence();
    const changedPayload = { ...payload, requestVersion: payload.requestVersion + 1 };
    expect(verifyIndependentDeletionApproval(changedPayload, evidence.approvals, evidence.trusted).errors)
      .toContain('approval_signature_invalid');
    const swapped = [{ ...evidence.approvals[0], userId: evidence.approvals[1].userId }, evidence.approvals[1]];
    expect(verifyIndependentDeletionApproval(payload, swapped, evidence.trusted).errors).toContain('duplicate_approver_user');
  });

  it('rejects malformed payload, signatures and requests not on hold', () => {
    const evidence = validEvidence();
    expect(verifyIndependentDeletionApproval({ ...payload, subjectId: 'bad' }, evidence.approvals, evidence.trusted).errors)
      .toContain('invalid_subject_id');
    expect(verifyIndependentDeletionApproval({ ...payload, requestStatus: 'queued' }, evidence.approvals, evidence.trusted).errors)
      .toContain('request_not_on_hold');
    const malformed = [{ ...evidence.approvals[0], signatureBase64: 'not-base64' }, evidence.approvals[1]];
    expect(verifyIndependentDeletionApproval(payload, malformed, evidence.trusted).errors).toContain('invalid_signature_encoding');
  });

  it('fails closed for a malformed approval record instead of throwing', () => {
    const evidence = validEvidence();
    const malformed = [null, evidence.approvals[1]] as unknown as IndependentDeletionApprovalSigner[];
    const result = verifyIndependentDeletionApproval(payload, malformed, evidence.trusted);
    expect(result.status).toBe('rejected');
    expect(result.errors).toContain('invalid_approval_record');
  });

  it('never authorizes release, deletion, replay or automatic mutation', () => {
    const evidence = validEvidence();
    expect(verifyIndependentDeletionApproval(payload, evidence.approvals, evidence.trusted)).toMatchObject({
      automaticMutationAllowed: false,
      replayAllowed: false,
      deletionAllowed: false,
      releaseAllowed: false,
    });
  });
});
