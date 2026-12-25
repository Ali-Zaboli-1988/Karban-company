import { createHash, createPublicKey, verify as verifySignature } from 'node:crypto';

export interface DeletionHoldReviewAttestationPayload {
  reviewId: string;
  deletionRequestId: string;
  originalReviewerUserId: string;
  action: 'confirm_hold' | 'escalate';
  holdCode: 'legal_review' | 'open_case' | 'ownership_conflict' | 'retention_review' | 'manual_review';
  reviewRecordSha256: string;
  attesterUserId: string;
  attesterAuthorityId: string;
  keyId: string;
  signatureBase64: string;
}

export interface TrustedDeletionHoldAttester {
  publicKeyPem: string;
  authorityId: string;
  role: 'independent_hold_reviewer';
  active: boolean;
}

export interface DeletionHoldReviewAttestationDecision {
  status: 'attested' | 'rejected';
  attestationHash: string | null;
  automaticMutationAllowed: false;
  replayAllowed: false;
  deletionAllowed: false;
  releaseAllowed: false;
  errors: string[];
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256_PATTERN = /^[a-f0-9]{64}$/i;
const DOMAIN = 'KARBANCO:DELETION-HOLD-REVIEW-ATTESTATION:V1\n';

function canonicalPayload(payload: DeletionHoldReviewAttestationPayload): string {
  return JSON.stringify({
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
}

/**
 * Verifies an independent Ed25519 attestation over an immutable review digest.
 * Trusted keys are supplied by the caller; this module does not manage keys,
 * persist evidence, authorize release, or perform deletion/replay operations.
 */
export function verifyDeletionHoldReviewAttestation(
  payload: DeletionHoldReviewAttestationPayload,
  trustedAttesters: Readonly<Record<string, TrustedDeletionHoldAttester>>,
): DeletionHoldReviewAttestationDecision {
  const errors: string[] = [];
  if (!UUID_PATTERN.test(payload.reviewId)) errors.push('invalid_review_id');
  if (!UUID_PATTERN.test(payload.deletionRequestId)) errors.push('invalid_deletion_request_id');
  if (!UUID_PATTERN.test(payload.originalReviewerUserId)) errors.push('invalid_original_reviewer_id');
  if (!UUID_PATTERN.test(payload.attesterUserId)) errors.push('invalid_attester_id');
  if (payload.attesterUserId === payload.originalReviewerUserId) errors.push('attester_not_independent');
  if (!SHA256_PATTERN.test(payload.reviewRecordSha256)) errors.push('invalid_review_record_digest');
  if (!payload.attesterAuthorityId.trim() || payload.attesterAuthorityId.length > 128) {
    errors.push('invalid_attester_authority');
  }
  if (!payload.keyId.trim() || payload.keyId.length > 128) errors.push('invalid_key_id');
  if (!['confirm_hold', 'escalate'].includes(payload.action)) errors.push('invalid_review_action');
  if (!['legal_review', 'open_case', 'ownership_conflict', 'retention_review', 'manual_review'].includes(payload.holdCode)) {
    errors.push('invalid_hold_code');
  }

  const trusted = trustedAttesters[payload.attesterUserId];
  if (!trusted || !trusted.active) errors.push('attester_not_trusted_or_inactive');
  else {
    if (trusted.role !== 'independent_hold_reviewer') errors.push('attester_role_not_permitted');
    if (trusted.authorityId !== payload.attesterAuthorityId) errors.push('attester_authority_mismatch');
  }

  let signature: Buffer | null = null;
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(payload.signatureBase64)) {
    errors.push('invalid_signature_encoding');
  } else {
    signature = Buffer.from(payload.signatureBase64, 'base64');
    if (signature.length !== 64) errors.push('invalid_signature_length');
  }

  if (errors.length === 0 && trusted && signature) {
    try {
      const message = Buffer.from(DOMAIN + canonicalPayload(payload), 'utf8');
      const valid = verifySignature(null, message, createPublicKey(trusted.publicKeyPem), signature);
      if (!valid) errors.push('signature_invalid');
    } catch {
      errors.push('trusted_public_key_invalid');
    }
  }

  const accepted = errors.length === 0;
  const attestationHash = accepted
    ? createHash('sha256').update(DOMAIN + canonicalPayload(payload), 'utf8').digest('hex')
    : null;

  return {
    status: accepted ? 'attested' : 'rejected',
    attestationHash,
    automaticMutationAllowed: false,
    replayAllowed: false,
    deletionAllowed: false,
    releaseAllowed: false,
    errors,
  };
}
