import { createHash, createPublicKey, verify as verifySignature } from 'node:crypto';
import type { RecoveryCheckpoint } from './deletion-governance-recovery-checkpoint-verifier.js';

const AUTHORITY_DOMAIN = 'KARBANCO:RECOVERY-AUTHORITY-CONTRACT:V1\n';
const WITNESS_DOMAIN = 'KARBANCO:RECOVERY-WITNESS-OBSERVATION:V1\n';
const HASH = /^[a-f0-9]{64}$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface RecoveryAuthorityContract {
  authorityId: string;
  contractVersion: 1;
  active: boolean;
  minimumWitnesses: number;
  allowedWitnessIds: readonly string[];
  allowedSignerKeyIds: readonly string[];
  createdAt: string;
}

export interface RecoveryWitnessContract {
  witnessId: string;
  authorityId: string;
  keyId: string;
  publicKeyPem: string;
  active: boolean;
}

export interface SignedRecoveryWitnessObservation {
  observationId: string;
  witnessId: string;
  authorityId: string;
  generation: number;
  checkpointHash: string;
  observedAt: string;
  signatureBase64: string;
}

export interface RecoveryAuthorityDecision {
  status: 'ACCEPTED' | 'REJECTED';
  authorityId: string;
  checkpointHash: string | null;
  acceptedWitnessIds: string[];
  errors: string[];
  requiredWitnesses: number;
  automaticMutationAllowed: false;
  replayAllowed: false;
  deletionAllowed: false;
  releaseAllowed: false;
}

function stableJson(value: Record<string, unknown>): string {
  return JSON.stringify(value);
}

export function hashRecoveryAuthorityContract(contract: RecoveryAuthorityContract): string {
  const canonical = stableJson({
    active: contract.active,
    allowedSignerKeyIds: [...contract.allowedSignerKeyIds].sort(),
    allowedWitnessIds: [...contract.allowedWitnessIds].sort(),
    authorityId: contract.authorityId,
    contractVersion: contract.contractVersion,
    createdAt: new Date(contract.createdAt).toISOString(),
    minimumWitnesses: contract.minimumWitnesses,
  });
  return createHash('sha256').update(AUTHORITY_DOMAIN).update(canonical).digest('hex');
}

export function signableRecoveryWitnessObservation(observation: Omit<SignedRecoveryWitnessObservation, 'signatureBase64'>): string {
  return WITNESS_DOMAIN + stableJson({
    authorityId: observation.authorityId,
    checkpointHash: observation.checkpointHash.toLowerCase(),
    generation: observation.generation,
    observedAt: new Date(observation.observedAt).toISOString(),
    observationId: observation.observationId,
    witnessId: observation.witnessId,
  });
}

