import { createHash } from 'node:crypto';
import type { Pool, PoolClient, QueryResultRow } from 'pg';
import { hashRecoveryWitnessLedgerSegmentCheckpoint, verifyRecoveryWitnessLedgerSegmentedHistory,
  type RecoveryWitnessLedgerSegment, type RecoveryWitnessLedgerSegmentedVerificationResult } from './deletion-governance-recovery-witness-ledger-segmented-checkpoints.js';
import { hashRecoveryWitnessLifecycleEvent, type RecoveryWitnessLifecycleEvent,
  type TrustedRecoveryWitnessGovernanceSigner } from './deletion-governance-recovery-witness-lifecycle-governance.js';
import { verifySignedRecoveryWitnessSegmentAnchor, type SignedRecoveryWitnessSegmentAnchor } from './deletion-governance-recovery-witness-independent-anchor.js';
import type { RecoveryAuthorityContract } from './deletion-governance-recovery-authority-contract.js';
import { recoveryWitnessPublicKeyFingerprint, type RecoveryWitnessRegistryPolicy } from './deletion-governance-recovery-witness-registry.js';
import type { RecoveryWitnessLedgerPersistedEvent } from './deletion-governance-recovery-witness-ledger-reconstruction.js';
import { evaluateRecoveryAnchorTrustRegistry, isRecoveryAnchorKeyValidAt, type RecoveryAnchorTrustRegistryInput } from './deletion-governance-recovery-witness-anchor-trust-registry.js';

const ZERO = '0'.repeat(64);
const MAX_SEGMENTS = 100_000;
const MAX_EVENTS = 1_000_000;
const MAX_TRUSTED_KEYS = 64;
const AUDIT_DOMAIN = 'KARBANCO:RECOVERY-WITNESS-SEGMENTED-ARCHIVE-RECONCILIATION:V1\\n';
export interface RecoveryWitnessAnchorTrust { keyId: string; publicKeyPem: string; active: boolean }
export interface RecoveryWitnessArchiveReconciliationInput {
  authority: RecoveryAuthorityContract; genesisRegistry: RecoveryWitnessRegistryPolicy; expectedGenesisRegistryHash: string;
  segments: readonly RecoveryWitnessLedgerSegment[]; anchors: readonly SignedRecoveryWitnessSegmentAnchor[];
  ledgerEvents: readonly RecoveryWitnessLedgerPersistedEvent[]; trustedSigners: readonly TrustedRecoveryWitnessGovernanceSigner[];
  anchorSigners: readonly RecoveryWitnessAnchorTrust[]; minimumApprovals: number; now: string;
  archiveHead: { segmentIndex: number; generation: number; checkpointId: string; checkpointHash: string } | null;
  anchorHead: { segmentCount: number; generation: number; anchorId: string; anchorHash: string } | null;
  ledgerHead: { generation: number; eventId: string; eventHash: string } | null;
}
export type RecoveryWitnessArchiveReconciliationStatus =
  | 'VERIFIED' | 'ARCHIVE_MISSING' | 'ANCHOR_MISSING' | 'LEDGER_MISSING'
  | 'ARCHIVE_BEHIND_LEDGER' | 'ARCHIVE_AHEAD_OF_LEDGER' | 'ANCHOR_BEHIND_ARCHIVE' | 'ANCHOR_AHEAD_OF_ARCHIVE'
  | 'ANCHOR_CHAIN_INVALID' | 'LEDGER_PROJECTION_MISMATCH' | 'HEAD_PROJECTION_MISMATCH'
  | 'SEGMENTED_HISTORY_INVALID' | 'MALFORMED';
