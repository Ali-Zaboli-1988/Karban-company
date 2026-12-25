import type { Pool, PoolClient, QueryResultRow } from 'pg';
import {
  hashRecoveryArchiveWitnessReceipt,
  verifyRecoveryArchiveWitnessReceipts,
  type RecoveryArchiveWitnessDecision,
  type RecoveryArchiveWitnessVerificationInput,
} from './deletion-governance-recovery-archive-witness-verification.js';

const GENESIS = '0'.repeat(64);

export class RecoveryArchiveWitnessNotReadyError extends Error {
  constructor(readonly reasons: string[]) {
    super(`Archive witness receipt ledger is not safe to write: ${reasons.join(', ')}`);
    this.name = 'RecoveryArchiveWitnessNotReadyError';
  }
}

export class RecoveryArchiveWitnessRejectedError extends Error {
  constructor(readonly decision: RecoveryArchiveWitnessDecision) {
    super(`Archive witness receipt batch rejected: ${decision.status} (${decision.errors.join(', ')})`);
    this.name = 'RecoveryArchiveWitnessRejectedError';
  }
}

export class RecoveryArchiveWitnessConflictError extends Error {
  constructor(readonly reasons: string[]) {
    super(`Archive witness receipt ledger conflict: ${reasons.join(', ')}`);
    this.name = 'RecoveryArchiveWitnessConflictError';
  }
}

/** COMMIT was attempted but its acknowledgement was lost; never blindly retry. */
export class RecoveryArchiveWitnessCommitOutcomeUnknownError extends Error {
  constructor(readonly authorityId: string, readonly archiveId: string,
    readonly firstGeneration: number, readonly lastGeneration: number,
    readonly finalReceiptHash: string, options?: ErrorOptions) {
    super('Archive witness receipt COMMIT outcome is unknown; reconcile on the authoritative primary before retrying.', options);
    this.name = 'RecoveryArchiveWitnessCommitOutcomeUnknownError';
  }
}

export type RecoveryArchiveWitnessReconciliation =
  | { status: 'APPLIED'; generation: number; headHash: string }
  | { status: 'NOT_APPLIED'; generation: number; headHash: string }
  | { status: 'CONFLICT'; generation: number; headHash: string };

interface DurabilityRow extends QueryResultRow {
  in_recovery: boolean; wal_level: string; archive_mode: string; archive_command_configured: boolean;
  synchronous_commit: string; synchronous_standby_names: string; synchronous_streaming_standby_count: string;
}
interface HeadRow extends QueryResultRow { witness_generation: string; receipt_hash: string; }
interface ReceiptRow extends QueryResultRow { receipt_id: string; witness_generation: string; receipt_hash: string; }

export type RecoveryArchiveWitnessVerifier = (input: RecoveryArchiveWitnessVerificationInput) => RecoveryArchiveWitnessDecision;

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
  if (reasons.length) throw new RecoveryArchiveWitnessNotReadyError(reasons);
}

async function establishDurability(client: PoolClient): Promise<void> {
  await client.query("SET LOCAL synchronous_commit = 'remote_apply'");
  const setting = await client.query<{ synchronous_commit: string }>("SELECT current_setting('synchronous_commit') AS synchronous_commit");
  if (setting.rows[0]?.synchronous_commit !== 'remote_apply')
    throw new RecoveryArchiveWitnessNotReadyError(['transaction_remote_apply_not_effective']);
  const probe = await client.query<DurabilityRow>(`SELECT pg_is_in_recovery() AS in_recovery,
    current_setting('wal_level') AS wal_level, current_setting('archive_mode') AS archive_mode,
    (current_setting('archive_command') <> '') AS archive_command_configured,
    current_setting('synchronous_commit') AS synchronous_commit,
    current_setting('synchronous_standby_names') AS synchronous_standby_names,
    (SELECT count(*)::text FROM pg_stat_replication WHERE state = 'streaming' AND sync_state = 'sync') AS synchronous_streaming_standby_count`);
  assertDurability(probe.rows[0]);
}

