import { createHash, createPrivateKey, createPublicKey, sign as signSignature, verify as verifySignature } from 'node:crypto';
import type { RecoveryAuthorityContract } from './deletion-governance-recovery-authority-contract.js';
import {
  evaluateRecoveryWitnessRegistry,
  recoveryWitnessPublicKeyFingerprint,
  type RecoveryWitnessRegistryPolicy,
} from './deletion-governance-recovery-witness-registry.js';
import type { TrustedRecoverySigner } from './deletion-governance-recovery-checkpoint-verifier.js';

const SNAPSHOT_DOMAIN = 'KARBANCO:RECOVERY-WITNESS-REGISTRY-SNAPSHOT:V1\n';
const ATTESTATION_DOMAIN = 'KARBANCO:RECOVERY-WITNESS-REGISTRY-ATTESTATION:V1\n';
const HASH = /^[a-f0-9]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const GENESIS_HASH = '0'.repeat(64);

export interface CanonicalRecoveryWitnessRegistryEntry {
  witnessId: string;
  authorityId: string;
  keyId: string;
  publicKeyFingerprint: string;
  witnessActive: boolean;
  trustStatus: 'ACTIVE' | 'SUSPENDED' | 'REVOKED';
  registeredAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
}

export interface CanonicalRecoveryWitnessRegistrySnapshot {
  version: 1;
  authorityId: string;
  authorizedSignerKeyIds: string[];
  registryGeneration: number;
  parentSnapshotHash: string;
  evaluatedAt: string;
  entryCount: number;
  entries: CanonicalRecoveryWitnessRegistryEntry[];
  snapshotHash: string;
  automaticMutationAllowed: false;
  replayAllowed: false;
  deletionAllowed: false;
  releaseAllowed: false;
}

export interface RecoveryWitnessRegistrySnapshotInput {
  registryGeneration: number;
  parentSnapshotHash: string;
}

export interface RecoveryWitnessRegistrySnapshotAttestation {
  snapshot: CanonicalRecoveryWitnessRegistrySnapshot;
  signerKeyId: string;
  signedAt: string;
  signatureBase64: string;
}

export interface IndependentWitnessRegistrySnapshotObservation {
  observationId: string;
  sourceId: string;
  authorityId: string;
  registryGeneration: number;
  snapshotHash: string;
  observedAt: string;
}

export interface RecoveryWitnessRegistrySnapshotVerification {
  status: 'VERIFIED' | 'REJECTED';
  snapshotHash: string | null;
  errors: string[];
  automaticMutationAllowed: false;
  replayAllowed: false;
  deletionAllowed: false;
  releaseAllowed: false;
}

