import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';

const SNAPSHOT_DOMAIN = 'KARBANCO:DELETION-REPLAY-LEDGER-SNAPSHOT:V1\n';
const HASH = /^[a-f0-9]{64}$/;

export interface CanonicalReplayTombstone {
  id: string;
  reservationId: string;
  deletionRequestId: string;
  approvalId: string;
  requestVersion: number;
  approvalHash: string;
  nonceHash: string;
  reservedAt: string;
  createdAt: string;
}

export interface CanonicalDeletionLedgerSnapshot {
  version: 1;
  recordCount: number;
  records: CanonicalReplayTombstone[];
  canonicalJson: string;
  snapshotHash: string;
  automaticMutationAllowed: false;
  replayAllowed: false;
  deletionAllowed: false;
  releaseAllowed: false;
}

interface SnapshotRow {
  id: string;
  reservation_id: string;
  deletion_request_id: string;
  approval_id: string;
  request_version: number;
  approval_hash: string;
  nonce_hash: string;
  reserved_at: string;
  created_at: string;
}

function normalizeTimestamp(value: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error('Snapshot contains an invalid timestamp.');
  // PostgreSQL returns an explicitly formatted UTC timestamp with six fractional digits.
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(value)) {
    throw new Error('Snapshot timestamp is not in canonical UTC microsecond format.');
  }
  return value;
}

function canonicalize(records: CanonicalReplayTombstone[]): string {
  return JSON.stringify({ records, version: 1 });
}

export function hashCanonicalDeletionLedgerSnapshot(canonicalJson: string): string {
  return createHash('sha256').update(SNAPSHOT_DOMAIN).update(canonicalJson).digest('hex');
}

export function buildCanonicalDeletionLedgerSnapshot(rows: SnapshotRow[]): CanonicalDeletionLedgerSnapshot {
  const records = rows.map((row) => {
    if (!HASH.test(row.approval_hash) || !HASH.test(row.nonce_hash)) {
      throw new Error('Snapshot contains a malformed SHA-256 digest.');
    }
    if (!Number.isSafeInteger(Number(row.request_version)) || Number(row.request_version) < 1) {
      throw new Error('Snapshot contains an invalid request version.');
    }
    return {
      id: row.id.toLowerCase(),
      reservationId: row.reservation_id.toLowerCase(),
      deletionRequestId: row.deletion_request_id.toLowerCase(),
      approvalId: row.approval_id.toLowerCase(),
      requestVersion: Number(row.request_version),
      approvalHash: row.approval_hash,
      nonceHash: row.nonce_hash,
      reservedAt: normalizeTimestamp(row.reserved_at),
      createdAt: normalizeTimestamp(row.created_at),
    };
  });
  const canonicalJson = canonicalize(records);
  return {
    version: 1,
    recordCount: records.length,
    records,
    canonicalJson,
    snapshotHash: hashCanonicalDeletionLedgerSnapshot(canonicalJson),
    automaticMutationAllowed: false,
    replayAllowed: false,
    deletionAllowed: false,
    releaseAllowed: false,
  };
}

export async function readCanonicalDeletionLedgerSnapshot(pool: Pool): Promise<CanonicalDeletionLedgerSnapshot> {
  const client: PoolClient = await pool.connect();
  let transactionOpen = false;
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    transactionOpen = true;
    const result = await client.query<SnapshotRow>(
      "SELECT id::text, reservation_id::text, deletion_request_id::text, approval_id::text, request_version, approval_hash, nonce_hash, to_char(reserved_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS reserved_at, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS created_at FROM deletion_approval_replay_tombstones ORDER BY deletion_request_id, reserved_at, id",
    );
    const snapshot = buildCanonicalDeletionLedgerSnapshot(result.rows);
    await client.query('COMMIT');
    transactionOpen = false;
    return snapshot;
  } catch (error) {
    if (transactionOpen) {
      try { await client.query('ROLLBACK'); } catch { /* preserve the original failure */ }
    }
    throw error;
  } finally {
    client.release();
  }
}