export interface RecoveryWitnessArchiveReconciliationResult {
  status: RecoveryWitnessArchiveReconciliationStatus; authorityId: string; segmentCount: number; generation: number;
  headEventHash: string; headCheckpointHash: string; reconstructedRegistry: RecoveryWitnessRegistryPolicy | null;
  acceptedCheckpointIds: string[]; acceptedEventCount: number; auditEventId: string; auditRecordHash: string;
  errors: string[]; segmentedVerification: RecoveryWitnessLedgerSegmentedVerificationResult | null;
  automaticMutationAllowed: false; replayAllowed: false; deletionAllowed: false; releaseAllowed: false;
}
function result(input: RecoveryWitnessArchiveReconciliationInput, status: RecoveryWitnessArchiveReconciliationStatus,
  errors: string[], verification: RecoveryWitnessLedgerSegmentedVerificationResult | null = null): RecoveryWitnessArchiveReconciliationResult {
  const segmentCount = verification?.segmentCount ?? input.segments.length;
  const generation = verification?.generation ?? 0;
  const headEventHash = verification?.headEventHash ?? ZERO;
  const headCheckpointHash = verification?.headCheckpointHash ?? ZERO;
  const acceptedCheckpointIds = verification?.acceptedCheckpointIds ?? [];
  const acceptedEventCount = verification?.acceptedEventCount ?? 0;
  const audit = { authorityId: input.authority?.authorityId ?? '', status, segmentCount, generation,
    headEventHash, headCheckpointHash, acceptedCheckpointIds, acceptedEventCount, errors: [...new Set(errors)].sort() };
  const auditEventId = createHash('sha256').update(AUDIT_DOMAIN).update(JSON.stringify(audit)).digest('hex');
  const auditRecordHash = createHash('sha256').update(AUDIT_DOMAIN).update(auditEventId).update(JSON.stringify(audit)).digest('hex');
  return { status, authorityId: audit.authorityId, segmentCount, generation, headEventHash, headCheckpointHash,
    reconstructedRegistry: verification?.registry ?? null, acceptedCheckpointIds, acceptedEventCount,
    auditEventId, auditRecordHash, errors: audit.errors, segmentedVerification: verification,
    automaticMutationAllowed: false, replayAllowed: false, deletionAllowed: false, releaseAllowed: false };
}

