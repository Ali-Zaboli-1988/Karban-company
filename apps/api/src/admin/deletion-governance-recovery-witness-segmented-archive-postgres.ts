import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient, QueryResultRow } from 'pg';
import { hashRecoveryWitnessLedgerRegistrySnapshot, hashRecoveryWitnessLedgerSegmentCheckpoint, hashRecoveryWitnessLedgerSegmentEvents,
  verifyRecoveryWitnessLedgerSegmentCheckpointSignature, type RecoveryWitnessLedgerSegment } from './deletion-governance-recovery-witness-ledger-segmented-checkpoints.js';
import { createSignedRecoveryWitnessSegmentAnchor,
  verifySignedRecoveryWitnessSegmentAnchor, type SignedRecoveryWitnessSegmentAnchor } from './deletion-governance-recovery-witness-independent-anchor.js';
import { evaluateRecoveryWitnessLifecycleGovernance, hashRecoveryWitnessLifecycleEvent,
  type RecoveryWitnessLifecycleApproval } from './deletion-governance-recovery-witness-lifecycle-governance.js';
import type { RecoveryAuthorityContract } from './deletion-governance-recovery-authority-contract.js';
import { recoveryWitnessPublicKeyFingerprint } from './deletion-governance-recovery-witness-registry.js';

const ZERO = '0'.repeat(64);
const HASH = /^[a-f0-9]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export interface RecoveryWitnessArchiveTrustedSigner { keyId: string; publicKeyPem: string; active: boolean }
export interface RecoveryWitnessSegmentedArchiveOptions {
  archivePool: Pool; independentAnchorPool: Pool; authority: RecoveryAuthorityContract; minimumApprovals: number;
  checkpointSigners: readonly RecoveryWitnessArchiveTrustedSigner[];
  anchorSigner: { keyId: string; publicKeyPem: string; privateKeyPem: string; active: boolean };
  now: () => string;
}
export interface RecoveryWitnessSegmentedArchiveHead {
  authorityId: string; segmentIndex: number; generation: number; checkpointId: string; checkpointHash: string;
}
export class RecoveryWitnessSegmentedArchiveNotReadyError extends Error {
  constructor(readonly reasons: string[]) { super(`Segmented recovery archive is not ready: ${reasons.join(', ')}`); this.name = 'RecoveryWitnessSegmentedArchiveNotReadyError'; }
}
export class RecoveryWitnessSegmentedArchiveConflictError extends Error {
  constructor(readonly reasons: string[]) { super(`Segmented recovery archive conflict: ${reasons.join(', ')}`); this.name = 'RecoveryWitnessSegmentedArchiveConflictError'; }
}
export class RecoveryWitnessSegmentedArchiveCommitUnknownError extends Error {
  constructor(readonly authorityId: string, readonly checkpointId: string, readonly checkpointHash: string, options?: ErrorOptions) {
    super('Archive COMMIT outcome is unknown; reconcile against the archive primary before continuing.', options);
    this.name = 'RecoveryWitnessSegmentedArchiveCommitUnknownError';
  }
}
export class RecoveryWitnessIndependentAnchorCommitUnknownError extends Error {
  constructor(readonly anchor: SignedRecoveryWitnessSegmentAnchor, options?: ErrorOptions) {
    super('Independent anchor COMMIT outcome is unknown; reconcile against the anchor primary before retrying.', options);
    this.name = 'RecoveryWitnessIndependentAnchorCommitUnknownError';
  }
}
interface IdentityRow extends QueryResultRow { database_name: string; server_address: string | null; server_port: number }
interface DurabilityRow extends QueryResultRow {
  in_recovery: boolean; wal_level: string; archive_mode: string; archive_command_configured: boolean;
  synchronous_commit: string; synchronous_standby_names: string; synchronous_streaming_standby_count: string;
}
interface ArchiveHeadRow extends QueryResultRow { segment_index: string; generation: string; checkpoint_id: string; checkpoint_hash: string }
interface AnchorHeadRow extends QueryResultRow {
  segment_count: string; generation: string; anchor_id: string; anchor_hash: string;
  head_event_hash: string; head_checkpoint_hash: string; checkpoint_id: string;
  previous_anchor_hash: string; key_id: string; issued_at: string; signature_base64: string;
}
function mapArchiveHead(authorityId: string, row?: ArchiveHeadRow): RecoveryWitnessSegmentedArchiveHead | null {
  if (!row) return null;
  const segmentIndex = Number(row.segment_index); const generation = Number(row.generation);
  if (!Number.isSafeInteger(segmentIndex) || segmentIndex < 0 || !Number.isSafeInteger(generation) || generation < 1)
    throw new RecoveryWitnessSegmentedArchiveNotReadyError(['persisted_archive_head_malformed']);
  return { authorityId, segmentIndex, generation, checkpointId: row.checkpoint_id, checkpointHash: row.checkpoint_hash };
}
async function identity(client: PoolClient): Promise<string> {
  const result = await client.query<IdentityRow>(`SELECT current_database() AS database_name,
    inet_server_addr()::text AS server_address, inet_server_port() AS server_port`);
  const row = result.rows[0];
  if (!row?.database_name || !row.server_address || !Number.isSafeInteger(Number(row.server_port)))
    throw new RecoveryWitnessSegmentedArchiveNotReadyError(['postgres_endpoint_identity_unavailable']);
  return `${row.server_address}:${row.server_port}`;
}
async function assertDurability(client: PoolClient): Promise<void> {
  await client.query("SET LOCAL synchronous_commit = 'remote_apply'");
  const result = await client.query<DurabilityRow>(`SELECT pg_is_in_recovery() AS in_recovery,
    current_setting('wal_level') AS wal_level, current_setting('archive_mode') AS archive_mode,
    (current_setting('archive_command') <> '') AS archive_command_configured,
    current_setting('synchronous_commit') AS synchronous_commit,
    current_setting('synchronous_standby_names') AS synchronous_standby_names,
    (SELECT count(*)::text FROM pg_stat_replication WHERE state = 'streaming' AND sync_state = 'sync') AS synchronous_streaming_standby_count`);
  const row = result.rows[0]; const reasons: string[] = [];
  if (!row) reasons.push('durability_probe_missing');
  else {
    if (row.in_recovery) reasons.push('endpoint_not_primary');
    if (!['replica', 'logical'].includes(row.wal_level)) reasons.push('wal_level_not_replication_capable');
    if (row.archive_mode === 'off' || !row.archive_command_configured) reasons.push('wal_archive_not_configured');
    if (row.synchronous_commit !== 'remote_apply') reasons.push('remote_apply_not_effective');
    if (!row.synchronous_standby_names?.trim() || Number(row.synchronous_streaming_standby_count) < 1)
      reasons.push('synchronous_streaming_standby_not_proven');
  }
  if (reasons.length) throw new RecoveryWitnessSegmentedArchiveNotReadyError(reasons);
}
async function beginDurable(client: PoolClient): Promise<void> {
  await client.query('BEGIN'); await assertDurability(client);
}

