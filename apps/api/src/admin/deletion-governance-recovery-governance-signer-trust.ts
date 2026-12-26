import { createHash, createPublicKey, verify } from 'node:crypto';
import type { RecoveryAuthorityContract } from './deletion-governance-recovery-authority-contract.js';
import { recoveryWitnessPublicKeyFingerprint } from './deletion-governance-recovery-witness-registry.js';

const DOMAIN = 'KARBANCO:RECOVERY-GOVERNANCE-SIGNER-BUNDLE:V1\\n';
const HASH = /^[a-f0-9]{64}$/;
const KEY_ID = /^[a-zA-Z0-9._:-]{1,128}$/;
const MAX_SIGNERS = 16;
const MAX_BUNDLE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

export interface RecoveryGovernanceSignerBundleEntry {
  keyId: string;
  publicKeyPem: string;
  status: 'ACTIVE' | 'RETIRED' | 'REVOKED';
  validFrom: string;
  validUntil: string | null;
}
export interface SignedRecoveryGovernanceSignerBundle {
  version: 1;
  authorityId: string;
  epoch: number;
  previousBundleHash: string;
  issuedAt: string;
  expiresAt: string;
  rootKeyId: string;
  signers: readonly RecoveryGovernanceSignerBundleEntry[];
  signatureBase64: string;
}
export interface RecoveryGovernanceSignerBundleVerificationInput {
  bundle: SignedRecoveryGovernanceSignerBundle;
  authority: RecoveryAuthorityContract;
  pinnedRootKeyId: string;
  pinnedRootPublicKeyPem: string;
  expectedEpoch: number;
  expectedPreviousBundleHash: string;
  now: string;
  historicalVerification?: boolean;
}
export interface VerifiedRecoveryGovernanceSignerBundle {
  status: 'VERIFIED' | 'REJECTED';
  authorityId: string;
  epoch: number;
  bundleHash: string;
  activeSigners: Array<{ keyId: string; publicKeyPem: string; active: true }>;
  historicalSigners: Array<{ keyId: string; publicKeyPem: string; active: false; validFrom: string; validUntil: string }>;
  errors: string[];
  automaticMutationAllowed: false;
  replayAllowed: false;
  deletionAllowed: false;
  releaseAllowed: false;
}

function canonical(bundle: SignedRecoveryGovernanceSignerBundle): string {
  return JSON.stringify({ version: 1, authorityId: bundle.authorityId, epoch: bundle.epoch,
    previousBundleHash: bundle.previousBundleHash, issuedAt: new Date(bundle.issuedAt).toISOString(),
    expiresAt: new Date(bundle.expiresAt).toISOString(), rootKeyId: bundle.rootKeyId,
    signers: [...bundle.signers].map((item) => ({ keyId: item.keyId, publicKeyPem: item.publicKeyPem,
      status: item.status, validFrom: new Date(item.validFrom).toISOString(),
      validUntil: item.validUntil === null ? null : new Date(item.validUntil).toISOString() }))
      .sort((a, b) => a.keyId.localeCompare(b.keyId)) });
}
export function signableRecoveryGovernanceSignerBundle(bundle: SignedRecoveryGovernanceSignerBundle): string {
  return DOMAIN + canonical(bundle);
}
export function hashRecoveryGovernanceSignerBundle(bundle: SignedRecoveryGovernanceSignerBundle): string {
  return createHash('sha256').update(DOMAIN).update(canonical(bundle)).update(bundle.signatureBase64).digest('hex');
}

