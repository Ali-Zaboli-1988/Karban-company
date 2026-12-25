import type { Pool, PoolClient, QueryResultRow } from 'pg';
import { hashRecoveryWitnessLifecycleEvent, evaluateRecoveryWitnessLifecycleGovernance,
  type RecoveryWitnessLifecycleEvent, type RecoveryWitnessLifecycleGovernanceInput } from './deletion-governance-recovery-witness-lifecycle-governance.js';
import type { RecoveryWitnessLifecycleGovernanceDecision } from './deletion-governance-recovery-witness-lifecycle-governance.js';

const GENESIS = '0'.repeat(64);

export class RecoveryWitnessLifecycleLedgerNotReadyError extends Error {
  constructor(readonly reasons: string[]) { super(`Witness lifecycle ledger is not safe to write: ${reasons.join(', ')}`); this.name = 'RecoveryWitnessLifecycleLedgerNotReadyError'; }
}
export class RecoveryWitnessLifecycleLedgerConflictError extends Error {
  constructor(readonly reasons: string[]) { super(`Witness lifecycle ledger conflict: ${reasons.join(', ')}`); this.name = 'RecoveryWitnessLifecycleLedgerConflictError'; }
}
export class RecoveryWitnessLifecycleLedgerRejectedError extends Error {
  constructor(readonly decision: RecoveryWitnessLifecycleGovernanceDecision) { super(`Witness lifecycle batch rejected: ${decision.errors.join(', ')}`); this.name = 'RecoveryWitnessLifecycleLedgerRejectedError'; }
}
export class RecoveryWitnessLifecycleLedgerCommitOutcomeUnknownError extends Error {
  constructor(readonly authorityId: string, readonly firstGeneration: number, readonly lastGeneration: number,
    readonly firstEventId: string, readonly lastEventId: string, readonly finalEventHash: string, options?: ErrorOptions) {
    super('Witness lifecycle ledger COMMIT outcome is unknown; reconcile against the authoritative primary before retry.', options);
    this.name = 'RecoveryWitnessLifecycleLedgerCommitOutcomeUnknownError';
  }
}

export interface RecoveryWitnessLifecycleLedgerHead { authorityId: string; generation: number; eventId: string; eventHash: string }
export type RecoveryWitnessLifecycleLedgerReconciliation =
  | { status: 'APPLIED'; head: RecoveryWitnessLifecycleLedgerHead }
  | { status: 'NOT_APPLIED'; head: RecoveryWitnessLifecycleLedgerHead | null }
  | { status: 'CONFLICT'; head: RecoveryWitnessLifecycleLedgerHead | null };

interface DurabilityRow extends QueryResultRow {
  in_recovery: boolean; wal_level: string; archive_mode: string; archive_command_configured: boolean;
  synchronous_commit: string; synchronous_standby_names: string; synchronous_streaming_standby_count: string;
}
interface HeadRow extends QueryResultRow { authority_id: string; generation: string; event_id: string; event_hash: string }
interface EventRow extends QueryResultRow {
  event_id: string; generation: string; event_hash: string; previous_event_hash: string; event_payload: RecoveryWitnessLifecycleEvent;
}
function mapHead(row?: HeadRow): RecoveryWitnessLifecycleLedgerHead | null {
  if (!row) return null;
  const generation = Number(row.generation);
  if (!Number.isSafeInteger(generation) || generation < 1) throw new Error('Persisted witness lifecycle head generation is malformed.');
  return { authorityId: row.authority_id, generation, eventId: row.event_id, eventHash: row.event_hash };
}
async function readHead(client: PoolClient, authorityId: string): Promise<RecoveryWitnessLifecycleLedgerHead | null> {
  const result = await client.query<HeadRow>(`SELECT authority_id, generation::text, event_id::text, event_hash
    FROM recovery_witness_lifecycle_heads WHERE authority_id = $1`, [authorityId]);
  return mapHead(result.rows[0]);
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
    if (row.in_recovery) reasons.push('not_authoritative_primary');
    if (!['replica', 'logical'].includes(row.wal_level)) reasons.push('wal_level_not_replication_capable');
    if (row.archive_mode === 'off' || !row.archive_command_configured) reasons.push('wal_archive_not_configured');
    if (row.synchronous_commit !== 'remote_apply') reasons.push('remote_apply_not_effective');
    if (!row.synchronous_standby_names?.trim() || Number(row.synchronous_streaming_standby_count) < 1)
      reasons.push('synchronous_streaming_standby_not_proven');
  }
  if (reasons.length) throw new RecoveryWitnessLifecycleLedgerNotReadyError(reasons);
}

/** Durable append-only ledger. Caller-supplied governance inputs are verified before any DB connection is acquired. */
export class RecoveryWitnessLifecyclePostgresLedger {
  constructor(private readonly pool: Pool) {}