/** Writes the signed checkpoint to one PostgreSQL endpoint, then its signed terminal anchor to a distinct endpoint. */
export class RecoveryWitnessSegmentedArchivePostgres {
  constructor(private readonly options: RecoveryWitnessSegmentedArchiveOptions) {}

  async persistSegment(segment: RecoveryWitnessLedgerSegment): Promise<{
    archiveStatus: 'ADVANCED' | 'IDEMPOTENT_REPLAY'; anchorStatus: 'ADVANCED' | 'IDEMPOTENT_REPLAY';
    archiveHead: RecoveryWitnessSegmentedArchiveHead; anchor: SignedRecoveryWitnessSegmentAnchor;
  }> {
    const checkpoint = segment.checkpoint; const events = segment.events;
    if (!checkpoint || !UUID.test(checkpoint.checkpointId) || !checkpoint.authorityId.trim()
      || !Number.isSafeInteger(checkpoint.segmentIndex) || checkpoint.segmentIndex < 0
      || !Number.isSafeInteger(checkpoint.startGeneration) || checkpoint.startGeneration < 1
      || !Number.isSafeInteger(checkpoint.endGeneration) || checkpoint.endGeneration < checkpoint.startGeneration
      || !HASH.test(checkpoint.parentEventHash) || !HASH.test(checkpoint.previousCheckpointHash)
      || !HASH.test(checkpoint.segmentHash) || !HASH.test(checkpoint.startRegistryHash) || !HASH.test(checkpoint.endRegistryHash)
      || !Number.isFinite(Date.parse(checkpoint.createdAt))
      || !Array.isArray(events) || events.length < 1 || events.length > 256
      || checkpoint.eventCount !== events.length || checkpoint.startGeneration + events.length - 1 !== checkpoint.endGeneration
      || checkpoint.firstEventId !== events[0]?.eventId || checkpoint.lastEventId !== events[events.length - 1]?.eventId
      || Date.parse(checkpoint.createdAt) < Date.parse(events[events.length - 1]?.occurredAt ?? '')
      || checkpoint.segmentHash !== hashRecoveryWitnessLedgerSegmentEvents(events)
      || segment.startRegistry?.authorityId !== checkpoint.authorityId
      || checkpoint.startRegistryHash !== hashRecoveryWitnessLedgerRegistrySnapshot(segment.startRegistry)
      || events.some((row, index) => !row.eventPayload || row.authorityId !== checkpoint.authorityId
        || row.generation !== checkpoint.startGeneration + index || row.eventId !== row.eventPayload.eventId
        || row.witnessId !== row.eventPayload.witnessId || row.action !== row.eventPayload.action
        || row.occurredAt !== row.eventPayload.occurredAt
        || row.eventPayload.authorityId !== checkpoint.authorityId
        || row.eventPayload.generation !== row.generation
        || row.eventPayload.previousEventHash !== row.previousEventHash
        || (index === 0 ? row.previousEventHash !== checkpoint.parentEventHash
          : row.previousEventHash !== events[index - 1].eventHash)
        || hashRecoveryWitnessLifecycleEvent(row.eventPayload) !== row.eventHash))
      throw new RecoveryWitnessSegmentedArchiveConflictError(['segment_payload_does_not_match_checkpoint']);
    const trustedKeyIds = new Set<string>(); const trustedFingerprints = new Set<string>();
    for (const trusted of this.options.checkpointSigners) {
      try {
        const fingerprint = recoveryWitnessPublicKeyFingerprint(trusted.publicKeyPem);
        if (!trusted.active || !trusted.keyId.trim() || trustedKeyIds.has(trusted.keyId) || trustedFingerprints.has(fingerprint))
          throw new RecoveryWitnessSegmentedArchiveConflictError(['trusted_checkpoint_signer_set_duplicate_or_inactive']);
        trustedKeyIds.add(trusted.keyId); trustedFingerprints.add(fingerprint);
      } catch (error) {
        if (error instanceof RecoveryWitnessSegmentedArchiveConflictError) throw error;
        throw new RecoveryWitnessSegmentedArchiveConflictError(['trusted_checkpoint_signer_key_invalid']);
      }
    }
    const checkpointSigner = this.options.checkpointSigners.find((item) => item.keyId === checkpoint.keyId && item.active);
    if (!this.options.authority.active || this.options.authority.authorityId !== checkpoint.authorityId
      || !this.options.authority.allowedSignerKeyIds.includes(checkpoint.keyId)
      || !checkpointSigner || !verifyRecoveryWitnessLedgerSegmentCheckpointSignature(checkpoint, checkpointSigner.publicKeyPem))
      throw new RecoveryWitnessSegmentedArchiveConflictError(['checkpoint_signer_or_signature_invalid']);
    const approvalFingerprints = new Set<string>();
    for (const event of events) for (const approval of event.eventPayload.approvals) {
      const signer = this.options.checkpointSigners.find((item) => item.keyId === approval.signerKeyId && item.active);
      if (!signer) throw new RecoveryWitnessSegmentedArchiveConflictError(['event_approval_signer_missing_from_trusted_key_set']);
      approvalFingerprints.add(recoveryWitnessPublicKeyFingerprint(signer.publicKeyPem));
    }
    const checkpointFingerprint = recoveryWitnessPublicKeyFingerprint(checkpointSigner.publicKeyPem);
    if (approvalFingerprints.has(checkpointFingerprint)
      || events.some((row) => row.eventPayload.approvals.some((approval: RecoveryWitnessLifecycleApproval) => approval.signerKeyId === checkpoint.keyId)))
      throw new RecoveryWitnessSegmentedArchiveConflictError(['checkpoint_signer_not_independent_of_event_approvers']);
    const governance = evaluateRecoveryWitnessLifecycleGovernance({ authority: this.options.authority,
      registry: segment.startRegistry, events: events.map((row) => row.eventPayload),
      trustedSigners: this.options.checkpointSigners, expectedGeneration: checkpoint.startGeneration - 1,
      expectedHeadHash: checkpoint.parentEventHash, minimumApprovals: this.options.minimumApprovals,
      now: events[events.length - 1].occurredAt });
    if (governance.status !== 'ACCEPTED' || !governance.registry
      || governance.generation !== checkpoint.endGeneration
      || governance.headHash !== events[events.length - 1].eventHash
      || hashRecoveryWitnessLedgerRegistrySnapshot(governance.registry) !== checkpoint.endRegistryHash)
      throw new RecoveryWitnessSegmentedArchiveConflictError(['segment_governance_or_end_registry_verification_failed']);

    const anchorSigner = this.options.anchorSigner;
    if (!anchorSigner.active || !anchorSigner.keyId.trim()) throw new RecoveryWitnessSegmentedArchiveNotReadyError(['independent_anchor_signer_inactive']);
    const anchorFingerprint = recoveryWitnessPublicKeyFingerprint(anchorSigner.publicKeyPem);
    if (anchorSigner.keyId === checkpoint.keyId || events.some((row) => row.eventPayload.approvals.some((approval: RecoveryWitnessLifecycleApproval) => approval.signerKeyId === anchorSigner.keyId))
      || anchorFingerprint === checkpointFingerprint || approvalFingerprints.has(anchorFingerprint))
      throw new RecoveryWitnessSegmentedArchiveNotReadyError(['anchor_signer_must_be_independent_of_checkpoint_and_approval_signers']);
    const anchorIssuedAt = Date.parse(this.options.now());
    if (!Number.isFinite(anchorIssuedAt) || anchorIssuedAt < Date.parse(checkpoint.createdAt))
      throw new RecoveryWitnessSegmentedArchiveNotReadyError(['anchor_timestamp_invalid_or_before_checkpoint']);

    const archiveClient = await this.options.archivePool.connect();
    let anchorClient: PoolClient;
    try { anchorClient = await this.options.independentAnchorPool.connect(); }
    catch (error) { archiveClient.release(true); throw error; }
    let archiveDestroy = false; let anchorDestroy = false;
    try {
      const [archiveIdentity, anchorIdentity] = await Promise.all([identity(archiveClient), identity(anchorClient)]);
      if (archiveIdentity === anchorIdentity) throw new RecoveryWitnessSegmentedArchiveNotReadyError(['archive_and_anchor_must_use_distinct_postgres_endpoints']);
      const checkpointHash = hashRecoveryWitnessLedgerSegmentCheckpoint(checkpoint);
      let archiveStatus: 'ADVANCED' | 'IDEMPOTENT_REPLAY'; let archiveHead: RecoveryWitnessSegmentedArchiveHead;
      let archiveCommitAttempted = false;
      try {
        await beginDurable(archiveClient);
        await archiveClient.query("SELECT pg_advisory_xact_lock(hashtextextended('recovery-witness-segment-archive:' || $1, 0))", [checkpoint.authorityId]);
        const headResult = await archiveClient.query<ArchiveHeadRow>(`SELECT segment_index::text, generation::text,
          checkpoint_id::text, checkpoint_hash FROM recovery_witness_segment_checkpoint_heads WHERE authority_id = $1`, [checkpoint.authorityId]);
        const current = mapArchiveHead(checkpoint.authorityId, headResult.rows[0]);
        const expectedIndex = current?.segmentIndex ?? -1; const expectedGeneration = current?.generation ?? 0;
        const expectedHash = current?.checkpointHash ?? ZERO;
        const exactArchiveReplay = current?.segmentIndex === checkpoint.segmentIndex
          && current.generation === checkpoint.endGeneration && current.checkpointId === checkpoint.checkpointId
          && current.checkpointHash === checkpointHash;
        if (!exactArchiveReplay && (checkpoint.segmentIndex !== expectedIndex + 1
          || checkpoint.startGeneration !== expectedGeneration + 1 || checkpoint.previousCheckpointHash !== expectedHash))
          throw new RecoveryWitnessSegmentedArchiveConflictError(['archive_checkpoint_compare_and_swap_failed']);
        const append = await archiveClient.query<{ append_status: string }>(`SELECT append_recovery_witness_segment_checkpoint(
          $1::uuid,$2::varchar,$3::bigint,$4::bigint,$5::bigint,$6::integer,$7::varchar,$8::varchar,
          $9::varchar,$10::varchar,$11::varchar,$12::varchar,$13::jsonb,$14::jsonb,$15::timestamptz,
          $16::bigint,$17::bigint,$18::varchar) AS append_status`, [checkpoint.checkpointId, checkpoint.authorityId,
          checkpoint.segmentIndex, checkpoint.startGeneration, checkpoint.endGeneration, checkpoint.eventCount,
          checkpoint.parentEventHash, checkpoint.segmentHash, checkpoint.startRegistryHash, checkpoint.endRegistryHash,
          checkpoint.previousCheckpointHash, checkpointHash, JSON.stringify(checkpoint), JSON.stringify(segment.startRegistry),
          checkpoint.createdAt, expectedIndex, expectedGeneration, expectedHash]);
        archiveStatus = append.rows[0]?.append_status as 'ADVANCED' | 'IDEMPOTENT_REPLAY';
        if (!['ADVANCED', 'IDEMPOTENT_REPLAY'].includes(archiveStatus)) throw new RecoveryWitnessSegmentedArchiveConflictError(['archive_append_status_invalid']);
        archiveCommitAttempted = true;
        try { await archiveClient.query('COMMIT'); }
        catch (error) { archiveDestroy = true; throw new RecoveryWitnessSegmentedArchiveCommitUnknownError(
          checkpoint.authorityId, checkpoint.checkpointId, checkpointHash, { cause: error }); }
        archiveHead = { authorityId: checkpoint.authorityId, segmentIndex: checkpoint.segmentIndex,
          generation: checkpoint.endGeneration, checkpointId: checkpoint.checkpointId, checkpointHash };
      } catch (error) {
        if (!archiveCommitAttempted) { try { await archiveClient.query('ROLLBACK'); } catch { archiveDestroy = true; } }
        throw error;
      }

      try {
        await beginDurable(anchorClient);
        await anchorClient.query("SELECT pg_advisory_xact_lock(hashtextextended('recovery-witness-segment-anchor:' || $1, 0))", [checkpoint.authorityId]);
        const headResult = await anchorClient.query<AnchorHeadRow>(`SELECT h.segment_count::text, h.generation::text,
          h.anchor_id::text, h.anchor_hash, a.head_event_hash, a.head_checkpoint_hash, a.checkpoint_id::text,
          a.previous_anchor_hash, a.key_id, a.issued_at::text, a.signature_base64
          FROM recovery_witness_segment_independent_anchor_heads h
          JOIN recovery_witness_segment_independent_anchors a ON a.anchor_id = h.anchor_id
          WHERE h.authority_id = $1`, [checkpoint.authorityId]);
        const current = headResult.rows[0]; const expectedCount = current ? Number(current.segment_count) : 0;
        const expectedGeneration = current ? Number(current.generation) : 0;
        const expectedAnchorHash = current?.anchor_hash ?? ZERO;
        if (current && expectedCount === checkpoint.segmentIndex + 1 && expectedGeneration === checkpoint.endGeneration
          && current.head_event_hash === events[events.length - 1].eventHash
          && current.head_checkpoint_hash === checkpointHash && current.checkpoint_id === checkpoint.checkpointId) {
          const existingAnchor: SignedRecoveryWitnessSegmentAnchor = { version: 1, anchorId: current.anchor_id,
            authorityId: checkpoint.authorityId, segmentCount: expectedCount, generation: expectedGeneration,
            headEventHash: current.head_event_hash, headCheckpointHash: current.head_checkpoint_hash,
            checkpointId: current.checkpoint_id, previousAnchorHash: current.previous_anchor_hash,
            issuedAt: current.issued_at, keyId: current.key_id, signatureBase64: current.signature_base64, anchorHash: current.anchor_hash };
          if (!verifySignedRecoveryWitnessSegmentAnchor(existingAnchor, anchorSigner.publicKeyPem))
            throw new RecoveryWitnessSegmentedArchiveConflictError(['persisted_anchor_signature_invalid']);
          try { await anchorClient.query('COMMIT'); }
          catch (error) { anchorDestroy = true; throw new RecoveryWitnessIndependentAnchorCommitUnknownError(existingAnchor, { cause: error }); }
          return { archiveStatus, anchorStatus: 'IDEMPOTENT_REPLAY', archiveHead, anchor: existingAnchor };
        }
        if (expectedCount !== checkpoint.segmentIndex || expectedGeneration !== checkpoint.startGeneration - 1
          || (current && (current.head_event_hash !== checkpoint.parentEventHash
            || current.head_checkpoint_hash !== checkpoint.previousCheckpointHash)))
          throw new RecoveryWitnessSegmentedArchiveConflictError(['independent_anchor_predecessor_mismatch']);
        const anchor = createSignedRecoveryWitnessSegmentAnchor({ anchorId: randomUUID(), authorityId: checkpoint.authorityId,
          segmentCount: checkpoint.segmentIndex + 1, generation: checkpoint.endGeneration,
          headEventHash: events[events.length - 1].eventHash, headCheckpointHash: checkpointHash,
          checkpointId: checkpoint.checkpointId, previousAnchorHash: expectedAnchorHash,
          issuedAt: new Date(anchorIssuedAt).toISOString(), keyId: anchorSigner.keyId, privateKeyPem: anchorSigner.privateKeyPem });
        if (!verifySignedRecoveryWitnessSegmentAnchor(anchor, anchorSigner.publicKeyPem))
          throw new RecoveryWitnessSegmentedArchiveNotReadyError(['self_verification_of_anchor_signature_failed']);
        const append = await anchorClient.query<{ append_status: string }>(`SELECT append_recovery_witness_segment_independent_anchor(
          $1::uuid,$2::varchar,$3::bigint,$4::bigint,$5::varchar,$6::varchar,$7::uuid,$8::varchar,$9::varchar,
          $10::varchar,$11::timestamptz,$12::text,$13::bigint,$14::bigint,$15::varchar) AS append_status`,
        [anchor.anchorId, anchor.authorityId, anchor.segmentCount, anchor.generation, anchor.headEventHash,
          anchor.headCheckpointHash, anchor.checkpointId, anchor.previousAnchorHash, anchor.anchorHash,
          anchor.keyId, anchor.issuedAt, anchor.signatureBase64, expectedCount, expectedGeneration, expectedAnchorHash]);
        const anchorStatus = append.rows[0]?.append_status as 'ADVANCED' | 'IDEMPOTENT_REPLAY';
        if (!['ADVANCED', 'IDEMPOTENT_REPLAY'].includes(anchorStatus)) throw new RecoveryWitnessSegmentedArchiveConflictError(['anchor_append_status_invalid']);
        try { await anchorClient.query('COMMIT'); }
        catch (error) { anchorDestroy = true; throw new RecoveryWitnessIndependentAnchorCommitUnknownError(anchor, { cause: error }); }
        return { archiveStatus, anchorStatus, archiveHead, anchor };
      } catch (error) {
        if (!(error instanceof RecoveryWitnessIndependentAnchorCommitUnknownError)) {
          try { await anchorClient.query('ROLLBACK'); } catch { anchorDestroy = true; }
        }
        throw error;
      }
    } finally {
      archiveClient.release(archiveDestroy); anchorClient.release(anchorDestroy);
    }
  }

