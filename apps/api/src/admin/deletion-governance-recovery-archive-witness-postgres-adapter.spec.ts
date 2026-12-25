import { describe, expect, it, vi } from 'vitest';
import { hashRecoveryArchiveWitnessReceipt, type RecoveryArchiveWitnessDecision, type RecoveryArchiveWitnessVerificationInput } from './deletion-governance-recovery-archive-witness-verification.js';
import { RecoveryArchiveWitnessCommitOutcomeUnknownError, RecoveryArchiveWitnessConflictError,
  RecoveryArchiveWitnessNotReadyError, RecoveryArchiveWitnessPostgresAdapter, RecoveryArchiveWitnessRejectedError } from './deletion-governance-recovery-archive-witness-postgres-adapter.js';

const zero = '0'.repeat(64);
const receiptA = { version: 1 as const, receiptId: '11111111-1111-4111-8111-111111111111', witnessId: 'witness-a', keyId: 'key-a',
  authorityId: 'authority-a', archiveId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', archiveGeneration: 1, manifestHash: 'a'.repeat(64),
  payloadHash: 'b'.repeat(64), witnessGeneration: 1, previousReceiptHash: zero, observedAt: '2026-12-26T00:00:00.000Z',
  retainUntil: '2027-12-26T00:00:00.000Z', signatureBase64: Buffer.alloc(64).toString('base64') };
const receiptB = { ...receiptA, receiptId: '22222222-2222-4222-8222-222222222222', witnessId: 'witness-b', keyId: 'key-b',
  witnessGeneration: 2, previousReceiptHash: hashRecoveryArchiveWitnessReceipt(receiptA) };
const input = (): RecoveryArchiveWitnessVerificationInput => ({ archiveInput: { manifest: { archiveId: receiptA.archiveId,
  authorityId: receiptA.authorityId } } as never, receipts: [receiptA, receiptB], authority: {} as never, registry: {} as never,
  witnesses: {}, now: '2026-12-26T00:01:00.000Z', minimumRetentionMs: 1, maximumObservationAgeMs: 1000,
  expectedWitnessGeneration: 0, expectedReceiptHeadHash: zero });
const decision = (): RecoveryArchiveWitnessDecision => ({ status: 'VERIFIED', authorityId: receiptA.authorityId,
  archiveId: receiptA.archiveId, manifestHash: receiptA.manifestHash, payloadHash: receiptA.payloadHash,
  acceptedWitnessIds: ['witness-a', 'witness-b'], receiptHeadHash: hashRecoveryArchiveWitnessReceipt(receiptB),
  witnessGeneration: 2, minimumRetainUntil: receiptA.retainUntil, errors: [], automaticMutationAllowed: false,
  replayAllowed: false, deletionAllowed: false, releaseAllowed: false });
const ready = { in_recovery: false, wal_level: 'replica', archive_mode: 'on', archive_command_configured: true,
  synchronous_commit: 'remote_apply', synchronous_standby_names: 'FIRST 1 (standby_a)', synchronous_streaming_standby_count: '1' };
function fakePool(handler: (sql: string, values?: unknown[]) => { rows: unknown[] } = () => ({ rows: [] })) {
  const queries: string[] = []; const valuesSeen: unknown[][] = [];
  const client = { query: vi.fn(async (sql: string, values?: unknown[]) => {
    queries.push(sql); valuesSeen.push(values ?? []);
    if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK' || sql.startsWith('SET LOCAL') || sql.includes('pg_advisory_xact_lock')) return { rows: [] };
    if (sql.includes('pg_is_in_recovery')) { const result = handler(sql, values); return result.rows.length ? result : { rows: [ready] }; }
    if (sql.includes('current_setting')) return { rows: [{ synchronous_commit: 'remote_apply' }] };
    return handler(sql, values);
  }), release: vi.fn() };
  return { pool: { connect: vi.fn(async () => client) } as never, client, queries, valuesSeen };
}
const verifier = vi.fn(() => decision());

