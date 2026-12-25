import type { Pool, PoolClient, QueryResultRow } from 'pg';
import {
  evaluateRecoveryHighWaterAdvance,
  type RecoveryHighWaterAdvanceInput,
  type RecoveryHighWaterHead,
} from './deletion-governance-recovery-high-water-authority.js';

export class RecoveryHighWaterNotReadyError extends Error {
  constructor(readonly reasons: string[]) {
    super(`PostgreSQL recovery high-water is not safe to write: ${reasons.join(', ')}`);
    this.name = 'RecoveryHighWaterNotReadyError';
  }
}

export class RecoveryHighWaterTransitionRejectedError extends Error {
  constructor(readonly reasons: string[]) {
    super(`Recovery high-water transition rejected: ${reasons.join(', ')}`);
    this.name = 'RecoveryHighWaterTransitionRejectedError';
  }
}

/** COMMIT was attempted but its acknowledgement was not received. Never retry blindly. */
export class RecoveryHighWaterCommitOutcomeUnknownError extends Error {
  constructor(
    readonly authorityId: string,
    readonly checkpointId: string,
    readonly generation: number,
    readonly checkpointHash: string,
    options?: ErrorOptions,
  ) {
    super('Recovery high-water COMMIT outcome is unknown; reconcile the checkpoint against the authoritative primary before any retry.', options);
    this.name = 'RecoveryHighWaterCommitOutcomeUnknownError';
  }
}

export type RecoveryHighWaterReconciliation =
  | { status: 'APPLIED'; head: RecoveryHighWaterHead }
  | { status: 'NOT_APPLIED'; head: RecoveryHighWaterHead | null }
  | { status: 'CONFLICT'; head: RecoveryHighWaterHead | null };

interface DurabilityRow extends QueryResultRow {
  in_recovery: boolean;
  wal_level: string;
  archive_mode: string;
  archive_command_configured: boolean;
  synchronous_commit: string;
  synchronous_standby_names: string;
  synchronous_streaming_standby_count: string;
}

interface HeadRow extends QueryResultRow {
  authority_id: string;
  generation: string;
  checkpoint_id: string;
  checkpoint_hash: string;
}

interface HistoryRow extends QueryResultRow {
  authority_id: string;
  generation: string;
  checkpoint_id: string;
  checkpoint_hash: string;
}

interface EventRow extends QueryResultRow {
  authority_id: string;
  generation: string;
  checkpoint_id: string;
  checkpoint_hash: string;
}

function mapHead(row: HeadRow | undefined): RecoveryHighWaterHead | null {
  if (!row) return null;
  const generation = Number(row.generation);
  if (!Number.isSafeInteger(generation) || generation < 1) throw new Error('PostgreSQL high-water head has an invalid generation.');
  return {
    authorityId: row.authority_id,
    generation,
    checkpointId: row.checkpoint_id,
    checkpointHash: row.checkpoint_hash,
  };
}

function assertDurability(row: DurabilityRow | undefined): void {
  const reasons: string[] = [];
  if (!row) reasons.push('durability_probe_missing');
  else {
    if (row.in_recovery) reasons.push('not_authoritative_primary');
    if (!['replica', 'logical'].includes(row.wal_level)) reasons.push('wal_level_not_replication_capable');
    if (row.archive_mode === 'off' || !row.archive_command_configured) reasons.push('wal_archive_not_proven_configured');
    if (row.synchronous_commit !== 'remote_apply') reasons.push('synchronous_commit_not_remote_apply');
    if (!row.synchronous_standby_names?.trim()) reasons.push('synchronous_standby_not_configured');
    if (Number(row.synchronous_streaming_standby_count) < 1) reasons.push('synchronous_streaming_standby_not_proven');
  }
  if (reasons.length) throw new RecoveryHighWaterNotReadyError(reasons);
}

async function assertPrimaryAndReplication(client: PoolClient): Promise<void> {
  const result = await client.query<DurabilityRow>(
    `SELECT pg_is_in_recovery() AS in_recovery,
      current_setting('wal_level') AS wal_level,
      current_setting('archive_mode') AS archive_mode,
      (current_setting('archive_command') <> '') AS archive_command_configured,
      current_setting('synchronous_commit') AS synchronous_commit,
      current_setting('synchronous_standby_names') AS synchronous_standby_names,
      (SELECT count(*)::text FROM pg_stat_replication
        WHERE state = 'streaming' AND sync_state = 'sync') AS synchronous_streaming_standby_count`,
  );
  assertDurability(result.rows[0]);
}

async function setAndVerifyRemoteApply(client: PoolClient): Promise<void> {
  await client.query("SET LOCAL synchronous_commit = 'remote_apply'");
  const result = await client.query<{ synchronous_commit: string }>(
    "SELECT current_setting('synchronous_commit') AS synchronous_commit",
  );
  if (result.rows[0]?.synchronous_commit !== 'remote_apply') {
    throw new RecoveryHighWaterNotReadyError(['transaction_remote_apply_not_effective']);
  }
}

