import { createHash, createPrivateKey, createPublicKey, sign as signSignature, verify as verifySignature } from 'node:crypto';
import { evaluateRecoveryWitnessLifecycleGovernance, hashRecoveryWitnessLifecycleEvent,
  type RecoveryWitnessLifecycleApproval, type TrustedRecoveryWitnessGovernanceSigner } from './deletion-governance-recovery-witness-lifecycle-governance.js';
import { recoveryWitnessPublicKeyFingerprint } from './deletion-governance-recovery-witness-registry.js';
import { type RecoveryWitnessLedgerPersistedEvent } from './deletion-governance-recovery-witness-ledger-reconstruction.js';
import type { RecoveryAuthorityContract } from './deletion-governance-recovery-authority-contract.js';
import type { RecoveryWitnessRegistryPolicy } from './deletion-governance-recovery-witness-registry.js';

const CHECKPOINT_DOMAIN = 'KARBANCO:RECOVERY-WITNESS-LEDGER-SEGMENT-CHECKPOINT:V1\\n';
const SEGMENT_DOMAIN = 'KARBANCO:RECOVERY-WITNESS-LEDGER-SEGMENT:V1\\n';
const AUDIT_DOMAIN = 'KARBANCO:RECOVERY-WITNESS-LEDGER-SEGMENTED-VERIFY:V1\\n';
const HASH = /^[a-f0-9]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ZERO_HASH = '0'.repeat(64);
export const RECOVERY_WITNESS_LEDGER_SEGMENT_MAX_EVENTS = 256;

export interface RecoveryWitnessLedgerSegmentCheckpoint {
  version: 1;
  checkpointId: string;
  authorityId: string;
  segmentIndex: number;
  startGeneration: number;
  endGeneration: number;
  eventCount: number;
  parentEventHash: string;
  firstEventId: string;
  lastEventId: string;
  segmentHash: string;
  startRegistryHash: string;
  endRegistryHash: string;
  previousCheckpointHash: string;
  createdAt: string;
  keyId: string;
  signatureBase64: string;
}
export interface RecoveryWitnessLedgerSegment {
  checkpoint: RecoveryWitnessLedgerSegmentCheckpoint;
  startRegistry: RecoveryWitnessRegistryPolicy;
  events: readonly RecoveryWitnessLedgerPersistedEvent[];
}
export interface RecoveryWitnessLedgerSegmentedVerificationInput {
  authority: RecoveryAuthorityContract;
  genesisRegistry: RecoveryWitnessRegistryPolicy;
  expectedGenesisRegistryHash: string;
  segments: readonly RecoveryWitnessLedgerSegment[];
  trustedSigners: readonly TrustedRecoveryWitnessGovernanceSigner[];
  minimumApprovals: number;
  now: string;
  anchor: RecoveryWitnessLedgerSegmentedHeadAnchor | null;
}
export interface RecoveryWitnessLedgerSegmentedHeadAnchor {
  authorityId: string; segmentCount: number; generation: number; headEventHash: string;
  headCheckpointHash: string; checkpointId: string;
}
export type RecoveryWitnessLedgerSegmentedVerificationStatus =
  | 'VERIFIED' | 'ANCHOR_MISSING' | 'CHAIN_BEHIND_ANCHOR' | 'CHAIN_AHEAD_OF_ANCHOR' | 'ANCHOR_MISMATCH' | 'AUTHORITY_MISMATCH' | 'GENESIS_SNAPSHOT_MISMATCH' | 'SEGMENT_EMPTY'
  | 'SEGMENT_TOO_MANY' | 'SEGMENT_INDEX_GAP' | 'GENERATION_GAP' | 'EVENT_CHAIN_INVALID'
  | 'SEGMENT_HASH_MISMATCH' | 'REGISTRY_SNAPSHOT_MISMATCH' | 'CHECKPOINT_CHAIN_MISMATCH'
  | 'CHECKPOINT_SIGNATURE_INVALID' | 'CHECKPOINT_METADATA_INVALID' | 'GOVERNANCE_INVALID'
  | 'SEGMENT_BOUNDARY_MISMATCH' | 'CHECKPOINT_ID_DUPLICATE';
