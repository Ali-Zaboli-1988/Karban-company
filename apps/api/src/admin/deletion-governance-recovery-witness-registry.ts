import { createHash, createPublicKey } from 'node:crypto';
import type { RecoveryAuthorityContract, RecoveryWitnessContract } from './deletion-governance-recovery-authority-contract.js';

const FINGERPRINT_DOMAIN = 'KARBANCO:RECOVERY-WITNESS-KEY-FINGERPRINT:V1\\n';
const MAX_REGISTRY_ENTRIES = 256;

export type RecoveryWitnessTrustStatus = 'ACTIVE' | 'SUSPENDED' | 'REVOKED';

export interface RecoveryWitnessRegistryEntry {
  witness: RecoveryWitnessContract;
  status: RecoveryWitnessTrustStatus;
  registeredAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
}

export interface RecoveryWitnessRegistryPolicy {
  authorityId: string;
  evaluatedAt: string;
  entries: readonly RecoveryWitnessRegistryEntry[];
}

export interface RecoveryWitnessRegistryDecision {
  status: 'TRUSTED_QUORUM_AVAILABLE' | 'TRUSTED_QUORUM_UNAVAILABLE' | 'REJECTED';
  authorityId: string;
  eligibleWitnessIds: string[];
  revokedWitnessIds: string[];
  keyFingerprints: Record<string, string>;
  errors: string[];
  requiredWitnesses: number;
  automaticMutationAllowed: false;
  replayAllowed: false;
  deletionAllowed: false;
  releaseAllowed: false;
}

function validTimestamp(value: string): boolean {
  return typeof value === 'string' && value.length > 0 && Number.isFinite(Date.parse(value));
}

export function recoveryWitnessPublicKeyFingerprint(publicKeyPem: string): string {
  const key = createPublicKey(publicKeyPem);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('recovery_witness_key_must_be_ed25519');
  const der = key.export({ type: 'spki', format: 'der' });
  return createHash('sha256').update(FINGERPRINT_DOMAIN).update(der).digest('hex');
}

export function evaluateRecoveryWitnessRegistry(
  authority: RecoveryAuthorityContract,
  policy: RecoveryWitnessRegistryPolicy,
): RecoveryWitnessRegistryDecision {
  const errors: string[] = [];
  const eligibleWitnessIds: string[] = [];
  const revokedWitnessIds: string[] = [];
  const keyFingerprints: Record<string, string> = {};
  const witnessIds = new Set<string>();
  const keyIds = new Set<string>();
  const fingerprints = new Map<string, string>();

  if (!authority || authority.contractVersion !== 1 || !authority.active) errors.push('authority_inactive_or_invalid');
  if (!policy || policy.authorityId !== authority?.authorityId) errors.push('registry_authority_mismatch');
  if (!validTimestamp(policy?.evaluatedAt ?? '')) errors.push('registry_evaluation_timestamp_invalid');
  if (!Array.isArray(policy?.entries) || policy.entries.length > MAX_REGISTRY_ENTRIES) errors.push('registry_size_invalid');
  if (!Number.isSafeInteger(authority?.minimumWitnesses) || authority.minimumWitnesses < 1 || authority.minimumWitnesses > 16)
    errors.push('authority_quorum_invalid');

  const evaluatedAt = Date.parse(policy?.evaluatedAt ?? '');
  for (const entry of policy?.entries ?? []) {
    const witness = entry?.witness;
    if (!witness?.witnessId?.trim() || !witness?.authorityId || !witness?.keyId?.trim()) {
      errors.push('registry_entry_identity_invalid');
      continue;
    }
    if (witnessIds.has(witness.witnessId)) errors.push('duplicate_witness_id');
    witnessIds.add(witness.witnessId);
    if (keyIds.has(witness.keyId)) errors.push('duplicate_witness_key_id');
    keyIds.add(witness.keyId);
    if (witness.authorityId !== authority.authorityId || witness.authorityId !== policy.authorityId)
      errors.push('witness_authority_mismatch');
    if (!authority.allowedWitnessIds.includes(witness.witnessId)) errors.push('witness_not_allowlisted');
    if (!validTimestamp(entry.registeredAt) || Date.parse(entry.registeredAt) > evaluatedAt)
      errors.push('witness_registration_timestamp_invalid');
    if (entry.expiresAt !== null && (!validTimestamp(entry.expiresAt) || Date.parse(entry.expiresAt) <= evaluatedAt))
      errors.push('witness_expired_or_expiry_invalid');
    if (entry.status === 'REVOKED') {
      revokedWitnessIds.push(witness.witnessId);
      if (!validTimestamp(entry.revokedAt ?? '') || Date.parse(entry.revokedAt ?? '') > evaluatedAt)
        errors.push('witness_revocation_timestamp_invalid');
      continue;
    }
    if (entry.revokedAt !== null) errors.push('revocation_timestamp_without_revoked_status');
    if (entry.status === 'SUSPENDED') continue;
    if (entry.status !== 'ACTIVE' || !witness.active) {
      errors.push('witness_status_invalid_or_inactive');
      continue;
    }
    if (entry.expiresAt !== null && validTimestamp(entry.expiresAt) && Date.parse(entry.expiresAt) <= evaluatedAt) continue;
    try {
      const fingerprint = recoveryWitnessPublicKeyFingerprint(witness.publicKeyPem);
      keyFingerprints[witness.witnessId] = fingerprint;
      const existing = fingerprints.get(fingerprint);
      if (existing) {
        errors.push('duplicate_witness_public_key');
        continue;
      }
      fingerprints.set(fingerprint, witness.witnessId);
      eligibleWitnessIds.push(witness.witnessId);
    } catch {
      errors.push('witness_public_key_invalid');
    }
  }

  const uniqueErrors = [...new Set(errors)];
  const rejected = uniqueErrors.length > 0;
  const quorumAvailable = eligibleWitnessIds.length >= (authority?.minimumWitnesses ?? 1);
  return {
    status: rejected ? 'REJECTED' : quorumAvailable ? 'TRUSTED_QUORUM_AVAILABLE' : 'TRUSTED_QUORUM_UNAVAILABLE',
    authorityId: authority?.authorityId ?? '',
    eligibleWitnessIds: rejected ? [] : eligibleWitnessIds.sort(),
    revokedWitnessIds: revokedWitnessIds.sort(),
    keyFingerprints: rejected ? {} : keyFingerprints,
    errors: uniqueErrors.length > 0 ? uniqueErrors : quorumAvailable ? [] : ['trusted_witness_quorum_unavailable'],
    requiredWitnesses: authority?.minimumWitnesses ?? 1,
    automaticMutationAllowed: false,
    replayAllowed: false,
    deletionAllowed: false,
    releaseAllowed: false,
  };
}