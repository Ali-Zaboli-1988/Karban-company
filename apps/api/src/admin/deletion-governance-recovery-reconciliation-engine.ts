import { createHash } from 'node:crypto';
import type { RecoveryHighWaterHead } from './deletion-governance-recovery-high-water-authority.js';

const HASH = /^[a-f0-9]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const AUDIT_DOMAIN = 'KARBANCO:RECOVERY-RECONCILIATION-AUDIT:V1\n';

export type RecoveryReconciliationStatus =
  | 'SYNCHRONIZED'
  | 'WITNESS_BEHIND'
  | 'WITNESS_AHEAD'
  | 'SAME_GENERATION_FORK'
  | 'MISSING_ANCHOR'
  | 'WITNESS_MISSING'
  | 'HIGH_WATER_MISSING'
  | 'AUTHORITY_MISMATCH'
  | 'MALFORMED';

export interface RecoveryReconciliationInput {
  authorityId: string;
  highWaterHead: RecoveryHighWaterHead | null;
  witnessHead: RecoveryHighWaterHead | null;
  witnessId: string;
  observedAt: string;
}

export interface RecoveryReconciliationAuditRecord {
  eventId: string;
  authorityId: string;
  witnessId: string;
  status: RecoveryReconciliationStatus;
  highWaterGeneration: number | null;
  highWaterCheckpointId: string | null;
  highWaterCheckpointHash: string | null;
  witnessGeneration: number | null;
  witnessCheckpointId: string | null;
  witnessCheckpointHash: string | null;
  observedAt: string;
  recordedAt: string;
  detailCodes: string[];
  appendOnly: true;
  automaticMutationAllowed: false;
  replayAllowed: false;
  deletionAllowed: false;
  releaseAllowed: false;
}

export interface RecoveryReconciliationAuditStore {
  /** Must durably append the record or reject; implementations must not overwrite prior records. */
  append(record: RecoveryReconciliationAuditRecord): Promise<void>;
}

export interface RecoveryReconciliationDecision {
  status: RecoveryReconciliationStatus;
  authorityId: string;
  witnessId: string;
  highWaterHead: RecoveryHighWaterHead | null;
  witnessHead: RecoveryHighWaterHead | null;
  observedAt: string;
  auditEventId: string;
  auditRecordHash: string;
  detailCodes: string[];
  auditPersisted: true;
  automaticMutationAllowed: false;
  replayAllowed: false;
  deletionAllowed: false;
  releaseAllowed: false;
}

function validHead(head: RecoveryHighWaterHead | null, authorityId: string): boolean {
  if (head === null) return true;
  return head.authorityId === authorityId
    && Number.isSafeInteger(head.generation) && head.generation > 0
    && UUID.test(head.checkpointId) && HASH.test(head.checkpointHash);
}

function classify(input: RecoveryReconciliationInput): {
  status: RecoveryReconciliationStatus;
  detailCodes: string[];
} {
  const { authorityId, highWaterHead, witnessHead } = input;
  if (!authorityId?.trim() || authorityId.length > 128 || !input.witnessId?.trim()
    || input.witnessId.length > 128 || !Number.isFinite(Date.parse(input.observedAt))) {
    return { status: 'MALFORMED', detailCodes: ['reconciliation_input_invalid'] };
  }
  if ((highWaterHead && highWaterHead.authorityId !== authorityId)
    || (witnessHead && witnessHead.authorityId !== authorityId)) {
    return { status: 'AUTHORITY_MISMATCH', detailCodes: ['head_authority_mismatch'] };
  }
  if (!validHead(highWaterHead, authorityId) || !validHead(witnessHead, authorityId)) {
    return { status: 'MALFORMED', detailCodes: ['head_structure_invalid'] };
  }
  if (highWaterHead === null && witnessHead === null) {
    return { status: 'MISSING_ANCHOR', detailCodes: ['both_heads_missing'] };
  }
  if (highWaterHead === null) {
    return { status: 'HIGH_WATER_MISSING', detailCodes: ['authoritative_high_water_head_missing'] };
  }
  if (witnessHead === null) {
    return { status: 'WITNESS_MISSING', detailCodes: ['independent_witness_head_missing'] };
  }
  if (highWaterHead.generation === witnessHead.generation) {
    if (highWaterHead.checkpointHash !== witnessHead.checkpointHash
      || highWaterHead.checkpointId !== witnessHead.checkpointId) {
      return { status: 'SAME_GENERATION_FORK', detailCodes: ['same_generation_checkpoint_disagreement'] };
    }
    return { status: 'SYNCHRONIZED', detailCodes: [] };
  }
  if (witnessHead.generation < highWaterHead.generation) {
    return { status: 'WITNESS_BEHIND', detailCodes: ['witness_generation_behind_high_water'] };
  }
  return { status: 'WITNESS_AHEAD', detailCodes: ['witness_generation_ahead_of_high_water'] };
}