export interface RecoveryWitnessLedgerSegmentedVerificationResult {
  status: RecoveryWitnessLedgerSegmentedVerificationStatus;
  authorityId: string;
  segmentCount: number;
  generation: number;
  headEventHash: string;
  headCheckpointHash: string;
  registry: RecoveryWitnessRegistryPolicy | null;
  acceptedCheckpointIds: string[];
  acceptedEventCount: number;
  auditEventId: string;
  auditRecordHash: string;
  errors: string[];
  automaticMutationAllowed: false;
  replayAllowed: false;
  deletionAllowed: false;
  releaseAllowed: false;
}

function canonicalRegistry(registry: RecoveryWitnessRegistryPolicy): string {
  return JSON.stringify({ authorityId: registry.authorityId, evaluatedAt: new Date(registry.evaluatedAt).toISOString(),
    entries: [...registry.entries].sort((a, b) => a.witness.witnessId.localeCompare(b.witness.witnessId)).map((entry) => ({
      witness: { active: entry.witness.active, authorityId: entry.witness.authorityId, keyId: entry.witness.keyId,
        publicKeyPem: entry.witness.publicKeyPem, witnessId: entry.witness.witnessId },
      status: entry.status, registeredAt: new Date(entry.registeredAt).toISOString(),
      expiresAt: entry.expiresAt === null ? null : new Date(entry.expiresAt).toISOString(),
      revokedAt: entry.revokedAt === null ? null : new Date(entry.revokedAt).toISOString(),
    })) });
}
export function hashRecoveryWitnessLedgerRegistrySnapshot(registry: RecoveryWitnessRegistryPolicy): string {
  return createHash('sha256').update('KARBANCO:RECOVERY-WITNESS-REGISTRY-GENESIS:V1\\n').update(canonicalRegistry(registry)).digest('hex');
}
function canonicalCheckpoint(checkpoint: RecoveryWitnessLedgerSegmentCheckpoint): string {
  return JSON.stringify({ authorityId: checkpoint.authorityId, checkpointId: checkpoint.checkpointId,
    createdAt: new Date(checkpoint.createdAt).toISOString(), endGeneration: checkpoint.endGeneration,
    endRegistryHash: checkpoint.endRegistryHash, eventCount: checkpoint.eventCount,
    firstEventId: checkpoint.firstEventId, keyId: checkpoint.keyId, lastEventId: checkpoint.lastEventId,
    parentEventHash: checkpoint.parentEventHash, previousCheckpointHash: checkpoint.previousCheckpointHash,
    segmentHash: checkpoint.segmentHash, segmentIndex: checkpoint.segmentIndex,
    startGeneration: checkpoint.startGeneration, startRegistryHash: checkpoint.startRegistryHash, version: 1 });
}
export function hashRecoveryWitnessLedgerSegmentCheckpoint(checkpoint: RecoveryWitnessLedgerSegmentCheckpoint): string {
  return createHash('sha256').update(CHECKPOINT_DOMAIN).update(canonicalCheckpoint(checkpoint))
    .update(checkpoint.signatureBase64).digest('hex');
}