  async appendVerifiedBatch(input: RecoveryWitnessLifecycleGovernanceInput): Promise<{
    status: 'ADVANCED' | 'IDEMPOTENT_REPLAY'; head: RecoveryWitnessLifecycleLedgerHead;
    decision: RecoveryWitnessLifecycleGovernanceDecision;
  }> {
    const decision = evaluateRecoveryWitnessLifecycleGovernance(input);
    if (decision.status !== 'ACCEPTED' || !decision.registry) throw new RecoveryWitnessLifecycleLedgerRejectedError(decision);
    const events = input.events;
    const hashes = events.map(hashRecoveryWitnessLifecycleEvent);
    const authorityId = input.authority.authorityId;
    const finalEvent = events[events.length - 1];
    const finalHash = hashes[hashes.length - 1];
    if (!finalEvent || !finalHash) throw new RecoveryWitnessLifecycleLedgerConflictError(['empty_verified_batch']);

    const client = await this.pool.connect();
    let open = false; let commitAttempted = false; let destroy = false;
    try {
      try { await client.query('BEGIN'); open = true; }
      catch (error) { destroy = true; throw error; }
      await assertDurability(client);
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('recovery-witness-lifecycle:' || $1, 0))", [authorityId]);
      const head = await readHead(client, authorityId);
      const currentGeneration = head?.generation ?? 0;
      const currentHash = head?.eventHash ?? GENESIS;

      // Exact whole-batch retries are accepted only when every persisted row and the current head match.
      if (currentGeneration === decision.generation && currentHash === decision.headHash) {
        const ids = events.map((event) => event.eventId);
        const persisted = await client.query<EventRow>(`SELECT event_id::text, generation::text, event_hash,
          previous_event_hash, event_payload FROM recovery_witness_lifecycle_events
          WHERE authority_id = $1 AND event_id = ANY($2::uuid[]) ORDER BY generation ASC`, [authorityId, ids]);
        const exact = persisted.rows.length === events.length && persisted.rows.every((row, index) =>
          row.event_id === events[index].eventId && Number(row.generation) === events[index].generation
          && row.event_hash === hashes[index] && row.previous_event_hash === events[index].previousEventHash
          && hashRecoveryWitnessLifecycleEvent(row.event_payload) === hashes[index]);
        if (exact) {
          await client.query('COMMIT'); open = false;
          return { status: 'IDEMPOTENT_REPLAY', head: head!, decision };
        }
        throw new RecoveryWitnessLifecycleLedgerConflictError(['persisted_batch_or_head_mismatch']);
      }

      if (currentGeneration !== input.expectedGeneration || currentHash !== input.expectedHeadHash.toLowerCase())
        throw new RecoveryWitnessLifecycleLedgerConflictError(['expected_head_compare_and_swap_failed']);

      let expectedGeneration = currentGeneration;
      let expectedHash = currentHash;
      for (let index = 0; index < events.length; index += 1) {
        const event = events[index]; const eventHash = hashes[index];
        const result = await client.query<{ append_status: string }>(`SELECT append_recovery_witness_lifecycle_event(
          $1::uuid, $2::varchar, $3::bigint, $4::varchar, $5::varchar, $6::varchar, $7::varchar,
          $8::jsonb, $9::timestamptz, $10::bigint, $11::varchar) AS append_status`,
        [event.eventId, event.authorityId, event.generation, event.witnessId, event.action,
          event.previousEventHash.toLowerCase(), eventHash, JSON.stringify(event), event.occurredAt,
          expectedGeneration, expectedHash]);
        if (result.rows[0]?.append_status !== 'ADVANCED')
          throw new RecoveryWitnessLifecycleLedgerConflictError(['unexpected_single_event_replay_inside_batch']);
        expectedGeneration = event.generation; expectedHash = eventHash;
      }
      commitAttempted = true;
      try { await client.query('COMMIT'); open = false; }
      catch (error) {
        destroy = true;
        throw new RecoveryWitnessLifecycleLedgerCommitOutcomeUnknownError(authorityId, events[0].generation,
          finalEvent.generation, events[0].eventId, finalEvent.eventId, finalHash, { cause: error });
      }
      return { status: 'ADVANCED', head: { authorityId, generation: expectedGeneration, eventId: finalEvent.eventId, eventHash: expectedHash }, decision };
    } catch (error) {
      if (open && !commitAttempted) {
        try { await client.query('ROLLBACK'); open = false; } catch { destroy = true; }
      }
      throw error;
    } finally { client.release(destroy); }
  }

  /** Read-only reconciliation after a lost COMMIT acknowledgement; no write retry is attempted. */
  async reconcileAmbiguousCommit(error: RecoveryWitnessLifecycleLedgerCommitOutcomeUnknownError): Promise<RecoveryWitnessLifecycleLedgerReconciliation> {
    const client = await this.pool.connect(); let destroy = false;
    try {
      const role = await client.query<{ in_recovery: boolean }>('SELECT pg_is_in_recovery() AS in_recovery');
      if (role.rows[0]?.in_recovery !== false) throw new RecoveryWitnessLifecycleLedgerNotReadyError(['reconciliation_endpoint_not_primary']);
      const head = await readHead(client, error.authorityId);
      const rows = await client.query<EventRow>(`SELECT event_id::text, generation::text, event_hash,
        previous_event_hash, event_payload FROM recovery_witness_lifecycle_events
        WHERE authority_id = $1 AND generation BETWEEN $2 AND $3 ORDER BY generation ASC`,
      [error.authorityId, error.firstGeneration, error.lastGeneration]);
      const exact = rows.rows.length === error.lastGeneration - error.firstGeneration + 1
        && rows.rows[0]?.event_id === error.firstEventId && rows.rows[rows.rows.length - 1]?.event_id === error.lastEventId
        && rows.rows[rows.rows.length - 1]?.event_hash === error.finalEventHash;
      if (exact && head?.generation === error.lastGeneration && head.eventId === error.lastEventId && head.eventHash === error.finalEventHash)
        return { status: 'APPLIED', head };
      if (rows.rows.length === 0 && (!head || head.generation < error.firstGeneration)) return { status: 'NOT_APPLIED', head };
      return { status: 'CONFLICT', head };
    } catch (error) { destroy = true; throw error; }
    finally { client.release(destroy); }
  }
}