function canonicalAuditPayload(record: RecoveryReconciliationAuditRecord): string {
  return JSON.stringify({
    appendOnly: true,
    authorityId: record.authorityId,
    detailCodes: [...record.detailCodes],
    highWaterCheckpointHash: record.highWaterCheckpointHash,
    highWaterCheckpointId: record.highWaterCheckpointId,
    highWaterGeneration: record.highWaterGeneration,
    observedAt: record.observedAt,
    recordedAt: record.recordedAt,
    releaseAllowed: false,
    replayAllowed: false,
    deletionAllowed: false,
    status: record.status,
    witnessCheckpointHash: record.witnessCheckpointHash,
    witnessCheckpointId: record.witnessCheckpointId,
    witnessGeneration: record.witnessGeneration,
    witnessId: record.witnessId,
  });
}

export async function reconcileRecoveryHighWater(
  input: RecoveryReconciliationInput,
  auditStore: RecoveryReconciliationAuditStore,
): Promise<RecoveryReconciliationDecision> {
  const classification = classify(input);
  const recordedAt = new Date().toISOString();
  const normalizedObservedAt = Number.isFinite(Date.parse(input.observedAt))
    ? new Date(input.observedAt).toISOString() : input.observedAt;
  const eventId = createHash('sha256').update(AUDIT_DOMAIN).update(JSON.stringify({
    authorityId: input.authorityId,
    highWaterHead: input.highWaterHead,
    observedAt: normalizedObservedAt,
    recordedAt,
    status: classification.status,
    witnessHead: input.witnessHead,
    witnessId: input.witnessId,
  })).digest('hex');
  const auditRecord: RecoveryReconciliationAuditRecord = {
    eventId,
    authorityId: input.authorityId,
    witnessId: input.witnessId,
    status: classification.status,
    highWaterGeneration: input.highWaterHead?.generation ?? null,
    highWaterCheckpointId: input.highWaterHead?.checkpointId ?? null,
    highWaterCheckpointHash: input.highWaterHead?.checkpointHash ?? null,
    witnessGeneration: input.witnessHead?.generation ?? null,
    witnessCheckpointId: input.witnessHead?.checkpointId ?? null,
    witnessCheckpointHash: input.witnessHead?.checkpointHash ?? null,
    observedAt: normalizedObservedAt,
    recordedAt,
    detailCodes: classification.detailCodes,
    appendOnly: true,
    automaticMutationAllowed: false,
    replayAllowed: false,
    deletionAllowed: false,
    releaseAllowed: false,
  };
  const auditRecordHash = createHash('sha256').update(AUDIT_DOMAIN).update(canonicalAuditPayload(auditRecord)).digest('hex');

  // A result is never returned unless the audit store confirms its append.
  await auditStore.append(auditRecord);

  return {
    status: classification.status,
    authorityId: input.authorityId,
    witnessId: input.witnessId,
    highWaterHead: input.highWaterHead,
    witnessHead: input.witnessHead,
    observedAt: normalizedObservedAt,
    auditEventId: eventId,
    auditRecordHash,
    detailCodes: classification.detailCodes,
    auditPersisted: true,
    automaticMutationAllowed: false,
    replayAllowed: false,
    deletionAllowed: false,
    releaseAllowed: false,
  };
}