/** Reconciles the archived segments, independent signed anchor chain and durable lifecycle ledger without mutation. */
export function reconcileRecoveryWitnessSegmentedArchive(
  input: RecoveryWitnessArchiveReconciliationInput,
): RecoveryWitnessArchiveReconciliationResult {
  if (!input?.authority?.active || !Array.isArray(input.segments) || !Array.isArray(input.anchors)
    || !Array.isArray(input.ledgerEvents) || !Array.isArray(input.trustedSigners) || !Array.isArray(input.anchorSigners)
    || !Number.isSafeInteger(input.minimumApprovals) || input.minimumApprovals < 1)
    return result(input, 'MALFORMED', ['reconciliation_input_invalid']);
  if (input.segments.length > MAX_SEGMENTS || input.anchors.length > MAX_SEGMENTS
    || input.ledgerEvents.length > MAX_EVENTS || input.anchorSigners.length > MAX_TRUSTED_KEYS
    || input.trustedSigners.length > MAX_TRUSTED_KEYS) return result(input, 'MALFORMED', ['reconciliation_input_exceeds_safety_bounds']);
  if (!input.segments.length) return result(input, 'ARCHIVE_MISSING', ['no_checkpoint_segments_found']);
  if (!input.anchors.length) return result(input, 'ANCHOR_MISSING', ['no_independent_anchors_found']);
  if (!input.ledgerEvents.length) return result(input, 'LEDGER_MISSING', ['no_lifecycle_events_found']);

  if (input.anchors.length < input.segments.length) return result(input, 'ANCHOR_BEHIND_ARCHIVE', ['independent_anchor_chain_is_behind_archive']);
  if (input.anchors.length > input.segments.length) return result(input, 'ANCHOR_AHEAD_OF_ARCHIVE', ['independent_anchor_chain_is_ahead_of_archive']);
  const anchorKeys = new Map<string, RecoveryWitnessAnchorTrust>(); const fingerprints = new Set<string>();
  for (const signer of input.anchorSigners) {
    if (!signer.active || !signer.keyId.trim() || anchorKeys.has(signer.keyId))
      return result(input, 'ANCHOR_CHAIN_INVALID', ['anchor_signer_trust_set_invalid']);
    try {
      const key = recoveryWitnessPublicKeyFingerprint(signer.publicKeyPem);
      if (fingerprints.has(key)) return result(input, 'ANCHOR_CHAIN_INVALID', ['duplicate_anchor_signer_key']);
      fingerprints.add(key); anchorKeys.set(signer.keyId, signer);
    } catch { return result(input, 'ANCHOR_CHAIN_INVALID', ['anchor_signer_key_invalid']); }
  }
  let previousAnchorHash = ZERO; let previousGeneration = 0; let previousAnchorIssuedAt = Number.NEGATIVE_INFINITY;
  const anchorIds = new Set<string>(); const anchorHashes = new Set<string>();
  for (let index = 0; index < input.anchors.length; index += 1) {
    const anchor = input.anchors[index]; const signer = anchorKeys.get(anchor.keyId);
    if (!signer || anchorIds.has(anchor.anchorId) || anchorHashes.has(anchor.anchorHash)
      || anchor.authorityId !== input.authority.authorityId || anchor.segmentCount !== index + 1
      || anchor.generation <= previousGeneration || Date.parse(anchor.issuedAt) < previousAnchorIssuedAt
      || anchor.previousAnchorHash !== previousAnchorHash || anchor.segmentCount > input.segments.length
      || !verifySignedRecoveryWitnessSegmentAnchor(anchor, signer.publicKeyPem))
      return result(input, 'ANCHOR_CHAIN_INVALID', [`anchor_${index}_signature_or_chain_invalid`]);
    const segment = input.segments[index];
    const approvalFingerprints = new Set(segment?.events.flatMap((row: RecoveryWitnessLedgerSegment['events'][number]) => row.eventPayload.approvals.map((approval: RecoveryWitnessLifecycleEvent['approvals'][number]) => {
      const trusted = input.trustedSigners.find((item) => item.keyId === approval.signerKeyId && item.active);
      return trusted ? recoveryWitnessPublicKeyFingerprint(trusted.publicKeyPem) : '';
    })) ?? []);
    const checkpointSigner = input.trustedSigners.find((item) => item.keyId === segment?.checkpoint.keyId && item.active);
    if (!segment || anchor.checkpointId !== segment.checkpoint.checkpointId
      || anchor.headCheckpointHash !== hashRecoveryWitnessLedgerSegmentCheckpoint(segment.checkpoint)
      || anchor.headEventHash !== segment.events[segment.events.length - 1]?.eventHash
      || anchor.generation !== segment.checkpoint.endGeneration
      || !checkpointSigner || anchor.keyId === segment.checkpoint.keyId
      || segment.events.some((row: RecoveryWitnessLedgerSegment['events'][number]) => row.eventPayload.approvals.some((approval) => approval.signerKeyId === anchor.keyId))
      || approvalFingerprints.has(recoveryWitnessPublicKeyFingerprint(signer.publicKeyPem))
      || recoveryWitnessPublicKeyFingerprint(signer.publicKeyPem) === recoveryWitnessPublicKeyFingerprint(checkpointSigner.publicKeyPem))
      return result(input, 'ANCHOR_CHAIN_INVALID', [`anchor_${index}_does_not_match_archived_segment_or_signer_independence`]);
    anchorIds.add(anchor.anchorId); anchorHashes.add(anchor.anchorHash);
    previousAnchorHash = anchor.anchorHash; previousGeneration = anchor.generation; previousAnchorIssuedAt = Date.parse(anchor.issuedAt);
  }
  if (input.anchors.length !== input.segments.length)
    return result(input, input.anchors.length < input.segments.length ? 'ANCHOR_BEHIND_ARCHIVE' : 'ANCHOR_AHEAD_OF_ARCHIVE',
      ['anchor_count_does_not_match_archive_segment_count']);

  const lastArchivedGeneration = input.segments[input.segments.length - 1].checkpoint.endGeneration;
  const lastLedgerGeneration = input.ledgerEvents[input.ledgerEvents.length - 1]?.generation ?? 0;
  if (lastLedgerGeneration > lastArchivedGeneration) return result(input, 'ARCHIVE_BEHIND_LEDGER', ['lifecycle_ledger_contains_events_beyond_archived_segments']);
  if (lastLedgerGeneration < lastArchivedGeneration) return result(input, 'ARCHIVE_AHEAD_OF_LEDGER', ['archive_contains_generations_missing_from_lifecycle_ledger']);
  const flattened = input.segments.flatMap((segment) => segment.events);
  if (flattened.length !== input.ledgerEvents.length || flattened.some((row, index) => {
    const ledger = input.ledgerEvents[index];
    return !ledger || row.eventId !== ledger.eventId || row.authorityId !== ledger.authorityId
      || row.generation !== ledger.generation || row.witnessId !== ledger.witnessId || row.action !== ledger.action
      || Date.parse(row.occurredAt) !== Date.parse(ledger.occurredAt)
      || row.eventHash !== ledger.eventHash || row.previousEventHash !== ledger.previousEventHash
      || hashRecoveryWitnessLifecycleEvent(row.eventPayload) !== hashRecoveryWitnessLifecycleEvent(ledger.eventPayload);
  })) return result(input, 'LEDGER_PROJECTION_MISMATCH', ['archived_segment_events_differ_from_lifecycle_ledger']);

  const lastAnchor = input.anchors[input.anchors.length - 1];
  const verification = verifyRecoveryWitnessLedgerSegmentedHistory({ authority: input.authority,
    genesisRegistry: input.genesisRegistry, expectedGenesisRegistryHash: input.expectedGenesisRegistryHash,
    segments: input.segments, trustedSigners: input.trustedSigners, minimumApprovals: input.minimumApprovals,
    now: input.now, anchor: { authorityId: lastAnchor.authorityId, segmentCount: lastAnchor.segmentCount,
      generation: lastAnchor.generation, headEventHash: lastAnchor.headEventHash,
      headCheckpointHash: lastAnchor.headCheckpointHash, checkpointId: lastAnchor.checkpointId } });
  if (verification.status !== 'VERIFIED')
    return result(input, 'SEGMENTED_HISTORY_INVALID', verification.errors, verification);

  const finalSegment = input.segments[input.segments.length - 1]; const finalEvent = input.ledgerEvents[input.ledgerEvents.length - 1];
  if (!input.archiveHead || input.archiveHead.segmentIndex !== finalSegment.checkpoint.segmentIndex
    || input.archiveHead.generation !== finalSegment.checkpoint.endGeneration
    || input.archiveHead.checkpointId !== finalSegment.checkpoint.checkpointId
    || input.archiveHead.checkpointHash !== verification.headCheckpointHash
    || !input.anchorHead || input.anchorHead.segmentCount !== lastAnchor.segmentCount
    || input.anchorHead.generation !== lastAnchor.generation || input.anchorHead.anchorId !== lastAnchor.anchorId
    || input.anchorHead.anchorHash !== lastAnchor.anchorHash
    || !input.ledgerHead || input.ledgerHead.generation !== finalEvent.generation
    || input.ledgerHead.eventId !== finalEvent.eventId || input.ledgerHead.eventHash !== finalEvent.eventHash)
    return result(input, 'HEAD_PROJECTION_MISMATCH', ['one_or_more_persisted_head_projections_do_not_match_history'], verification);

  if (input.ledgerEvents.length < verification.acceptedEventCount)
    return result(input, 'ARCHIVE_AHEAD_OF_LEDGER', ['archive_contains_events_beyond_lifecycle_ledger'], verification);
  if (input.ledgerEvents.length > verification.acceptedEventCount)
    return result(input, 'ARCHIVE_BEHIND_LEDGER', ['lifecycle_ledger_contains_events_beyond_archived_segments'], verification);
  return result(input, 'VERIFIED', [], verification);
}