function validTime(value: string): boolean {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function canonicalSnapshotPayload(snapshot: Omit<CanonicalRecoveryWitnessRegistrySnapshot,
  'snapshotHash' | 'automaticMutationAllowed' | 'replayAllowed' | 'deletionAllowed' | 'releaseAllowed'>): string {
  return JSON.stringify({
    authorityId: snapshot.authorityId,
    authorizedSignerKeyIds: [...snapshot.authorizedSignerKeyIds].sort(),
    entries: snapshot.entries.map((entry) => ({
      authorityId: entry.authorityId,
      expiresAt: entry.expiresAt,
      keyId: entry.keyId,
      publicKeyFingerprint: entry.publicKeyFingerprint,
      registeredAt: entry.registeredAt,
      revokedAt: entry.revokedAt,
      trustStatus: entry.trustStatus,
      witnessActive: entry.witnessActive,
      witnessId: entry.witnessId,
    })),
    evaluatedAt: snapshot.evaluatedAt,
    entryCount: snapshot.entryCount,
    parentSnapshotHash: snapshot.parentSnapshotHash,
    registryGeneration: snapshot.registryGeneration,
    version: 1,
  });
}

export function hashRecoveryWitnessRegistrySnapshot(snapshot: Omit<CanonicalRecoveryWitnessRegistrySnapshot,
  'snapshotHash' | 'automaticMutationAllowed' | 'replayAllowed' | 'deletionAllowed' | 'releaseAllowed'>): string {
  return createHash('sha256').update(SNAPSHOT_DOMAIN).update(canonicalSnapshotPayload(snapshot)).digest('hex');
}

export function buildCanonicalRecoveryWitnessRegistrySnapshot(
  authority: RecoveryAuthorityContract,
  policy: RecoveryWitnessRegistryPolicy,
  input: RecoveryWitnessRegistrySnapshotInput,
): CanonicalRecoveryWitnessRegistrySnapshot {
  const registryDecision = evaluateRecoveryWitnessRegistry(authority, policy);
  if (registryDecision.status === 'REJECTED') throw new Error(`recovery_witness_registry_rejected:${registryDecision.errors.join(',')}`);
  if (!Number.isSafeInteger(input.registryGeneration) || input.registryGeneration < 1) throw new Error('registry_generation_invalid');
  if (!HASH.test(input.parentSnapshotHash) || (input.registryGeneration === 1 && input.parentSnapshotHash !== GENESIS_HASH)
    || (input.registryGeneration > 1 && input.parentSnapshotHash === GENESIS_HASH)) throw new Error('registry_parent_snapshot_hash_invalid');
  const entries = policy.entries.map((entry) => ({
    witnessId: entry.witness.witnessId,
    authorityId: entry.witness.authorityId,
    keyId: entry.witness.keyId,
    publicKeyFingerprint: recoveryWitnessPublicKeyFingerprint(entry.witness.publicKeyPem),
    witnessActive: entry.witness.active,
    trustStatus: entry.status,
    registeredAt: new Date(entry.registeredAt).toISOString(),
    expiresAt: entry.expiresAt === null ? null : new Date(entry.expiresAt).toISOString(),
    revokedAt: entry.revokedAt === null ? null : new Date(entry.revokedAt).toISOString(),
  })).sort((a, b) => a.witnessId.localeCompare(b.witnessId));
  const payload = {
    version: 1 as const,
    authorityId: authority.authorityId,
    authorizedSignerKeyIds: [...authority.allowedSignerKeyIds].sort(),
    registryGeneration: input.registryGeneration,
    parentSnapshotHash: input.parentSnapshotHash.toLowerCase(),
    evaluatedAt: new Date(policy.evaluatedAt).toISOString(),
    entryCount: entries.length,
    entries,
  };
  return {
    ...payload,
    snapshotHash: hashRecoveryWitnessRegistrySnapshot(payload),
    automaticMutationAllowed: false,
    replayAllowed: false,
    deletionAllowed: false,
    releaseAllowed: false,
  };
}

export function signableRecoveryWitnessRegistrySnapshotAttestation(
  snapshot: CanonicalRecoveryWitnessRegistrySnapshot,
  signerKeyId: string,
  signedAt: string,
): string {
  return ATTESTATION_DOMAIN + JSON.stringify({
    authorityId: snapshot.authorityId,
    registryGeneration: snapshot.registryGeneration,
    signedAt: new Date(signedAt).toISOString(),
    signerKeyId,
    snapshotHash: snapshot.snapshotHash,
    version: 1,
  });
}

export function createRecoveryWitnessRegistrySnapshotAttestation(
  snapshot: CanonicalRecoveryWitnessRegistrySnapshot,
  input: { signerKeyId: string; signedAt: string; privateKeyPem: string },
): RecoveryWitnessRegistrySnapshotAttestation {
  if (!snapshot || snapshot.version !== 1 || snapshot.entryCount !== snapshot.entries.length
    || !HASH.test(snapshot.snapshotHash) || hashRecoveryWitnessRegistrySnapshot(snapshot) !== snapshot.snapshotHash
    || snapshot.automaticMutationAllowed !== false || snapshot.replayAllowed !== false
    || snapshot.deletionAllowed !== false || snapshot.releaseAllowed !== false) throw new Error('registry_snapshot_invalid');
  if (!input.signerKeyId.trim() || input.signerKeyId.length > 128) throw new Error('registry_signer_key_id_invalid');
  if (!snapshot.authorizedSignerKeyIds.includes(input.signerKeyId)) throw new Error('registry_signer_not_authorized');
  if (!validTime(input.signedAt) || Date.parse(input.signedAt) < Date.parse(snapshot.evaluatedAt)) throw new Error('registry_attestation_timestamp_invalid');
  const signature = signSignature(null,
    Buffer.from(signableRecoveryWitnessRegistrySnapshotAttestation(snapshot, input.signerKeyId, input.signedAt)),
    createPrivateKey(input.privateKeyPem));
  if (signature.length !== 64) throw new Error('registry_attestation_signature_length_invalid');
  return { snapshot, signerKeyId: input.signerKeyId, signedAt: new Date(input.signedAt).toISOString(), signatureBase64: signature.toString('base64') };
}

export function verifyRecoveryWitnessRegistrySnapshotAttestation(
  attestation: RecoveryWitnessRegistrySnapshotAttestation,
  trustedSigners: Readonly<Record<string, TrustedRecoverySigner>>,
  observation: IndependentWitnessRegistrySnapshotObservation | null,
): RecoveryWitnessRegistrySnapshotVerification {
  const errors: string[] = [];
  const snapshot = attestation?.snapshot;
  if (!snapshot || snapshot.version !== 1 || !Array.isArray(snapshot.entries)
    || !Array.isArray(snapshot.authorizedSignerKeyIds) || snapshot.authorizedSignerKeyIds.length === 0
    || new Set(snapshot.authorizedSignerKeyIds).size !== snapshot.authorizedSignerKeyIds.length
    || !Number.isSafeInteger(snapshot.registryGeneration) || snapshot.registryGeneration < 1
    || snapshot.entryCount !== snapshot.entries.length || snapshot.entries.length > 256) errors.push('registry_snapshot_structure_invalid');
  if (snapshot && (!HASH.test(snapshot.snapshotHash) || !HASH.test(snapshot.parentSnapshotHash)
    || (snapshot.registryGeneration === 1 && snapshot.parentSnapshotHash !== GENESIS_HASH)
    || (snapshot.registryGeneration > 1 && snapshot.parentSnapshotHash === GENESIS_HASH))) errors.push('registry_snapshot_hash_fields_invalid');
  if (snapshot && validTime(snapshot.evaluatedAt) && Array.isArray(snapshot.entries)
    && snapshot.entryCount === snapshot.entries.length && Array.isArray(snapshot.authorizedSignerKeyIds)) {
    try {
      const ids = snapshot.entries.map((entry) => entry.witnessId);
      if (ids.some((id, index) => !id?.trim() || (index > 0 && ids[index - 1].localeCompare(id) >= 0)))
        errors.push('registry_snapshot_entries_not_canonical');
      if (snapshot.entries.some((entry) => !HASH.test(entry.publicKeyFingerprint)
        || !entry.keyId?.trim() || !entry.authorityId || entry.authorityId !== snapshot.authorityId
        || !validTime(entry.registeredAt) || (entry.expiresAt !== null && !validTime(entry.expiresAt))
        || (entry.revokedAt !== null && !validTime(entry.revokedAt))
        || !['ACTIVE', 'SUSPENDED', 'REVOKED'].includes(entry.trustStatus)))
        errors.push('registry_snapshot_entry_invalid');
      if (hashRecoveryWitnessRegistrySnapshot(snapshot) !== snapshot.snapshotHash) errors.push('registry_snapshot_hash_mismatch');
    } catch { errors.push('registry_snapshot_canonicalization_failed'); }
  } else errors.push('registry_snapshot_timestamp_invalid');
  if (snapshot && (snapshot.automaticMutationAllowed !== false || snapshot.replayAllowed !== false
    || snapshot.deletionAllowed !== false || snapshot.releaseAllowed !== false)) errors.push('registry_snapshot_unsafe_capabilities');
  if (!attestation?.signerKeyId?.trim() || attestation.signerKeyId.length > 128) errors.push('registry_signer_key_id_invalid');
  if (snapshot && Array.isArray(snapshot.authorizedSignerKeyIds)
    && !snapshot.authorizedSignerKeyIds.includes(attestation?.signerKeyId ?? '')) errors.push('registry_signer_not_authorized');
  if (!validTime(attestation?.signedAt ?? '') || (snapshot && Date.parse(attestation.signedAt) < Date.parse(snapshot.evaluatedAt))) errors.push('registry_attestation_timestamp_invalid');
  const signer = trustedSigners?.[attestation?.signerKeyId ?? ''];
  if (!signer?.active) errors.push('registry_signer_untrusted_or_inactive');
  else if (snapshot && signer.authorityId !== snapshot.authorityId) errors.push('registry_signer_authority_mismatch');
  if (!observation) errors.push('independent_registry_observation_missing');
  else if (!UUID.test(observation.observationId) || !observation.sourceId.trim() || observation.sourceId.length > 128
    || !validTime(observation.observedAt) || !HASH.test(observation.snapshotHash)) errors.push('independent_registry_observation_invalid');
  else if (snapshot && (observation.authorityId !== snapshot.authorityId
    || observation.registryGeneration !== snapshot.registryGeneration
    || observation.snapshotHash.toLowerCase() !== snapshot.snapshotHash)) errors.push('independent_registry_observation_mismatch');
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(attestation?.signatureBase64 ?? '')) errors.push('registry_signature_encoding_invalid');
  if (errors.length === 0 && snapshot && signer) {
    try {
      const signature = Buffer.from(attestation.signatureBase64, 'base64');
      if (signature.length !== 64 || !verifySignature(null,
        Buffer.from(signableRecoveryWitnessRegistrySnapshotAttestation(snapshot, attestation.signerKeyId, attestation.signedAt)),
        createPublicKey(signer.publicKeyPem), signature)) errors.push('registry_attestation_signature_invalid');
    } catch { errors.push('registry_attestation_signature_invalid'); }
  }
  const uniqueErrors = [...new Set(errors)];
  return {
    status: uniqueErrors.length === 0 ? 'VERIFIED' : 'REJECTED',
    snapshotHash: uniqueErrors.length === 0 && snapshot ? snapshot.snapshotHash : null,
    errors: uniqueErrors,
    automaticMutationAllowed: false,
    replayAllowed: false,
    deletionAllowed: false,
    releaseAllowed: false,
  };
}