export function verifyRecoveryWitnessLedgerSegmentCheckpointSignature(
  checkpoint: RecoveryWitnessLedgerSegmentCheckpoint, publicKeyPem: string,
): boolean {
  try {
    const signature = Buffer.from(checkpoint.signatureBase64, 'base64');
    return signature.length === 64 && verifySignature(null,
      Buffer.from(CHECKPOINT_DOMAIN + canonicalCheckpoint({ ...checkpoint, signatureBase64: '' })),
      createPublicKey(publicKeyPem), signature);
  } catch { return false; }
}
function hashSegmentEvents(events: readonly RecoveryWitnessLedgerPersistedEvent[]): string {
  return createHash('sha256').update(SEGMENT_DOMAIN).update(JSON.stringify(events.map((row) => ({
    eventId: row.eventId, authorityId: row.authorityId, generation: row.generation, witnessId: row.witnessId,
    action: row.action, previousEventHash: row.previousEventHash, eventHash: row.eventHash,
    occurredAt: new Date(row.occurredAt).toISOString(),
  })))).digest('hex');
}
export function hashRecoveryWitnessLedgerSegmentEvents(events: readonly RecoveryWitnessLedgerPersistedEvent[]): string {
  return hashSegmentEvents(events);
}
export interface CreateRecoveryWitnessLedgerSegmentCheckpointInput {
  checkpointId: string; authorityId: string; segmentIndex: number; startGeneration: number;
  parentEventHash: string; previousCheckpointHash: string; startRegistry: RecoveryWitnessRegistryPolicy;
  endRegistry: RecoveryWitnessRegistryPolicy; events: readonly RecoveryWitnessLedgerPersistedEvent[];
  createdAt: string; keyId: string; privateKeyPem: string;
}
export function createRecoveryWitnessLedgerSegmentCheckpoint(
  input: CreateRecoveryWitnessLedgerSegmentCheckpointInput,
): RecoveryWitnessLedgerSegmentCheckpoint {
  if (!UUID.test(input.checkpointId) || !input.authorityId.trim()
    || !Number.isSafeInteger(input.segmentIndex) || input.segmentIndex < 0
    || !Number.isSafeInteger(input.startGeneration) || input.startGeneration < 1
    || !HASH.test(input.parentEventHash) || !HASH.test(input.previousCheckpointHash)
    || !input.keyId.trim() || !Number.isFinite(Date.parse(input.createdAt))
    || !Array.isArray(input.events) || input.events.length < 1 || input.events.length > RECOVERY_WITNESS_LEDGER_SEGMENT_MAX_EVENTS
    || input.startRegistry.authorityId !== input.authorityId || input.endRegistry.authorityId !== input.authorityId)
    throw new Error('recovery_witness_segment_checkpoint_input_invalid');
  let expectedGeneration = input.startGeneration; let expectedParent = input.parentEventHash.toLowerCase();
  for (const row of input.events) {
    if (!row?.eventPayload || row.authorityId !== input.authorityId || row.generation !== expectedGeneration
      || row.eventPayload.generation !== expectedGeneration || row.previousEventHash !== expectedParent
      || row.eventPayload.previousEventHash !== expectedParent || row.eventId !== row.eventPayload.eventId
      || row.eventHash !== hashRecoveryWitnessLifecycleEvent(row.eventPayload))
      throw new Error('recovery_witness_segment_event_chain_invalid');
    expectedParent = row.eventHash; expectedGeneration += 1;
  }
  const endGeneration = input.startGeneration + input.events.length - 1;
  const unsigned: RecoveryWitnessLedgerSegmentCheckpoint = {
    version: 1, checkpointId: input.checkpointId, authorityId: input.authorityId,
    segmentIndex: input.segmentIndex, startGeneration: input.startGeneration, endGeneration,
    eventCount: input.events.length, parentEventHash: input.parentEventHash,
    firstEventId: input.events[0].eventId, lastEventId: input.events[input.events.length - 1].eventId,
    segmentHash: hashSegmentEvents(input.events), startRegistryHash: hashRecoveryWitnessLedgerRegistrySnapshot(input.startRegistry),
    endRegistryHash: hashRecoveryWitnessLedgerRegistrySnapshot(input.endRegistry),
    previousCheckpointHash: input.previousCheckpointHash, createdAt: new Date(input.createdAt).toISOString(),
    keyId: input.keyId, signatureBase64: '',
  };
  unsigned.signatureBase64 = signSignature(null, Buffer.from(CHECKPOINT_DOMAIN + canonicalCheckpoint(unsigned)),
    createPrivateKey(input.privateKeyPem)).toString('base64');
  return unsigned;
}
function fail(input: RecoveryWitnessLedgerSegmentedVerificationInput, status: RecoveryWitnessLedgerSegmentedVerificationStatus,
  errors: string[], segmentCount = 0, generation = 0, eventHash = ZERO_HASH, checkpointHash = ZERO_HASH,
  registry: RecoveryWitnessRegistryPolicy | null = null, acceptedCheckpointIds: string[] = [], acceptedEventCount = 0): RecoveryWitnessLedgerSegmentedVerificationResult {
  const audit = { authorityId: input?.authority?.authorityId ?? '', status, segmentCount, generation,
    eventHash, checkpointHash, errors: [...new Set(errors)].sort(), acceptedCheckpointIds, acceptedEventCount };
  const auditEventId = createHash('sha256').update(AUDIT_DOMAIN).update(JSON.stringify(audit)).digest('hex');
  const auditRecordHash = createHash('sha256').update(AUDIT_DOMAIN).update(auditEventId).update(JSON.stringify(audit)).digest('hex');
  return { status, authorityId: audit.authorityId, segmentCount, generation, headEventHash: eventHash,
    headCheckpointHash: checkpointHash, registry, acceptedCheckpointIds, acceptedEventCount,
    auditEventId, auditRecordHash, errors: audit.errors, automaticMutationAllowed: false,
    replayAllowed: false, deletionAllowed: false, releaseAllowed: false };
}