/** Verifies an offline-root-signed, authority-scoped signer roster against a pinned root and external epoch anchor. */
export function verifyRecoveryGovernanceSignerBundle(
  input: RecoveryGovernanceSignerBundleVerificationInput,
): VerifiedRecoveryGovernanceSignerBundle {
  const errors: string[] = [];
  const bundle = input?.bundle;
  const now = Date.parse(input?.now ?? '');
  if (!input?.authority?.active || input.authority.contractVersion !== 1
    || bundle?.version !== 1 || bundle.authorityId !== input.authority.authorityId)
    errors.push('governance_bundle_authority_or_version_invalid');
  if (!Number.isSafeInteger(bundle?.epoch) || bundle.epoch < 1 || bundle.epoch !== input.expectedEpoch
    || bundle.previousBundleHash !== input.expectedPreviousBundleHash || !HASH.test(bundle.previousBundleHash ?? '')
    || !Number.isSafeInteger(input.expectedEpoch) || input.expectedEpoch < 1)
    errors.push('governance_bundle_epoch_or_parent_anchor_invalid');
  if (!bundle?.rootKeyId || bundle.rootKeyId !== input.pinnedRootKeyId || !input.pinnedRootPublicKeyPem)
    errors.push('governance_bundle_root_pin_mismatch');
  const issuedAt = Date.parse(bundle?.issuedAt ?? '');
  const expiresAt = Date.parse(bundle?.expiresAt ?? '');
  if (!Number.isFinite(now) || !Number.isFinite(issuedAt) || !Number.isFinite(expiresAt)
    || issuedAt > now + MAX_CLOCK_SKEW_MS || (!input.historicalVerification && expiresAt <= now) || expiresAt <= issuedAt
    || expiresAt - issuedAt > MAX_BUNDLE_TTL_MS)
    errors.push('governance_bundle_time_window_invalid');
  if (!Array.isArray(bundle?.signers) || bundle.signers.length < 2 || bundle.signers.length > MAX_SIGNERS)
    errors.push('governance_bundle_signer_count_invalid');
  const ids = new Set<string>(); const fingerprints = new Set<string>();
  for (const signer of bundle?.signers ?? []) {
    if (!signer || !KEY_ID.test(signer.keyId) || ids.has(signer.keyId)
      || !input.authority.allowedSignerKeyIds.includes(signer.keyId)
      || !['ACTIVE', 'RETIRED', 'REVOKED'].includes(signer.status)) {
      errors.push('governance_bundle_signer_identity_invalid'); continue;
    }
    ids.add(signer.keyId);
    const from = Date.parse(signer.validFrom);
    const until = signer.validUntil === null ? Number.POSITIVE_INFINITY : Date.parse(signer.validUntil);
    if (!Number.isFinite(from) || !(Number.isFinite(until) || until === Number.POSITIVE_INFINITY)
      || until <= from || from > issuedAt || (signer.status === 'ACTIVE' && !(from <= (input.historicalVerification ? issuedAt : now)
        && (input.historicalVerification ? issuedAt : now) < until))
      || (signer.status !== 'ACTIVE' && until > (input.historicalVerification ? issuedAt : now) + MAX_CLOCK_SKEW_MS)) {
      errors.push('governance_bundle_signer_validity_invalid'); continue;
    }
    try {
      if (createPublicKey(signer.publicKeyPem).asymmetricKeyType !== 'ed25519') {
        errors.push('governance_bundle_signer_key_type_invalid'); continue;
      }
      const fingerprint = recoveryWitnessPublicKeyFingerprint(signer.publicKeyPem);
      if (fingerprints.has(fingerprint)) errors.push('governance_bundle_signer_key_reused');
      fingerprints.add(fingerprint);
    } catch { errors.push('governance_bundle_signer_key_invalid'); }
  }
  if ([...ids].filter((id) => bundle?.signers.find((signer) => signer.keyId === id)?.status === 'ACTIVE').length < 2)
    errors.push('governance_bundle_active_quorum_unavailable');
  let signatureValid = false;
  try {
    const signature = Buffer.from(bundle.signatureBase64, 'base64');
    signatureValid = signature.length === 64 && verify(null, Buffer.from(signableRecoveryGovernanceSignerBundle(bundle)),
      createPublicKey(input.pinnedRootPublicKeyPem), signature);
  } catch { signatureValid = false; }
  if (!signatureValid) errors.push('governance_bundle_root_signature_invalid');
  let bundleHash = '0'.repeat(64);
  try { if (bundle) bundleHash = hashRecoveryGovernanceSignerBundle(bundle); } catch { errors.push('governance_bundle_canonicalization_failed'); }
  const finalErrors = [...new Set(errors)].sort();
  if (finalErrors.length) return { status: 'REJECTED', authorityId: input?.authority?.authorityId ?? '',
    epoch: Number.isSafeInteger(bundle?.epoch) ? bundle.epoch : 0, bundleHash, activeSigners: [], historicalSigners: [],
    errors: finalErrors, automaticMutationAllowed: false, replayAllowed: false, deletionAllowed: false, releaseAllowed: false };
  return { status: 'VERIFIED', authorityId: bundle.authorityId, epoch: bundle.epoch, bundleHash,
    activeSigners: bundle.signers.filter((signer) => signer.status === 'ACTIVE')
      .map((signer) => ({ keyId: signer.keyId, publicKeyPem: signer.publicKeyPem, active: true as const })),
    historicalSigners: bundle.signers.filter((signer) => signer.status !== 'ACTIVE')
      .map((signer) => ({ keyId: signer.keyId, publicKeyPem: signer.publicKeyPem, active: false as const,
        validFrom: signer.validFrom, validUntil: signer.validUntil ?? bundle.expiresAt })),
    errors: [], automaticMutationAllowed: false, replayAllowed: false, deletionAllowed: false, releaseAllowed: false };
}