export function verifyRecoveryAuthorityWitnessQuorum(
  checkpoint: RecoveryCheckpoint,
  authority: RecoveryAuthorityContract,
  witnesses: Readonly<Record<string, RecoveryWitnessContract>>,
  observations: readonly SignedRecoveryWitnessObservation[],
): RecoveryAuthorityDecision {
  const errors: string[] = [];
  const acceptedWitnessIds: string[] = [];
  let checkpointHash: string | null = null;

  if (!authority || authority.contractVersion !== 1 || !authority.active)
    errors.push('authority_inactive_or_contract_invalid');
  if (!authority?.authorityId?.trim() || authority.authorityId !== checkpoint.authorityId)
    errors.push('authority_checkpoint_mismatch');
  if (!Number.isSafeInteger(authority?.minimumWitnesses) || authority.minimumWitnesses < 1 || authority.minimumWitnesses > 16)
    errors.push('authority_quorum_invalid');
  if (!Array.isArray(authority?.allowedWitnessIds) || new Set(authority.allowedWitnessIds).size !== authority.allowedWitnessIds.length)
    errors.push('authority_witness_allowlist_invalid');
  if (!Array.isArray(authority?.allowedSignerKeyIds) || !authority.allowedSignerKeyIds.includes(checkpoint.keyId))
    errors.push('checkpoint_signer_not_authorized');
  if (!Number.isFinite(Date.parse(authority?.createdAt ?? ''))) errors.push('authority_created_at_invalid');

  if (!UUID.test(checkpoint.checkpointId) || !HASH.test(checkpoint.ledgerHash) || !HASH.test(checkpoint.parentHash)
    || !Number.isSafeInteger(checkpoint.generation) || checkpoint.generation < 1
    || !Number.isFinite(Date.parse(checkpoint.createdAt))) errors.push('checkpoint_structure_invalid');
  if (errors.length === 0) {
    const canonicalCheckpoint = JSON.stringify({
      authorityId: checkpoint.authorityId,
      checkpointId: checkpoint.checkpointId,
      createdAt: new Date(checkpoint.createdAt).toISOString(),
      generation: checkpoint.generation,
      keyId: checkpoint.keyId,
      ledgerHash: checkpoint.ledgerHash.toLowerCase(),
      parentHash: checkpoint.parentHash.toLowerCase(),
      version: 1,
    });
    checkpointHash = createHash('sha256').update('KARBANCO:RECOVERY-CHECKPOINT:V1\n').update(canonicalCheckpoint).digest('hex');
  }

  const seen = new Set<string>();
  for (const observation of observations) {
    if (seen.has(observation.witnessId)) {
      errors.push('duplicate_witness_observation');
      continue;
    }
    seen.add(observation.witnessId);
    const witness = witnesses[observation.witnessId];
    if (!witness?.active || witness.witnessId !== observation.witnessId) {
      errors.push('witness_untrusted_or_inactive');
      continue;
    }
    if (!authority.allowedWitnessIds.includes(witness.witnessId)) {
      errors.push('witness_not_authorized_by_authority');
      continue;
    }
    if (witness.authorityId !== authority.authorityId || observation.authorityId !== authority.authorityId) {
      errors.push('witness_authority_mismatch');
      continue;
    }
    if (!UUID.test(observation.observationId) || !Number.isSafeInteger(observation.generation)
      || !Number.isFinite(Date.parse(observation.observedAt)) || !HASH.test(observation.checkpointHash)) {
      errors.push('witness_observation_invalid');
      continue;
    }
    if (observation.generation !== checkpoint.generation || !checkpointHash
      || observation.checkpointHash.toLowerCase() !== checkpointHash) {
      errors.push('witness_checkpoint_mismatch');
      continue;
    }
    if (!witness.keyId.trim() || !witness.publicKeyPem.trim() || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(observation.signatureBase64)) {
      errors.push('witness_signature_encoding_invalid');
      continue;
    }
    try {
      const signature = Buffer.from(observation.signatureBase64, 'base64');
      const valid = signature.length === 64 && verifySignature(
        null,
        Buffer.from(signableRecoveryWitnessObservation({
          observationId: observation.observationId,
          witnessId: observation.witnessId,
          authorityId: observation.authorityId,
          generation: observation.generation,
          checkpointHash: observation.checkpointHash,
          observedAt: observation.observedAt,
        })),
        createPublicKey(witness.publicKeyPem),
        signature,
      );
      if (!valid) {
        errors.push('witness_signature_invalid');
        continue;
      }
    } catch {
      errors.push('witness_public_key_invalid');
      continue;
    }
    acceptedWitnessIds.push(witness.witnessId);
  }

  if (acceptedWitnessIds.length < (authority?.minimumWitnesses ?? 1))
    errors.push('independent_witness_quorum_not_met');
  const uniqueErrors = [...new Set(errors)];
  return {
    status: uniqueErrors.length === 0 ? 'ACCEPTED' : 'REJECTED',
    authorityId: authority?.authorityId ?? '',
    checkpointHash: uniqueErrors.length === 0 ? checkpointHash : null,
    acceptedWitnessIds: uniqueErrors.length === 0 ? acceptedWitnessIds.sort() : [],
    errors: uniqueErrors,
    requiredWitnesses: authority?.minimumWitnesses ?? 1,
    automaticMutationAllowed: false,
    replayAllowed: false,
    deletionAllowed: false,
    releaseAllowed: false,
  };
}