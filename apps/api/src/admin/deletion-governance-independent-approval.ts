import { createHash, createPublicKey, verify as verifySignature } from 'node:crypto';

export type DeletionApprovalRole =
  | 'deletion_approver'
  | 'independent_deletion_authority'
  | 'legal_deletion_authority'
  | 'data_protection_authority';

export interface IndependentDeletionApprovalPayload {
  approvalId: string;
  deletionRequestId: string;
  subjectType: 'user' | 'company';
  subjectId: string;
  requestVersion: number;
  requestDigestSha256: string;
  holdCode: 'legal_review' | 'open_case' | 'ownership_conflict' | 'retention_review' | 'manual_review';
  requestStatus: string;
  requiredApprovalCount: number;
}

export interface IndependentDeletionApprovalSigner {
  userId: string;
  authorityId: string;
  role: string;
  keyId: string;
  signatureBase64: string;
}

export interface TrustedDeletionApprover {
  publicKeyPem: string;
  keyId: string;
  authorityId: string;
  role: DeletionApprovalRole;
  active: boolean;
}

export interface IndependentDeletionApprovalDecision {
  status: 'verified' | 'rejected';
  approvalHash: string | null;
  verifiedApproverCount: number;
  requiredApprovalCount: number;
  automaticMutationAllowed: false;
  replayAllowed: false;
  deletionAllowed: false;
  releaseAllowed: false;
  errors: string[];
}

const DOMAIN = 'KARBANCO:INDEPENDENT-DELETION-APPROVAL:V1\n';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256_PATTERN = /^[a-f0-9]{64}$/i;
const APPROVER_ROLES = new Set<DeletionApprovalRole>([
  'deletion_approver',
  'independent_deletion_authority',
  'legal_deletion_authority',
  'data_protection_authority',
]);

function canonicalPayload(payload: IndependentDeletionApprovalPayload): string {
  return JSON.stringify({
    approvalId: payload.approvalId,
    deletionRequestId: payload.deletionRequestId,
    holdCode: payload.holdCode,
    requestDigestSha256: payload.requestDigestSha256.toLowerCase(),
    requestStatus: payload.requestStatus,
    requestVersion: payload.requestVersion,
    requiredApprovalCount: payload.requiredApprovalCount,
    subjectId: payload.subjectId,
    subjectType: payload.subjectType,
    version: 1,
  });
}

/** Stable signing input for external approval signers; it never handles private keys. */
export function buildIndependentDeletionApprovalSigningMessage(
  payload: IndependentDeletionApprovalPayload,
  signer: Omit<IndependentDeletionApprovalSigner, 'signatureBase64'>,
): Buffer {
  return Buffer.from(DOMAIN + JSON.stringify({
    approval: JSON.parse(canonicalPayload(payload)),
    signer: {
      authorityId: signer.authorityId,
      keyId: signer.keyId,
      role: signer.role,
      userId: signer.userId,
    },
  }), 'utf8');
}

export function calculateIndependentDeletionApprovalHash(
  payload: IndependentDeletionApprovalPayload,
): string {
  return createHash('sha256').update(DOMAIN + canonicalPayload(payload), 'utf8').digest('hex');
}

/**
 * Verifies a threshold of independent Ed25519 approvals. Trusted keys are
 * caller-supplied; a verified result is evidence only and never releases a hold
 * or authorizes deletion, replay, or any automatic mutation.
 */