describe('recovery archive witness PostgreSQL adapter — Stage 219', () => {
  it('verifies before connecting and atomically appends a contiguous batch', async () => {
    const fake = fakePool((sql) => sql.includes('append_recovery_archive_witness_receipt') ? { rows: [{ append_status: 'ADVANCED' }] } : { rows: [] });
    const adapter = new RecoveryArchiveWitnessPostgresAdapter(fake.pool, verifier);
    const result = await adapter.appendVerifiedBatch(input());
    expect(result).toMatchObject({ status: 'ADVANCED', generation: 2 });
    expect(fake.queries.filter((sql) => sql.includes('append_recovery_archive_witness_receipt'))).toHaveLength(2);
    expect(fake.queries.at(-1)).toBe('COMMIT');
    expect(fake.client.release).toHaveBeenCalledWith(false);
  });
  it('rejects unverified batches before acquiring a database connection', async () => {
    const fake = fakePool(); const rejected = { ...decision(), status: 'RECEIPT_SIGNATURE_INVALID' as const };
    const adapter = new RecoveryArchiveWitnessPostgresAdapter(fake.pool, () => rejected);
    await expect(adapter.appendVerifiedBatch(input())).rejects.toBeInstanceOf(RecoveryArchiveWitnessRejectedError);
    expect(fake.pool.connect).not.toHaveBeenCalled();
  });
  it('rejects a stale expected head without attempting append', async () => {
    const fake = fakePool((sql) => sql.includes('recovery_archive_witness_receipt_heads') ? { rows: [{ witness_generation: '3', receipt_hash: 'f'.repeat(64) }] } : { rows: [] });
    await expect(new RecoveryArchiveWitnessPostgresAdapter(fake.pool, verifier).appendVerifiedBatch(input())).rejects.toBeInstanceOf(RecoveryArchiveWitnessConflictError);
    expect(fake.queries.some((sql) => sql.includes('append_recovery_archive_witness_receipt'))).toBe(false);
  });
  it('recognizes an exact previously committed full batch as idempotent', async () => {
    const rows = [receiptA, receiptB].map((r) => ({ receipt_id: r.receiptId, witness_generation: String(r.witnessGeneration), receipt_hash: hashRecoveryArchiveWitnessReceipt(r) }));
    const fake = fakePool((sql) => {
      if (sql.includes('recovery_archive_witness_receipt_heads')) return { rows: [{ witness_generation: '2', receipt_hash: hashRecoveryArchiveWitnessReceipt(receiptB) }] };
      if (sql.includes('ANY($2::uuid[])')) return { rows };
      return { rows: [] };
    });
    const result = await new RecoveryArchiveWitnessPostgresAdapter(fake.pool, verifier).appendVerifiedBatch(input());
    expect(result.status).toBe('IDEMPOTENT_REPLAY');
    expect(fake.queries.some((sql) => sql.includes('append_recovery_archive_witness_receipt'))).toBe(false);
  });
  it('rejects partial or conflicting persisted batches', async () => {
    const fake = fakePool((sql) => sql.includes('ANY($2::uuid[])') ? { rows: [{ receipt_id: receiptA.receiptId,
      witness_generation: '1', receipt_hash: hashRecoveryArchiveWitnessReceipt(receiptA) }] } : { rows: [] });
    await expect(new RecoveryArchiveWitnessPostgresAdapter(fake.pool, verifier).appendVerifiedBatch(input())).rejects.toBeInstanceOf(RecoveryArchiveWitnessConflictError);
  });
  it('requires primary and synchronous remote_apply durability before writes', async () => {
    const fake = fakePool((sql) => sql.includes('pg_is_in_recovery') ? { rows: [{ ...ready, synchronous_streaming_standby_count: '0' }] } : { rows: [] });
    await expect(new RecoveryArchiveWitnessPostgresAdapter(fake.pool, verifier).appendVerifiedBatch(input())).rejects.toBeInstanceOf(RecoveryArchiveWitnessNotReadyError);
    expect(fake.queries.some((sql) => sql.includes('append_recovery_archive_witness_receipt'))).toBe(false);
  });
  it('destroys the connection on ambiguous COMMIT and never rolls back after COMMIT attempt', async () => {
    const fake = fakePool((sql) => sql.includes('append_recovery_archive_witness_receipt') ? { rows: [{ append_status: 'ADVANCED' }] } : { rows: [] });
    fake.client.query.mockImplementation(async (sql: string, values?: unknown[]) => {
      fake.queries.push(sql); fake.valuesSeen.push(values ?? []);
      if (sql === 'COMMIT') throw new Error('connection reset');
      if (sql === 'BEGIN' || sql === 'ROLLBACK' || sql.startsWith('SET LOCAL') || sql.includes('pg_advisory_xact_lock')) return { rows: [] };
      if (sql.includes('pg_is_in_recovery')) return { rows: [ready] };
      if (sql.includes('current_setting')) return { rows: [{ synchronous_commit: 'remote_apply' }] };
      if (sql.includes('recovery_archive_witness_receipt_heads')) return { rows: [] };
      if (sql.includes('append_recovery_archive_witness_receipt')) return { rows: [{ append_status: 'ADVANCED' }] };
      return { rows: [] };
    });
    await expect(new RecoveryArchiveWitnessPostgresAdapter(fake.pool, verifier).appendVerifiedBatch(input())).rejects.toBeInstanceOf(RecoveryArchiveWitnessCommitOutcomeUnknownError);
    expect(fake.client.release).toHaveBeenCalledWith(true);
    expect(fake.queries).not.toContain('ROLLBACK');
  });
  it('reconciles an ambiguous commit read-only against the authoritative primary', async () => {
    const finalHash = hashRecoveryArchiveWitnessReceipt(receiptB);
    const fake = fakePool((sql) => {
      if (sql.includes('recovery_archive_witness_receipt_heads')) return { rows: [{ witness_generation: '2', receipt_hash: finalHash }] };
      if (sql.includes('BETWEEN')) return { rows: [{ receipt_id: receiptA.receiptId, witness_generation: '1', receipt_hash: hashRecoveryArchiveWitnessReceipt(receiptA) },
        { receipt_id: receiptB.receiptId, witness_generation: '2', receipt_hash: finalHash }] };
      return { rows: [] };
    });
    const error = new RecoveryArchiveWitnessCommitOutcomeUnknownError(receiptA.authorityId, receiptA.archiveId, 1, 2, finalHash);
    const result = await new RecoveryArchiveWitnessPostgresAdapter(fake.pool, verifier).reconcileAmbiguousCommit(error);
    expect(result).toEqual({ status: 'APPLIED', generation: 2, headHash: finalHash });
    expect(fake.queries.some((sql) => sql.includes('append_recovery_archive_witness_receipt'))).toBe(false);
  });
});