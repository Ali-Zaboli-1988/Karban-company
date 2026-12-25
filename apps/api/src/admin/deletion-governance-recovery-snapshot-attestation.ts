import { createPrivateKey, createPublicKey, sign as signSignature, verify as verifySignature } from 'node:crypto';
import {
  hashRecoveryCheckpoint,
  verifyRecoveryCheckpoint,
  type IndependentRecoveryObservation,
  type RecoveryCheckpoint,
  type RecoveryCheckpointDecision,
  type TrustedRecoverySigner,
} from './deletion-governance-recovery-checkpoint-verifier.js';
import type { CanonicalDeletionLedgerSnapshot } from './deletion-governance-canonical-ledger-snapshot.js';

const DOMAIN = 'KARBANCO:RECOVERY-CHECKPOINT:V1\n';
const HASH = /^[a-f0-9]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface RecoverySnapshotAttestationInput {
  checkpointId: string;
  authorityId: string;
  generation: number;
  parentHash: string;
  createdAt: string;
  keyId: string;
  privateKeyPem: string;
}

export interface RecoverySnapshotAttestation {
  checkpoint: RecoveryCheckpoint;
  snapshotVersion: 1;
  snapshotRecordCount: number;
  snapshotHash: string;
  snapshotSignatureBase64: string;
}

export interface RecoverySnapshotAttestationVerification {
  attestation: RecoverySnapshotAttestation | null;
  decision: RecoveryCheckpointDecision;
}

function checkpointCanonical(checkpoint: RecoveryCheckpoint): string {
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

export function createRecoverySnapshotAttestation(
  snapshot: CanonicalDeletionLedgerSnapshot,
  input: RecoverySnapshotAttestationInput,
): RecoverySnapshotAttestation {
  if (!snapshot || snapshot.version !== 1 || !Array.isArray(snapshot.records)
    || snapshot.recordCount !== snapshot.records.length
    || !HASH.test(snapshot.snapshotHash)
    || snapshot.automaticMutationAllowed !== false || snapshot.replayAllowed !== false
    || snapshot.deletionAllowed !== false || snapshot.releaseAllowed !== false) {
    throw new Error('Canonical ledger snapshot is invalid or has unsafe capabilities.');
  }
  if (!UUID.test(input.checkpointId)) throw new Error('checkpoint_id_invalid');
  if (!input.authorityId.trim() || input.authorityId.length > 128) throw new Error('authority_id_invalid');
  if (!Number.isSafeInteger(input.generation) || input.generation < 1) throw new Error('generation_invalid');
  if (!HASH.test(input.parentHash)) throw new Error('parent_hash_invalid');
  if (!input.keyId.trim() || input.keyId.length > 128) throw new Error('key_id_invalid');
  if (!Number.isFinite(Date.parse(input.createdAt))) throw new Error('created_at_invalid');
  const checkpoint: RecoveryCheckpoint = {
    checkpointId: input.checkpointId,
    authorityId: input.authorityId,
    generation: input.generation,
    parentHash: input.parentHash.toLowerCase(),
    ledgerHash: snapshot.snapshotHash,
    createdAt: new Date(input.createdAt).toISOString(),
    keyId: input.keyId,
    signatureBase64: '',
  };
  const signature = signSignature(
    null,
    Buffer.from(DOMAIN + checkpointCanonical(checkpoint)),
    createPrivateKey(input.privateKeyPem),
  );
  if (signature.length !== 64) throw new Error('ed25519_signature_length_invalid');
  checkpoint.signatureBase64 = signature.toString('base64');
  const snapshotPayload = JSON.stringify({ checkpointHash: hashRecoveryCheckpoint(checkpoint), recordCount: snapshot.recordCount, snapshotHash: snapshot.snapshotHash, version: 1 });
  const snapshotSignatureBase64 = signSignature(null, Buffer.from('KARBANCO:RECOVERY-SNAPSHOT-ATTESTATION:V1\n' + snapshotPayload), createPrivateKey(input.privateKeyPem)).toString('base64');
  return { checkpoint, snapshotVersion: 1, snapshotRecordCount: snapshot.recordCount, snapshotHash: snapshot.snapshotHash, snapshotSignatureBase64 };
}

export function verifyRecoverySnapshotAttestation(
  attestation: RecoverySnapshotAttestation,
  trustedSigners: Readonly<Record<string, TrustedRecoverySigner>>,
  observation: IndependentRecoveryObservation | null,
): RecoverySnapshotAttestationVerification {
  const structuralErrors: string[] = [];
  if (!attestation || attestation.snapshotVersion !== 1) structuralErrors.push('snapshot_version_invalid');
  if (!Number.isSafeInteger(attestation?.snapshotRecordCount) || attestation.snapshotRecordCount < 0)
    structuralErrors.push('snapshot_record_count_invalid');
  if (!HASH.test(attestation?.snapshotHash ?? '')
    || attestation?.snapshotHash?.toLowerCase() !== attestation?.checkpoint?.ledgerHash?.toLowerCase())
    structuralErrors.push('snapshot_checkpoint_hash_mismatch');
  if (structuralErrors.length > 0) {
    return { attestation: null, decision: {
      status: 'REJECTED', checkpointHash: null, errors: structuralErrors,
      automaticMutationAllowed: false, replayAllowed: false, deletionAllowed: false, releaseAllowed: false,
    } };
  }
  const decision = verifyRecoveryCheckpoint(attestation.checkpoint, trustedSigners, observation);
  if (decision.status !== 'VERIFIED') return { attestation: null, decision };
  const signer = trustedSigners[attestation.checkpoint.keyId];
  try {
    const payload = JSON.stringify({ checkpointHash: decision.checkpointHash, recordCount: attestation.snapshotRecordCount, snapshotHash: attestation.snapshotHash, version: 1 });
    const signature = Buffer.from(attestation.snapshotSignatureBase64, 'base64');
    const valid = signature.length === 64 && verifySignature(null, Buffer.from('KARBANCO:RECOVERY-SNAPSHOT-ATTESTATION:V1\n' + payload), createPublicKey(signer.publicKeyPem), signature);
    if (!valid) throw new Error('invalid');
  } catch {
    return { attestation: null, decision: { ...decision, status: 'REJECTED', checkpointHash: null, errors: [...decision.errors, 'snapshot_attestation_signature_invalid'] } };
  }
  return { attestation, decision };
}

export function recoverySnapshotAttestationCheckpointHash(attestation: RecoverySnapshotAttestation): string {
  return hashRecoveryCheckpoint(attestation.checkpoint);
}