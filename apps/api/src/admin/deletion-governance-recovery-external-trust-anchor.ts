import { createHash, createPublicKey, verify } from 'node:crypto';
import type { RecoveryAuthorityContract } from './deletion-governance-recovery-authority-contract.js';
import { hashRecoveryGovernanceRosterTerminalAnchor, verifyRecoveryGovernanceRosterTerminalAnchor,
  type SignedRecoveryGovernanceRosterTerminalAnchor } from './deletion-governance-recovery-governance-roster-history-postgres.js';

const DOMAIN = 'KARBANCO:RECOVERY-GOVERNANCE-EXTERNAL-TRUST-ANCHOR:V1\\n';
const ZERO = '0'.repeat(64);
const HASH = /^[a-f0-9]{64}$/;
const KEY_ID = /^[a-zA-Z0-9._:-]{1,128}$/;
const MAX_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

/** Snapshot signed by a separately controlled external anchor publisher, not by either database. */
export interface SignedRecoveryGovernanceExternalTrustAnchor {
  version: 1;
  authorityId: string;
  generation: number;
  previousAnchorHash: string;
  publisherKeyId: string;
  rosterTerminalAnchor: SignedRecoveryGovernanceRosterTerminalAnchor;
  anchorTrustGeneration: number;
  anchorTrustHeadHash: string;
  issuedAt: string;
  expiresAt: string;
  signatureBase64: string;
}

export interface VerifyRecoveryGovernanceExternalTrustAnchorInput {
  anchor: SignedRecoveryGovernanceExternalTrustAnchor;
  authority: RecoveryAuthorityContract;
  pinnedPublisherKeyId: string;
  pinnedPublisherPublicKeyPem: string;
  pinnedOfflineRootKeyId: string;
  pinnedOfflineRootPublicKeyPem: string;
  expectedGeneration: number;
  expectedPreviousAnchorHash: string;
  now: string;
}

export interface RecoveryGovernanceExternalTrustAnchorDecision {
  status: 'VERIFIED' | 'REJECTED';
  generation: number;
  anchorHash: string;
  rosterTerminalAnchorHash: string;
  errors: string[];
  automaticMutationAllowed: false;
  replayAllowed: false;
  deletionAllowed: false;
  releaseAllowed: false;
}

function canonical(anchor: SignedRecoveryGovernanceExternalTrustAnchor): string {
  return JSON.stringify({
    version: 1,
    authorityId: anchor.authorityId,
    generation: anchor.generation,
    previousAnchorHash: anchor.previousAnchorHash,
    publisherKeyId: anchor.publisherKeyId,
    rosterTerminalAnchorHash: hashRecoveryGovernanceRosterTerminalAnchor(anchor.rosterTerminalAnchor),
    anchorTrustGeneration: anchor.anchorTrustGeneration,
    anchorTrustHeadHash: anchor.anchorTrustHeadHash,
    issuedAt: new Date(anchor.issuedAt).toISOString(),
    expiresAt: new Date(anchor.expiresAt).toISOString(),
  });
}

export function signableRecoveryGovernanceExternalTrustAnchor(anchor: SignedRecoveryGovernanceExternalTrustAnchor): string {
  return DOMAIN + canonical(anchor);
}

export function hashRecoveryGovernanceExternalTrustAnchor(anchor: SignedRecoveryGovernanceExternalTrustAnchor): string {
  return createHash('sha256').update(DOMAIN).update(canonical(anchor)).update(anchor.signatureBase64).digest('hex');
}

/**
 * Verifies one strictly contiguous external-anchor refresh. The expected generation/hash must
 * come from a separately protected source; neither PostgreSQL store is accepted as that source.
 */