interface ArchiveHeadRow extends QueryResultRow { segment_index: string; generation: string; checkpoint_id: string; checkpoint_hash: string }
interface ArchiveRow extends QueryResultRow {
  checkpoint_id: string; authority_id: string; segment_index: string; start_generation: string; end_generation: string;
  event_count: number; parent_event_hash: string; segment_hash: string; start_registry_hash: string; end_registry_hash: string;
  previous_checkpoint_hash: string; checkpoint_hash: string; created_at: string;
  checkpoint_payload: RecoveryWitnessLedgerSegment['checkpoint']; start_registry_snapshot: RecoveryWitnessRegistryPolicy;
}
interface EventRow extends QueryResultRow {
  event_id: string; authority_id: string; generation: string; witness_id: string; action: RecoveryWitnessLifecycleEvent['action'];
  previous_event_hash: string; event_hash: string; event_payload: RecoveryWitnessLifecycleEvent; occurred_at: string;
}
interface AnchorRow extends QueryResultRow {
  anchor_id: string; authority_id: string; segment_count: string; generation: string; head_event_hash: string;
  head_checkpoint_hash: string; checkpoint_id: string; previous_anchor_hash: string; anchor_hash: string;
  key_id: string; issued_at: string; signature_base64: string;
}
interface EndpointRow extends QueryResultRow { database_name: string; server_address: string | null; server_port: number }
async function endpoint(client: PoolClient): Promise<string> {
  const result = await client.query<EndpointRow>(`SELECT current_database() AS database_name,
    inet_server_addr()::text AS server_address, inet_server_port() AS server_port`);
  const row = result.rows[0];
  if (!row?.database_name || !row.server_address || !Number.isSafeInteger(Number(row.server_port)))
    throw new Error('recovery_reconciliation_endpoint_identity_unavailable');
  return `${row.server_address}:${row.server_port}`;
}
async function primary(client: PoolClient): Promise<void> {
  const result = await client.query<{ in_recovery: boolean }>('SELECT pg_is_in_recovery() AS in_recovery');
  if (result.rows[0]?.in_recovery !== false) throw new Error('recovery_reconciliation_requires_primary_endpoint');
}