export function verifyIndependentDeletionApproval(
  payload: IndependentDeletionApprovalPayload,
  approvals: readonly IndependentDeletionApprovalSigner[],
  trustedApprovers: Readonly<Record<string, TrustedDeletionApprover>>,
): IndependentDeletionApprovalDecision {
  const errors: string[] = [];
  if (!payload || typeof payload !== 'object') {
    return rejectedDecision(['approval_payload_missing_or_invalid'], 0);
  }

  const threshold = payload.requiredApprovalCount;
  if (!UUID_PATTERN.test(payload.approvalId)) errors.push('invalid_approval_id');
  if (!UUID_PATTERN.test(payload.deletionRequestId)) errors.push('invalid_deletion_request_id');
  if (!['user', 'company'].includes(payload.subjectType)) errors.push('invalid_subject_type');
  if (!UUID_PATTERN.test(payload.subjectId)) errors.push('invalid_subject_id');
  if (!Number.isSafeInteger(payload.requestVersion) || payload.requestVersion < 1) errors.push('invalid_request_version');
  if (!SHA256_PATTERN.test(payload.requestDigestSha256)) errors.push('invalid_request_digest');
  if (!['legal_review', 'open_case', 'ownership_conflict', 'retention_review', 'manual_review'].includes(payload.holdCode)) {
    errors.push('invalid_hold_code');
  }
  if (payload.requestStatus !== 'on_hold') errors.push('request_not_on_hold');
  if (!Number.isSafeInteger(threshold) || threshold < 2 || threshold > APPROVER_ROLES.size) {
    errors.push('approval_threshold_out_of_range');
  }

  const submittedApprovals = Array.isArray(approvals) ? approvals : [];
  if (!Array.isArray(approvals)) errors.push('approvals_missing_or_invalid');
  if (submittedApprovals.length > APPROVER_ROLES.size) errors.push('too_many_approvals');
  if (submittedApprovals.length < threshold) errors.push('approval_threshold_not_met');
  if (errors.length > 0) return rejectedDecision(errors, threshold);

  const trustedDirectory = trustedApprovers && typeof trustedApprovers === 'object' ? trustedApprovers : {};
  const seenUsers = new Set<string>();
  const seenAuthorities = new Set<string>();
  const seenRoles = new Set<string>();
  let verifiedApproverCount = 0;

  for (const approval of submittedApprovals) {
    if (!approval || typeof approval !== 'object') {
      errors.push('invalid_approval_record');
      continue;
    }
    const beforeRecordValidation = errors.length;
    const userId = typeof approval.userId === 'string' ? approval.userId : '';
    const authorityId = typeof approval.authorityId === 'string' ? approval.authorityId : '';
    const role = typeof approval.role === 'string' ? approval.role : '';
    const keyId = typeof approval.keyId === 'string' ? approval.keyId : '';
    const signatureBase64 = typeof approval.signatureBase64 === 'string' ? approval.signatureBase64 : '';

    if (!UUID_PATTERN.test(userId)) errors.push('invalid_approver_user_id');
    if (!authorityId.trim() || authorityId !== authorityId.trim() || authorityId.length > 128) errors.push('invalid_approver_authority');
    if (!keyId.trim() || keyId !== keyId.trim() || keyId.length > 128) errors.push('invalid_approver_key_id');
    if (!APPROVER_ROLES.has(role as DeletionApprovalRole)) errors.push('approver_role_not_permitted');
    if (errors.length > beforeRecordValidation) continue;

    const normalizedUserId = userId.toLowerCase();
    const normalizedAuthorityId = authorityId.toLowerCase();
    if (seenUsers.has(normalizedUserId)) errors.push('duplicate_approver_user');
    if (seenAuthorities.has(normalizedAuthorityId)) errors.push('duplicate_approver_authority');
    if (seenRoles.has(role)) errors.push('duplicate_approver_role');
    seenUsers.add(normalizedUserId);
    seenAuthorities.add(normalizedAuthorityId);
    seenRoles.add(role);

    const trusted = trustedDirectory[userId] ?? trustedDirectory[normalizedUserId];
    if (!trusted || typeof trusted !== 'object' || !trusted.active) {
      errors.push('approver_not_trusted_or_inactive');
      continue;
    }
    if (trusted.authorityId !== authorityId) errors.push('approver_authority_mismatch');
    if (trusted.role !== role) errors.push('approver_role_mismatch');
    if (trusted.keyId !== keyId) errors.push('approver_key_id_mismatch');
    if (typeof trusted.publicKeyPem !== 'string' || !trusted.publicKeyPem.trim()) {
      errors.push('trusted_approver_public_key_invalid');
    }
    if (errors.length > beforeRecordValidation) continue;

    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(signatureBase64)) {
      errors.push('invalid_signature_encoding');
      continue;
    }
    const signature = Buffer.from(signatureBase64, 'base64');
    if (signature.length !== 64 || signature.toString('base64') !== signatureBase64) {
      errors.push('invalid_signature_length');
      continue;
    }

    try {
      const message = buildIndependentDeletionApprovalSigningMessage(payload, {
        userId,
        authorityId,
        role,
        keyId,
      });
      const valid = verifySignature(null, message, createPublicKey(trusted.publicKeyPem), signature);
      if (!valid) errors.push('approval_signature_invalid');
      else verifiedApproverCount += 1;
    } catch {
      errors.push('trusted_approver_public_key_invalid');
    }
  }

  if (verifiedApproverCount < threshold && !errors.includes('approval_threshold_not_met')) {
    errors.push('verified_approval_threshold_not_met');
  }

  const accepted = errors.length === 0 && verifiedApproverCount >= threshold;
  return {
    status: accepted ? 'verified' : 'rejected',
    approvalHash: accepted ? calculateIndependentDeletionApprovalHash(payload) : null,
    verifiedApproverCount,
    requiredApprovalCount: threshold,
    automaticMutationAllowed: false,
    replayAllowed: false,
    deletionAllowed: false,
    releaseAllowed: false,
    errors,
  };
}

function rejectedDecision(
  errors: string[],
  requiredApprovalCount: number,
): IndependentDeletionApprovalDecision {
  return {
    status: 'rejected',
    approvalHash: null,
    verifiedApproverCount: 0,
    requiredApprovalCount,
    automaticMutationAllowed: false,
    replayAllowed: false,
    deletionAllowed: false,
    releaseAllowed: false,
    errors,
  };
}