/** Verifies independently signed, contiguous segments. Each governance replay is bounded to 256 events. */
export function verifyRecoveryWitnessLedgerSegmentedHistory(
  input: RecoveryWitnessLedgerSegmentedVerificationInput,
): RecoveryWitnessLedgerSegmentedVerificationResult {
  if (!input?.authority?.active || input.authority.contractVersion !== 1
    || input.genesisRegistry?.authorityId !== input.authority.authorityId || !Array.isArray(input.segments))
    return fail(input, 'AUTHORITY_MISMATCH', ['authority_or_input_invalid']);
  if (input.segments.length === 0) return fail(input, 'SEGMENT_EMPTY', ['no_segments_supplied']);
  if (hashRecoveryWitnessLedgerRegistrySnapshot(input.genesisRegistry) !== input.expectedGenesisRegistryHash)
    return fail(input, 'GENESIS_SNAPSHOT_MISMATCH', ['genesis_registry_digest_mismatch']);

  if (!Array.isArray(input.trustedSigners) || input.trustedSigners.length > 64)
    return fail(input, 'CHECKPOINT_SIGNATURE_INVALID', ['trusted_signer_set_invalid']);
  const trusted = new Map<string, TrustedRecoveryWitnessGovernanceSigner>(); const trustedFingerprints = new Set<string>();
  for (const signer of input.trustedSigners) {
    try {
      const fingerprint = recoveryWitnessPublicKeyFingerprint(signer.publicKeyPem);
      if (!signer.active || !signer.keyId.trim() || trusted.has(signer.keyId) || trustedFingerprints.has(fingerprint))
        return fail(input, 'CHECKPOINT_SIGNATURE_INVALID', ['trusted_signer_identity_or_key_duplicate']);
      trusted.set(signer.keyId, signer); trustedFingerprints.add(fingerprint);
    } catch { return fail(input, 'CHECKPOINT_SIGNATURE_INVALID', ['trusted_signer_key_invalid']); }
  }
  let registry = input.genesisRegistry; let generation = 0; let eventHash = ZERO_HASH; let checkpointHash = ZERO_HASH;
  const checkpointIds = new Set<string>(); let previousCheckpointCreatedAt = Date.parse(input.genesisRegistry.evaluatedAt);
  const acceptedCheckpointIds: string[] = []; let acceptedEventCount = 0;
  for (let index = 0; index < input.segments.length; index += 1) {
    const segment = input.segments[index]; const checkpoint = segment?.checkpoint;
    if (!checkpoint || !Array.isArray(segment.events) || segment.events.length < 1)
      return fail(input, 'SEGMENT_EMPTY', [`segment_${index}_empty_or_missing`], index, generation, eventHash, checkpointHash, registry, acceptedCheckpointIds, acceptedEventCount);
    if (segment.events.length > RECOVERY_WITNESS_LEDGER_SEGMENT_MAX_EVENTS)
      return fail(input, 'SEGMENT_TOO_MANY', [`segment_${index}_exceeds_256_events`], index, generation, eventHash, checkpointHash, registry, acceptedCheckpointIds, acceptedEventCount);
    if (checkpointIds.has(checkpoint.checkpointId))
      return fail(input, 'CHECKPOINT_ID_DUPLICATE', [`segment_${index}_duplicate_checkpoint_id`], index, generation, eventHash, checkpointHash, registry, acceptedCheckpointIds, acceptedEventCount);
    if (checkpoint.version !== 1 || checkpoint.authorityId !== input.authority.authorityId
      || checkpoint.segmentIndex !== index || checkpoint.startGeneration !== generation + 1
      || checkpoint.endGeneration !== generation + segment.events.length || checkpoint.eventCount !== segment.events.length
      || !Number.isFinite(Date.parse(checkpoint.createdAt)) || Date.parse(checkpoint.createdAt) > Date.parse(input.now)
      || Date.parse(checkpoint.createdAt) < previousCheckpointCreatedAt
      || Date.parse(checkpoint.createdAt) < Date.parse(segment.events[segment.events.length - 1].occurredAt)
      || !HASH.test(checkpoint.parentEventHash) || !HASH.test(checkpoint.previousCheckpointHash)
      || !HASH.test(checkpoint.segmentHash) || !HASH.test(checkpoint.startRegistryHash) || !HASH.test(checkpoint.endRegistryHash)
      || !UUID.test(checkpoint.checkpointId) || !checkpoint.keyId.trim())
      return fail(input, 'CHECKPOINT_METADATA_INVALID', [`segment_${index}_checkpoint_metadata_invalid`], index, generation, eventHash, checkpointHash, registry, acceptedCheckpointIds, acceptedEventCount);
    if (checkpoint.parentEventHash !== eventHash || checkpoint.previousCheckpointHash !== checkpointHash)
      return fail(input, 'CHECKPOINT_CHAIN_MISMATCH', [`segment_${index}_checkpoint_parent_mismatch`], index, generation, eventHash, checkpointHash, registry, acceptedCheckpointIds, acceptedEventCount);
    const startRegistryHash = hashRecoveryWitnessLedgerRegistrySnapshot(segment.startRegistry);
    if (startRegistryHash !== checkpoint.startRegistryHash || startRegistryHash !== hashRecoveryWitnessLedgerRegistrySnapshot(registry))
      return fail(input, 'REGISTRY_SNAPSHOT_MISMATCH', [`segment_${index}_start_registry_snapshot_mismatch`], index, generation, eventHash, checkpointHash, registry, acceptedCheckpointIds, acceptedEventCount);
    let computedSegmentHash: string;
    try { computedSegmentHash = hashSegmentEvents(segment.events); }
    catch { return fail(input, 'EVENT_CHAIN_INVALID', [`segment_${index}_event_timestamp_invalid`], index, generation, eventHash, checkpointHash, registry, acceptedCheckpointIds, acceptedEventCount); }
    if (computedSegmentHash !== checkpoint.segmentHash
      || segment.events[0].eventId !== checkpoint.firstEventId
      || segment.events[segment.events.length - 1].eventId !== checkpoint.lastEventId)
      return fail(input, 'SEGMENT_HASH_MISMATCH', [`segment_${index}_content_hash_or_boundary_id_mismatch`], index, generation, eventHash, checkpointHash, registry, acceptedCheckpointIds, acceptedEventCount);

    let expectedParent = eventHash; let expectedGeneration = generation + 1;
    for (let eventIndex = 0; eventIndex < segment.events.length; eventIndex += 1) {
      const row = segment.events[eventIndex]; const event = row.eventPayload;
      if (!event || row.authorityId !== input.authority.authorityId || event.authorityId !== row.authorityId
        || row.generation !== expectedGeneration || event.generation !== expectedGeneration
        || row.previousEventHash !== expectedParent || event.previousEventHash !== expectedParent
        || row.eventId !== event.eventId || row.witnessId !== event.witnessId || row.action !== event.action
        || Date.parse(row.occurredAt) !== Date.parse(event.occurredAt)
        || !HASH.test(row.eventHash) || hashRecoveryWitnessLifecycleEvent(event) !== row.eventHash)
        return fail(input, 'EVENT_CHAIN_INVALID', [`segment_${index}_event_${eventIndex}_invalid`], index, generation, eventHash, checkpointHash, registry, acceptedCheckpointIds, acceptedEventCount);
      expectedParent = row.eventHash; expectedGeneration += 1;
    }
    const decision = evaluateRecoveryWitnessLifecycleGovernance({ authority: input.authority, registry,
      events: segment.events.map((row: RecoveryWitnessLedgerPersistedEvent) => row.eventPayload), trustedSigners: input.trustedSigners,
      expectedGeneration: generation, expectedHeadHash: eventHash, minimumApprovals: input.minimumApprovals, now: segment.events[segment.events.length - 1].occurredAt });
    if (decision.status !== 'ACCEPTED' || !decision.registry)
      return fail(input, 'GOVERNANCE_INVALID', decision.errors, index, generation, eventHash, checkpointHash, registry, acceptedCheckpointIds, acceptedEventCount);
    const endRegistryHash = hashRecoveryWitnessLedgerRegistrySnapshot(decision.registry);
    if (endRegistryHash !== checkpoint.endRegistryHash)
      return fail(input, 'SEGMENT_BOUNDARY_MISMATCH', [`segment_${index}_end_registry_snapshot_mismatch`], index, generation, eventHash, checkpointHash, registry, acceptedCheckpointIds, acceptedEventCount);

    const signer = trusted.get(checkpoint.keyId);
    try {
      if (segment.events.some((row: RecoveryWitnessLedgerPersistedEvent) => row.eventPayload.approvals.some((approval: RecoveryWitnessLifecycleApproval) => {
        const approvalSigner = trusted.get(approval.signerKeyId);
        return approvalSigner && recoveryWitnessPublicKeyFingerprint(approvalSigner.publicKeyPem)
          === (signer ? recoveryWitnessPublicKeyFingerprint(signer.publicKeyPem) : '');
      }))) throw new Error('checkpoint_signer_must_be_independent_of_event_approvals');
      if (!signer || !input.authority.allowedSignerKeyIds.includes(checkpoint.keyId)) throw new Error('signer_not_trusted');
      const signature = Buffer.from(checkpoint.signatureBase64, 'base64');
      if (signature.length !== 64 || !verifySignature(null, Buffer.from(CHECKPOINT_DOMAIN + canonicalCheckpoint({ ...checkpoint, signatureBase64: '' })),
        createPublicKey(signer.publicKeyPem), signature)) throw new Error('signature_invalid');
    } catch {
      return fail(input, 'CHECKPOINT_SIGNATURE_INVALID', [`segment_${index}_checkpoint_signature_invalid`], index, generation, eventHash, checkpointHash, registry, acceptedCheckpointIds, acceptedEventCount);
    }
    checkpointIds.add(checkpoint.checkpointId); acceptedCheckpointIds.push(checkpoint.checkpointId);
    generation = checkpoint.endGeneration; eventHash = expectedParent; registry = decision.registry;
    checkpointHash = hashRecoveryWitnessLedgerSegmentCheckpoint(checkpoint); acceptedEventCount += segment.events.length;
    previousCheckpointCreatedAt = Date.parse(checkpoint.createdAt);
  }
  if (!input.anchor) return fail(input, 'ANCHOR_MISSING', ['independent_terminal_checkpoint_anchor_required'],
    input.segments.length, generation, eventHash, checkpointHash, registry, acceptedCheckpointIds, acceptedEventCount);
  if (input.anchor.authorityId !== input.authority.authorityId)
    return fail(input, 'ANCHOR_MISMATCH', ['terminal_anchor_authority_mismatch'], input.segments.length, generation, eventHash, checkpointHash, registry, acceptedCheckpointIds, acceptedEventCount);
  if (input.anchor.generation > generation || input.anchor.segmentCount > input.segments.length)
    return fail(input, 'CHAIN_BEHIND_ANCHOR', ['verified_segments_behind_independent_terminal_anchor'], input.segments.length, generation, eventHash, checkpointHash, registry, acceptedCheckpointIds, acceptedEventCount);
  if (input.anchor.generation < generation || input.anchor.segmentCount < input.segments.length)
    return fail(input, 'CHAIN_AHEAD_OF_ANCHOR', ['verified_segments_ahead_of_independent_terminal_anchor'], input.segments.length, generation, eventHash, checkpointHash, registry, acceptedCheckpointIds, acceptedEventCount);
  const terminalCheckpointId = acceptedCheckpointIds[acceptedCheckpointIds.length - 1];
  if (input.anchor.headEventHash !== eventHash || input.anchor.headCheckpointHash !== checkpointHash
    || input.anchor.checkpointId !== terminalCheckpointId)
    return fail(input, 'ANCHOR_MISMATCH', ['terminal_anchor_hash_or_checkpoint_identity_mismatch'], input.segments.length, generation, eventHash, checkpointHash, registry, acceptedCheckpointIds, acceptedEventCount);
  return fail(input, 'VERIFIED', [], input.segments.length, generation, eventHash, checkpointHash,
    registry, acceptedCheckpointIds, acceptedEventCount);
}