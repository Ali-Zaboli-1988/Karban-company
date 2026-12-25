import {
  createHash,
  createPublicKey,
  verify as verifySignature,
} from 'node:crypto';

export interface RecoveryCheckpoint {
  checkpointId: string;
  authorityId: string;
  generation: number;
  parentHash: string;
  ledgerHash: string;
  createdAt: string;
  keyId: string;
  signatureBase64: string;
}

export interface TrustedRecoverySigner {
  authorityId: string;
  publicKeyPem: string;
  active: boolean;
}

/** Supplied from an independently retained witness/observation channel. */
export interface IndependentRecoveryObservation {
  observationId: string;
  sourceId: string;
  authorityId: string;
  generation: number;
  checkpointHash: string;
  observedAt: string;
}

export interface RecoveryCheckpointDecision {
  status: 'VERIFIED' | 'REJECTED';
  checkpointHash: string | null;
  errors: string[];
  automaticMutationAllowed: false;
  replayAllowed: false;
  deletionAllowed: false;
  releaseAllowed: false;
}

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH = /^[a-f0-9]{64}$/i;
const DOMAIN = 'KARBANCO:RECOVERY-CHECKPOINT:V1\n';

function canonical(checkpoint: RecoveryCheckpoint): string {
  return JSON.stringify({
    authorityId: checkpoint.authorityId,
    checkpointId: checkpoint.checkpointId,
    createdAt: new Date(checkpoint.createdAt).toISOString(),
    generation: checkpoint.generation,
    keyId: checkpoint.keyId,
    ledgerHash: checkpoint.ledgerHash.toLowerCase(),
    parentHash: checkpoint.parentHash.toLowerCase(),
    version: 1,
  });
}

export function hashRecoveryCheckpoint(checkpoint: RecoveryCheckpoint): string {
  return createHash('sha256')
    .update(DOMAIN)
    .update(canonical(checkpoint))
    .digest('hex');
}

export function verifyRecoveryCheckpoint(
  checkpoint: RecoveryCheckpoint,
  trustedSigners: Readonly<Record<string, TrustedRecoverySigner>>,
  observation: IndependentRecoveryObservation | null,
): RecoveryCheckpointDecision {
  const errors: string[] = [];
  if (!UUID.test(checkpoint.checkpointId)) errors.push('checkpoint_id_invalid');
  if (!checkpoint.authorityId.trim() || checkpoint.authorityId.length > 128)
    errors.push('authority_id_invalid');
  if (!Number.isSafeInteger(checkpoint.generation) || checkpoint.generation < 1)
    errors.push('generation_invalid');
  if (!HASH.test(checkpoint.parentHash)) errors.push('parent_hash_invalid');
  if (!HASH.test(checkpoint.ledgerHash)) errors.push('ledger_hash_invalid');
  if (!Number.isFinite(Date.parse(checkpoint.createdAt)))
    errors.push('created_at_invalid');
  if (!checkpoint.keyId.trim() || checkpoint.keyId.length > 128)
    errors.push('key_id_invalid');

  const signer = trustedSigners[checkpoint.keyId];
  if (!signer?.active) errors.push('signer_untrusted_or_inactive');
  else if (signer.authorityId !== checkpoint.authorityId)
    errors.push('signer_authority_mismatch');

  let signature: Buffer | null = null;
  if (
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
      checkpoint.signatureBase64,
    )
  ) {
    errors.push('signature_encoding_invalid');
  } else {
    signature = Buffer.from(checkpoint.signatureBase64, 'base64');
    if (signature.length !== 64) errors.push('signature_length_invalid');
  }
  if (errors.length === 0 && signer && signature) {
    try {
      const valid = verifySignature(
        null,
        Buffer.from(DOMAIN + canonical(checkpoint)),
        createPublicKey(signer.publicKeyPem),
        signature,
      );
      if (!valid) errors.push('signature_invalid');
    } catch {
      errors.push('trusted_public_key_invalid');
    }
  }

  if (!observation) errors.push('independent_observation_missing');
  else {
    if (!UUID.test(observation.observationId))
      errors.push('observation_id_invalid');
    if (!observation.sourceId.trim() || observation.sourceId.length > 128)
      errors.push('observation_source_invalid');
    if (observation.authorityId !== checkpoint.authorityId)
      errors.push('observation_authority_mismatch');
    if (observation.generation !== checkpoint.generation)
      errors.push('observation_generation_mismatch');
    if (
      !HASH.test(observation.checkpointHash) ||
      (errors.length === 0 &&
        observation.checkpointHash.toLowerCase() !==
          hashRecoveryCheckpoint(checkpoint))
    ) {
      errors.push('observation_checkpoint_hash_mismatch');
    }
    if (!Number.isFinite(Date.parse(observation.observedAt)))
      errors.push('observation_timestamp_invalid');
  }

  const checkpointHash =
    errors.length === 0 ? hashRecoveryCheckpoint(checkpoint) : null;
  return {
    status: errors.length === 0 ? 'VERIFIED' : 'REJECTED',
    checkpointHash,
    errors,
    automaticMutationAllowed: false,
    replayAllowed: false,
    deletionAllowed: false,
    releaseAllowed: false,
  };
}