  async reconcileArchiveCommit(error: RecoveryWitnessSegmentedArchiveCommitUnknownError): Promise<'APPLIED' | 'NOT_APPLIED' | 'CONFLICT'> {
    const client = await this.options.archivePool.connect(); let destroy = false;
    try {
      const role = await client.query<{ in_recovery: boolean }>('SELECT pg_is_in_recovery() AS in_recovery');
      if (role.rows[0]?.in_recovery !== false) throw new RecoveryWitnessSegmentedArchiveNotReadyError(['archive_reconciliation_endpoint_not_primary']);
      const result = await client.query<{ checkpoint_id: string; checkpoint_hash: string; checkpoint_payload: import('./deletion-governance-recovery-witness-ledger-segmented-checkpoints.js').RecoveryWitnessLedgerSegmentCheckpoint }>(`SELECT checkpoint_id::text,
        checkpoint_hash, checkpoint_payload FROM recovery_witness_segment_checkpoints WHERE authority_id = $1 AND checkpoint_id = $2`,
      [error.authorityId, error.checkpointId]);
      if (result.rows.length === 1 && result.rows[0].checkpoint_hash === error.checkpointHash
        && hashRecoveryWitnessLedgerSegmentCheckpoint(result.rows[0].checkpoint_payload) === error.checkpointHash) return 'APPLIED';
      const head = await client.query<{ generation: string; checkpoint_hash: string }>(`SELECT generation::text, checkpoint_hash
        FROM recovery_witness_segment_checkpoint_heads WHERE authority_id = $1`, [error.authorityId]);
      if (!result.rows.length && (!head.rows[0] || head.rows[0].checkpoint_hash !== error.checkpointHash)) return 'NOT_APPLIED';
      return 'CONFLICT';
    } catch (caught) { destroy = true; throw caught; }
    finally { client.release(destroy); }
  }