async function readHead(client: PoolClient, authorityId: string): Promise<{ generation: number; hash: string }> {
  const result = await client.query<HeadRow>(`SELECT witness_generation::text, receipt_hash
    FROM recovery_archive_witness_receipt_heads WHERE authority_id = $1`, [authorityId]);
  const row = result.rows[0];
  if (!row) return { generation: 0, hash: GENESIS };
  const generation = Number(row.witness_generation);
  if (!Number.isSafeInteger(generation) || generation < 1 || !/^[a-f0-9]{64}$/.test(row.receipt_hash))
    throw new Error('Archive witness receipt head is malformed.');
  return { generation, hash: row.receipt_hash };
}

export class RecoveryArchiveWitnessPostgresAdapter {
  constructor(private readonly pool: Pool,
    private readonly verifier: RecoveryArchiveWitnessVerifier = verifyRecoveryArchiveWitnessReceipts) {}

  async appendVerifiedBatch(input: RecoveryArchiveWitnessVerificationInput): Promise<{
    status: 'ADVANCED' | 'IDEMPOTENT_REPLAY'; generation: number; headHash: string; decision: RecoveryArchiveWitnessDecision;
  }> {
    const decision = this.verifier(input);
    if (decision.status !== 'VERIFIED') throw new RecoveryArchiveWitnessRejectedError(decision);
    const manifest = input.archiveInput.manifest;
    const receipts = [...input.receipts];
    if (!receipts.length) throw new RecoveryArchiveWitnessConflictError(['empty_receipt_batch']);
    const firstGeneration = input.expectedWitnessGeneration + 1;
    const lastGeneration = receipts[receipts.length - 1].witnessGeneration;
    const hashes = receipts.map(hashRecoveryArchiveWitnessReceipt);
    const client = await this.pool.connect();
    let transactionOpen = false;
    let commitAttempted = false;
    let destroyClient = false;
    try {
      try { await client.query('BEGIN'); transactionOpen = true; }
      catch (error) { destroyClient = true; throw error; }
      await establishDurability(client);
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('recovery-archive-witness:' || $1, 0))", [manifest.authorityId]);
      const head = await readHead(client, manifest.authorityId);
      const persisted = await client.query<ReceiptRow>(`SELECT receipt_id::text, witness_generation::text, receipt_hash
        FROM recovery_archive_witness_receipts WHERE authority_id = $1 AND receipt_id = ANY($2::uuid[])
        ORDER BY witness_generation ASC`, [manifest.authorityId, receipts.map((receipt) => receipt.receiptId)]);
      if (persisted.rows.length) {
        const exact = persisted.rows.length === receipts.length && persisted.rows.every((row, index) =>
          row.receipt_id === receipts[index].receiptId && Number(row.witness_generation) === receipts[index].witnessGeneration
          && row.receipt_hash === hashes[index]);
        if (exact && head.generation === lastGeneration && head.hash === hashes[hashes.length - 1]) {
          commitAttempted = true;
          try { await client.query('COMMIT'); transactionOpen = false; }
          catch (error) { destroyClient = true; throw new RecoveryArchiveWitnessCommitOutcomeUnknownError(manifest.authorityId,
            manifest.archiveId, firstGeneration, lastGeneration, hashes[hashes.length - 1], { cause: error }); }
          return { status: 'IDEMPOTENT_REPLAY', generation: head.generation, headHash: head.hash, decision };
        }
        throw new RecoveryArchiveWitnessConflictError(['partial_or_conflicting_receipt_batch_already_persisted']);
      }
      if (head.generation !== input.expectedWitnessGeneration || head.hash !== input.expectedReceiptHeadHash.toLowerCase())
        throw new RecoveryArchiveWitnessConflictError(['expected_receipt_head_compare_and_swap_failed']);

      let expectedGeneration = head.generation;
      let expectedHash = head.hash;
      let appendStatus = '';
      for (let index = 0; index < receipts.length; index += 1) {
        const receipt = receipts[index];
        const result = await client.query<{ append_status: string }>(`SELECT append_recovery_archive_witness_receipt(
          $1::uuid, $2::varchar, $3::varchar, $4::varchar, $5::uuid, $6::bigint, $7::varchar, $8::varchar,
          $9::bigint, $10::varchar, $11::bigint, $12::varchar, $13::varchar, $14::timestamptz, $15::timestamptz, $16::text
        ) AS append_status`, [receipt.receiptId, receipt.authorityId, receipt.witnessId, receipt.keyId, receipt.archiveId,
          receipt.archiveGeneration, receipt.manifestHash.toLowerCase(), receipt.payloadHash.toLowerCase(), expectedGeneration,
          expectedHash, receipt.witnessGeneration, receipt.previousReceiptHash.toLowerCase(), hashes[index],
          receipt.observedAt, receipt.retainUntil, receipt.signatureBase64]);
        appendStatus = result.rows[0]?.append_status ?? '';
        if (appendStatus !== 'ADVANCED') throw new Error('Unexpected receipt append status inside a new atomic batch.');
        expectedGeneration = receipt.witnessGeneration;
        expectedHash = hashes[index];
      }
      commitAttempted = true;
      try { await client.query('COMMIT'); transactionOpen = false; }
      catch (error) {
        destroyClient = true;
        throw new RecoveryArchiveWitnessCommitOutcomeUnknownError(manifest.authorityId, manifest.archiveId,
          firstGeneration, lastGeneration, expectedHash, { cause: error });
      }
      return { status: 'ADVANCED', generation: expectedGeneration, headHash: expectedHash, decision };
    } catch (error) {
      if (transactionOpen && !commitAttempted) {
        try { await client.query('ROLLBACK'); transactionOpen = false; }
        catch { destroyClient = true; }
      }
      throw error;
    } finally { client.release(destroyClient); }
  }

  /** Reconciliation is read-only and only trusts the configured authoritative primary. */
  async reconcileAmbiguousCommit(error: RecoveryArchiveWitnessCommitOutcomeUnknownError): Promise<RecoveryArchiveWitnessReconciliation> {
    const client = await this.pool.connect();
    let destroyClient = false;
    try {
      const role = await client.query<{ in_recovery: boolean }>('SELECT pg_is_in_recovery() AS in_recovery');
      if (role.rows[0]?.in_recovery !== false) throw new RecoveryArchiveWitnessNotReadyError(['reconciliation_endpoint_not_primary']);
      const head = await readHead(client, error.authorityId);
      const result = await client.query<ReceiptRow>(`SELECT receipt_id::text, witness_generation::text, receipt_hash
        FROM recovery_archive_witness_receipts WHERE authority_id = $1 AND archive_id = $4
          AND witness_generation BETWEEN $2 AND $3 ORDER BY witness_generation ASC`,
        [error.authorityId, error.firstGeneration, error.lastGeneration, error.archiveId]);
      const exact = result.rows.length === error.lastGeneration - error.firstGeneration + 1
        && result.rows[result.rows.length - 1]?.receipt_hash === error.finalReceiptHash
        && Number(result.rows[result.rows.length - 1]?.witness_generation) === error.lastGeneration;
      if (exact && head.generation === error.lastGeneration && head.hash === error.finalReceiptHash)
        return { status: 'APPLIED', generation: head.generation, headHash: head.hash };
      if (result.rows.length === 0 && head.generation < error.firstGeneration)
        return { status: 'NOT_APPLIED', generation: head.generation, headHash: head.hash };
      return { status: 'CONFLICT', generation: head.generation, headHash: head.hash };
    } catch (error) { destroyClient = true; throw error; }
    finally { client.release(destroyClient); }
  }
}