export interface RecoveryWitnessSegmentedArchiveReaderOptions {
  archivePool: Pool; independentAnchorPool: Pool; authorityId: string;
}
/** Reads both stores and the lifecycle ledger under read-only repeatable-read snapshots; never writes or repairs. */
export class RecoveryWitnessSegmentedArchiveReader {
  constructor(private readonly options: RecoveryWitnessSegmentedArchiveReaderOptions) {}
  async load(): Promise<{ segments: RecoveryWitnessLedgerSegment[]; ledgerEvents: RecoveryWitnessLedgerPersistedEvent[];
    anchors: SignedRecoveryWitnessSegmentAnchor[]; archiveHead: RecoveryWitnessArchiveReconciliationInput['archiveHead'];
    anchorHead: RecoveryWitnessArchiveReconciliationInput['anchorHead'];
    ledgerHead: RecoveryWitnessArchiveReconciliationInput['ledgerHead'] }> {
    const archive = await this.options.archivePool.connect(); let anchor: PoolClient;
    try { anchor = await this.options.independentAnchorPool.connect(); }
    catch (error) { archive.release(true); throw error; }
    let archiveDestroy = false; let anchorDestroy = false;
    try {
      await Promise.all([primary(archive), primary(anchor)]);
      const [archiveEndpoint, anchorEndpoint] = await Promise.all([endpoint(archive), endpoint(anchor)]);
      if (archiveEndpoint === anchorEndpoint) throw new Error('recovery_reconciliation_requires_distinct_postgres_endpoints');
      await Promise.all([archive.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'), anchor.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')]);
      await Promise.all([primary(archive), primary(anchor)]);
      const [archiveRows, eventRows, archiveHeadRows, ledgerHeadRows, anchorRows, anchorHeadRows] = await Promise.all([
        archive.query<ArchiveRow>(`SELECT checkpoint_id::text, authority_id, segment_index::text, start_generation::text,
          end_generation::text, event_count, parent_event_hash, segment_hash, start_registry_hash, end_registry_hash,
          previous_checkpoint_hash, checkpoint_hash, created_at::text, checkpoint_payload, start_registry_snapshot FROM recovery_witness_segment_checkpoints
          WHERE authority_id = $1 ORDER BY segment_index ASC LIMIT 100001`, [this.options.authorityId]),
        archive.query<EventRow>(`SELECT event_id::text, authority_id, generation::text, witness_id, action,
          previous_event_hash, event_hash, event_payload, occurred_at::text FROM recovery_witness_lifecycle_events
          WHERE authority_id = $1 ORDER BY generation ASC LIMIT 1000001`, [this.options.authorityId]),
        archive.query<ArchiveHeadRow>(`SELECT segment_index::text, generation::text, checkpoint_id::text, checkpoint_hash
          FROM recovery_witness_segment_checkpoint_heads WHERE authority_id = $1`, [this.options.authorityId]),
        archive.query<{ generation: string; event_id: string; event_hash: string }>(`SELECT generation::text, event_id::text, event_hash
          FROM recovery_witness_lifecycle_heads WHERE authority_id = $1`, [this.options.authorityId]),
        anchor.query<AnchorRow>(`SELECT anchor_id::text, authority_id, segment_count::text, generation::text,
          head_event_hash, head_checkpoint_hash, checkpoint_id::text, previous_anchor_hash, anchor_hash,
          key_id, issued_at::text, signature_base64 FROM recovery_witness_segment_independent_anchors
          WHERE authority_id = $1 ORDER BY segment_count ASC LIMIT 100001`, [this.options.authorityId]),
        anchor.query<{ segment_count: string; generation: string; anchor_id: string; anchor_hash: string }>(`SELECT segment_count::text,
          generation::text, anchor_id::text, anchor_hash FROM recovery_witness_segment_independent_anchor_heads WHERE authority_id = $1`, [this.options.authorityId]),
      ]);
      if (archiveRows.rows.length > MAX_SEGMENTS || eventRows.rows.length > MAX_EVENTS || anchorRows.rows.length > MAX_SEGMENTS)
        throw new Error('recovery_reconciliation_history_limit_exceeded');
      const events: RecoveryWitnessLedgerPersistedEvent[] = eventRows.rows.map((row) => ({ eventId: row.event_id,
        authorityId: row.authority_id, generation: Number(row.generation), witnessId: row.witness_id, action: row.action,
        previousEventHash: row.previous_event_hash, eventHash: row.event_hash, occurredAt: new Date(row.occurred_at).toISOString(),
        eventPayload: row.event_payload }));
      const segments: RecoveryWitnessLedgerSegment[] = archiveRows.rows.map((row) => {
        const checkpoint = row.checkpoint_payload;
        const matches = checkpoint.checkpointId === row.checkpoint_id && checkpoint.authorityId === row.authority_id
          && checkpoint.segmentIndex === Number(row.segment_index) && checkpoint.startGeneration === Number(row.start_generation)
          && checkpoint.endGeneration === Number(row.end_generation) && checkpoint.eventCount === row.event_count
          && checkpoint.parentEventHash === row.parent_event_hash && checkpoint.segmentHash === row.segment_hash
          && checkpoint.startRegistryHash === row.start_registry_hash && checkpoint.endRegistryHash === row.end_registry_hash
          && checkpoint.previousCheckpointHash === row.previous_checkpoint_hash
          && checkpoint.createdAt === new Date(row.created_at).toISOString()
          && hashRecoveryWitnessLedgerSegmentCheckpoint(checkpoint) === row.checkpoint_hash;
        if (!matches) throw new Error('archive_checkpoint_columns_payload_mismatch');
        const segmentEvents = events.filter((event) => event.generation >= checkpoint.startGeneration && event.generation <= checkpoint.endGeneration);
        return { checkpoint, startRegistry: row.start_registry_snapshot, events: segmentEvents };
      });
      const anchors: SignedRecoveryWitnessSegmentAnchor[] = anchorRows.rows.map((row) => ({ version: 1,
        anchorId: row.anchor_id, authorityId: row.authority_id, segmentCount: Number(row.segment_count),
        generation: Number(row.generation), headEventHash: row.head_event_hash, headCheckpointHash: row.head_checkpoint_hash,
        checkpointId: row.checkpoint_id, previousAnchorHash: row.previous_anchor_hash, anchorHash: row.anchor_hash,
        keyId: row.key_id, issuedAt: new Date(row.issued_at).toISOString(), signatureBase64: row.signature_base64 }));
      const ah = archiveHeadRows.rows[0]; const lh = ledgerHeadRows.rows[0]; const nh = anchorHeadRows.rows[0];
      await Promise.all([archive.query('COMMIT'), anchor.query('COMMIT')]);
      return { segments, ledgerEvents: events, anchors,
        archiveHead: ah ? { segmentIndex: Number(ah.segment_index), generation: Number(ah.generation), checkpointId: ah.checkpoint_id, checkpointHash: ah.checkpoint_hash } : null,
        anchorHead: nh ? { segmentCount: Number(nh.segment_count), generation: Number(nh.generation), anchorId: nh.anchor_id, anchorHash: nh.anchor_hash } : null,
        ledgerHead: lh ? { generation: Number(lh.generation), eventId: lh.event_id, eventHash: lh.event_hash } : null };
    } catch (error) {
      try { await archive.query('ROLLBACK'); } catch { archiveDestroy = true; }
      try { await anchor.query('ROLLBACK'); } catch { anchorDestroy = true; }
      throw error;
    } finally { archive.release(archiveDestroy); anchor.release(anchorDestroy); }
  }
}