  async reconcileAnchorCommit(error: RecoveryWitnessIndependentAnchorCommitUnknownError): Promise<'APPLIED' | 'NOT_APPLIED' | 'CONFLICT'> {
    const client = await this.options.independentAnchorPool.connect(); let destroy = false;
    try {
      const role = await client.query<{ in_recovery: boolean }>('SELECT pg_is_in_recovery() AS in_recovery');
      if (role.rows[0]?.in_recovery !== false) throw new RecoveryWitnessSegmentedArchiveNotReadyError(['anchor_reconciliation_endpoint_not_primary']);
      const result = await client.query<{ anchor_hash: string; anchor_id: string; generation: string; authority_id: string;
        segment_count: string; head_event_hash: string; head_checkpoint_hash: string; checkpoint_id: string;
        previous_anchor_hash: string; key_id: string; issued_at: string; signature_base64: string }>(`SELECT anchor_hash, anchor_id::text,
        generation::text, authority_id, segment_count::text, head_event_hash, head_checkpoint_hash, checkpoint_id::text,
        previous_anchor_hash, key_id, issued_at::text, signature_base64 FROM recovery_witness_segment_independent_anchors WHERE authority_id = $1 AND anchor_id = $2`,
      [error.anchor.authorityId, error.anchor.anchorId]);
      const row = result.rows[0];
      if (result.rows.length === 1 && row.anchor_hash === error.anchor.anchorHash && row.anchor_id === error.anchor.anchorId
        && Number(row.generation) === error.anchor.generation) {
        const persisted: SignedRecoveryWitnessSegmentAnchor = { version: 1, anchorId: row.anchor_id, authorityId: row.authority_id,
          segmentCount: Number(row.segment_count), generation: Number(row.generation), headEventHash: row.head_event_hash,
          headCheckpointHash: row.head_checkpoint_hash, checkpointId: row.checkpoint_id, previousAnchorHash: row.previous_anchor_hash,
          issuedAt: new Date(row.issued_at).toISOString(), keyId: row.key_id, signatureBase64: row.signature_base64, anchorHash: row.anchor_hash };
        if (persisted.anchorId === error.anchor.anchorId && persisted.authorityId === error.anchor.authorityId
          && persisted.segmentCount === error.anchor.segmentCount && persisted.generation === error.anchor.generation
          && persisted.headEventHash === error.anchor.headEventHash && persisted.headCheckpointHash === error.anchor.headCheckpointHash
          && persisted.checkpointId === error.anchor.checkpointId && persisted.previousAnchorHash === error.anchor.previousAnchorHash
          && persisted.keyId === error.anchor.keyId && persisted.signatureBase64 === error.anchor.signatureBase64
          && persisted.anchorHash === error.anchor.anchorHash
          && verifySignedRecoveryWitnessSegmentAnchor(persisted, this.options.anchorSigner.publicKeyPem)) return 'APPLIED';
        return 'CONFLICT';
      }
      const head = await client.query<{ generation: string; anchor_hash: string }>(`SELECT generation::text, anchor_hash
        FROM recovery_witness_segment_independent_anchor_heads WHERE authority_id = $1`, [error.anchor.authorityId]);
      if (!result.rows.length && (!head.rows[0] || Number(head.rows[0].generation) < error.anchor.generation)) return 'NOT_APPLIED';
      return 'CONFLICT';
    } catch (caught) { destroy = true; throw caught; }
    finally { client.release(destroy); }
  }
}