async function readHead(client: PoolClient, authorityId: string): Promise<RecoveryHighWaterHead | null> {
  const result = await client.query<HeadRow>(
    `SELECT authority_id, generation::text, checkpoint_id::text, checkpoint_hash
     FROM recovery_high_water_heads WHERE authority_id = $1`, [authorityId],
  );
  return mapHead(result.rows[0]);
}

export class RecoveryHighWaterPostgresAdapter {
  constructor(private readonly pool: Pool) {}

  async append(input: RecoveryHighWaterAdvanceInput): Promise<{
    status: 'ADVANCED' | 'IDEMPOTENT_REPLAY';
    head: RecoveryHighWaterHead;
  }> {
    const client = await this.pool.connect();
    let transactionOpen = false;
    let commitAttempted = false;
    let destroyClient = false;
    try {
      try {
        await client.query('BEGIN');
        transactionOpen = true;
      } catch (error) {
        destroyClient = true;
        throw error;
      }
      await setAndVerifyRemoteApply(client);
      await assertPrimaryAndReplication(client);
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('recovery-high-water:' || $1, 0))",
        [input.checkpoint.authorityId],
      );

      const currentHead = await readHead(client, input.checkpoint.authorityId);
      const historyResult = await client.query<HistoryRow>(
        `SELECT authority_id, generation::text, checkpoint_id::text, checkpoint_hash
         FROM recovery_high_water_events WHERE authority_id = $1 ORDER BY generation ASC`,
        [input.checkpoint.authorityId],
      );
      const history = historyResult.rows.map((row) => ({
        authorityId: row.authority_id,
        generation: Number(row.generation),
        checkpointId: row.checkpoint_id,
        checkpointHash: row.checkpoint_hash,
      }));
      const decision = evaluateRecoveryHighWaterAdvance({
        ...input,
        currentHead,
        history,
      });
      if (decision.status === 'REJECTED' || !decision.nextHead) {
        throw new RecoveryHighWaterTransitionRejectedError(decision.errors);
      }

      const expectedGeneration = input.expectedHead.generation;
      const expectedHash = input.expectedHead.checkpointHash;
      const checkpoint = input.checkpoint;
      const result = await client.query<{ append_status: string }>(
        `SELECT append_recovery_high_water_event(
          $1::varchar, $2::bigint, $3::varchar, $4::bigint, $5::uuid,
          $6::varchar, $7::varchar, $8::varchar, $9::varchar, $10::timestamptz
        ) AS append_status`,
        [checkpoint.authorityId, expectedGeneration, expectedHash, checkpoint.generation,
          checkpoint.checkpointId, checkpoint.parentHash, decision.checkpointHash,
          checkpoint.ledgerHash, checkpoint.keyId, checkpoint.createdAt],
      );
      const appendStatus = result.rows[0]?.append_status;
      if (appendStatus !== 'ADVANCED' && appendStatus !== 'IDEMPOTENT_REPLAY') {
        throw new Error('PostgreSQL high-water append function returned an unknown status.');
      }

      commitAttempted = true;
      try {
        await client.query('COMMIT');
        transactionOpen = false;
      } catch (error) {
        destroyClient = true;
        throw new RecoveryHighWaterCommitOutcomeUnknownError(
          checkpoint.authorityId, checkpoint.checkpointId, checkpoint.generation,
          decision.checkpointHash!, { cause: error },
        );
      }
      return { status: appendStatus, head: decision.nextHead };
    } catch (error) {
      if (transactionOpen && !commitAttempted) {
        try {
          await client.query('ROLLBACK');
          transactionOpen = false;
        } catch {
          destroyClient = true;
        }
      }
      throw error;
    } finally {
      client.release(destroyClient);
    }
  }

  /** Read-only reconciliation after an ambiguous COMMIT; it never retries a write. */
  async reconcileAmbiguousCommit(error: RecoveryHighWaterCommitOutcomeUnknownError): Promise<RecoveryHighWaterReconciliation> {
    const client = await this.pool.connect();
    let destroyClient = false;
    try {
      const role = await client.query<{ in_recovery: boolean }>('SELECT pg_is_in_recovery() AS in_recovery');
      if (role.rows[0]?.in_recovery !== false) {
        throw new RecoveryHighWaterNotReadyError(['reconciliation_endpoint_not_primary']);
      }
      const result = await client.query<EventRow>(
        `SELECT authority_id, generation::text, checkpoint_id::text, checkpoint_hash
         FROM recovery_high_water_events WHERE authority_id = $1 AND checkpoint_id = $2`,
        [error.authorityId, error.checkpointId],
      );
      const head = await readHead(client, error.authorityId);
      const event = result.rows[0];
      if (event && Number(event.generation) === error.generation && event.checkpoint_hash === error.checkpointHash
        && head?.generation === error.generation && head.checkpointId === error.checkpointId
        && head.checkpointHash === error.checkpointHash) {
        return { status: 'APPLIED', head };
      }
      if (!event && (!head || head.generation < error.generation)) return { status: 'NOT_APPLIED', head };
      return { status: 'CONFLICT', head };
    } catch (error) {
      destroyClient = true;
      throw error;
    } finally {
      client.release(destroyClient);
    }
  }
}