/** Stage 226 entry point: derives historical anchor trust from its signed lifecycle ledger, never from ad-hoc caller keys. */
export function reconcileRecoveryWitnessSegmentedArchiveWithTrustRegistry(
  input: Omit<RecoveryWitnessArchiveReconciliationInput, 'anchorSigners'> & { trustRegistry: RecoveryAnchorTrustRegistryInput },
): RecoveryWitnessArchiveReconciliationResult {
  const trust = evaluateRecoveryAnchorTrustRegistry(input.trustRegistry);
  if (trust.status !== 'VERIFIED' || !trust.registry)
    return result({ ...input, anchorSigners: [] }, 'ANCHOR_CHAIN_INVALID', ['anchor_trust_registry_invalid', ...trust.errors]);
  if (input.anchors.some((anchor) => !isRecoveryAnchorKeyValidAt(trust.registry!, anchor.keyId, anchor.issuedAt)))
    return result({ ...input, anchorSigners: trust.historicalSigners.map((signer) => ({ ...signer, active: true })) }, 'ANCHOR_CHAIN_INVALID', ['anchor_signed_outside_registered_key_validity_interval']);
  return reconcileRecoveryWitnessSegmentedArchive({ ...input, anchorSigners: trust.historicalSigners.map((signer) => ({ ...signer, active: true })) });
}