export function verifyRecoveryGovernanceExternalTrustAnchor(
  input: VerifyRecoveryGovernanceExternalTrustAnchorInput,
): RecoveryGovernanceExternalTrustAnchorDecision {
  const errors: string[] = [];
  const anchor = input?.anchor;
  const now = Date.parse(input?.now ?? '');
  const issuedAt = Date.parse(anchor?.issuedAt ?? '');
  const expiresAt = Date.parse(anchor?.expiresAt ?? '');
  if (!input?.authority?.active || input.authority.contractVersion !== 1
    || anchor?.version !== 1 || anchor.authorityId !== input.authority.authorityId)
    errors.push('external_trust_anchor_authority_or_version_invalid');
  if (!Number.isSafeInteger(input?.expectedGeneration) || input.expectedGeneration < 0
    || !HASH.test(input?.expectedPreviousAnchorHash ?? '')
    || anchor?.generation !== input.expectedGeneration + 1
    || anchor.previousAnchorHash !== input.expectedPreviousAnchorHash
    || (input.expectedGeneration === 0 && input.expectedPreviousAnchorHash !== ZERO))
    errors.push('external_trust_anchor_generation_or_parent_invalid');
  if (!Number.isSafeInteger(anchor?.anchorTrustGeneration) || anchor.anchorTrustGeneration < 0
    || !HASH.test(anchor?.anchorTrustHeadHash ?? '')
    || (anchor?.anchorTrustGeneration === 0 && anchor.anchorTrustHeadHash !== ZERO)
    || (anchor?.anchorTrustGeneration > 0 && anchor.anchorTrustHeadHash === ZERO))
    errors.push('external_trust_anchor_registry_head_invalid');
  if (!KEY_ID.test(anchor?.publisherKeyId ?? '') || anchor.publisherKeyId !== input.pinnedPublisherKeyId
    || !input.pinnedPublisherPublicKeyPem)
    errors.push('external_trust_anchor_publisher_pin_mismatch');
  if (!Number.isFinite(now) || !Number.isFinite(issuedAt) || !Number.isFinite(expiresAt)
    || issuedAt > now + MAX_CLOCK_SKEW_MS || issuedAt <= now - MAX_TTL_MS
    || expiresAt <= now || expiresAt <= issuedAt || expiresAt - issuedAt > MAX_TTL_MS)
    errors.push('external_trust_anchor_time_window_invalid');

  let publisherKeyValid = false;
  try { publisherKeyValid = createPublicKey(input.pinnedPublisherPublicKeyPem).asymmetricKeyType === 'ed25519'; }
  catch { publisherKeyValid = false; }
  if (!publisherKeyValid) errors.push('external_trust_anchor_publisher_key_invalid');

  const rosterDecision = verifyRecoveryGovernanceRosterTerminalAnchor({
    anchor: anchor.rosterTerminalAnchor,
    authority: input.authority,
    pinnedRootKeyId: input.pinnedOfflineRootKeyId,
    pinnedRootPublicKeyPem: input.pinnedOfflineRootPublicKeyPem,
    now: input.now,
  });
  if (rosterDecision.status !== 'VERIFIED') errors.push(...rosterDecision.errors.map((item) => `nested_${item}`));

  let signatureValid = false;
  try {
    const signature = Buffer.from(anchor.signatureBase64, 'base64');
    signatureValid = signature.length === 64 && publisherKeyValid
      && verify(null, Buffer.from(signableRecoveryGovernanceExternalTrustAnchor(anchor)),
        createPublicKey(input.pinnedPublisherPublicKeyPem), signature);
  } catch { signatureValid = false; }
  if (!signatureValid) errors.push('external_trust_anchor_signature_invalid');

  let anchorHash = ZERO;
  try { anchorHash = hashRecoveryGovernanceExternalTrustAnchor(anchor); }
  catch { errors.push('external_trust_anchor_canonicalization_failed'); }
  return {
    status: errors.length === 0 ? 'VERIFIED' : 'REJECTED',
    generation: Number.isSafeInteger(anchor?.generation) ? anchor.generation : 0,
    anchorHash,
    rosterTerminalAnchorHash: rosterDecision.anchorHash,
    errors: [...new Set(errors)].sort(),
    automaticMutationAllowed: false,
    replayAllowed: false,
    deletionAllowed: false,
    releaseAllowed: false,
  };
}
[exit status 0]