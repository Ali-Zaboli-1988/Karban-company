import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashRecoveryArchiveWitnessReceipt } from './deletion-governance-recovery-archive-witness-verification.js';
import { RecoveryArchiveWitnessPostgresAdapter } from './deletion-governance-recovery-archive-witness-postgres-adapter.js';
import type { RecoveryArchiveWitnessDecision, RecoveryArchiveWitnessVerificationInput } from './deletion-governance-recovery-archive-witness-verification.js';

const databaseUrl = process.env.KARBAN_ARCHIVE_WITNESS_TEST_DATABASE_URL;
const expectedDatabaseName = process.env.KARBAN_ARCHIVE_WITNESS_TEST_DATABASE_NAME;
const enabled = Boolean(databaseUrl || expectedDatabaseName);
let pool: Pool | undefined;
let adapter: RecoveryArchiveWitnessPostgresAdapter;
const zero = '0'.repeat(64);
const fakeDecision: RecoveryArchiveWitnessDecision = { status: 'VERIFIED', authorityId: '', archiveId: '', manifestHash: 'a'.repeat(64),
  payloadHash: 'b'.repeat(64), acceptedWitnessIds: ['integration-witness-a', 'integration-witness-b'], receiptHeadHash: 'c'.repeat(64),
  witnessGeneration: 2, minimumRetainUntil: '2027-12-26T00:00:00.000Z', errors: [], automaticMutationAllowed: false,
  replayAllowed: false, deletionAllowed: false, releaseAllowed: false };

function batch(authorityId: string, archiveId: string): RecoveryArchiveWitnessVerificationInput {
  const first = { version: 1 as const, receiptId: randomUUID(), witnessId: 'integration-witness-a', keyId: 'key-a', authorityId,
    archiveId, archiveGeneration: 1, manifestHash: 'a'.repeat(64), payloadHash: 'b'.repeat(64), witnessGeneration: 1,
    previousReceiptHash: zero, observedAt: new Date().toISOString(), retainUntil: '2027-12-26T00:00:00.000Z', signatureBase64: Buffer.alloc(64).toString('base64') };
  const second = { ...first, receiptId: randomUUID(), witnessId: 'integration-witness-b', keyId: 'key-b', witnessGeneration: 2,
    previousReceiptHash: hashRecoveryArchiveWitnessReceipt(first) };
  return { archiveInput: { manifest: { authorityId, archiveId } } as never, receipts: [first, second], authority: {} as never,
    registry: {} as never, witnesses: {}, now: new Date().toISOString(), minimumRetentionMs: 1,
    maximumObservationAgeMs: 60_000, expectedWitnessGeneration: 0, expectedReceiptHeadHash: zero };
}

const injectedVerifier = (input: RecoveryArchiveWitnessVerificationInput): RecoveryArchiveWitnessDecision => ({
  ...fakeDecision, authorityId: input.archiveInput.manifest.authorityId, archiveId: input.archiveInput.manifest.archiveId,
});

describe.skipIf(!enabled)('recovery archive witness PostgreSQL integration — Stage 219', () => {
  beforeAll(async () => {
    if (!databaseUrl || !expectedDatabaseName) throw new Error('Set both KARBAN_ARCHIVE_WITNESS_TEST_DATABASE_URL and KARBAN_ARCHIVE_WITNESS_TEST_DATABASE_NAME.');
    if (!/^[a-z0-9_]+_test$/i.test(expectedDatabaseName)) throw new Error('Refusing integration test: database name must end with _test.');
    pool = new Pool({ connectionString: databaseUrl, max: 12, connectionTimeoutMillis: 5000 });
    const identity = await pool.query<{ database_name: string; in_recovery: boolean }>('SELECT current_database() AS database_name, pg_is_in_recovery() AS in_recovery');
    if (identity.rows[0]?.database_name !== expectedDatabaseName || identity.rows[0]?.in_recovery !== false)
      throw new Error('Refusing integration test: database identity or primary role mismatch.');
    const installed = await pool.query<{ function_exists: boolean }>(`SELECT to_regprocedure('append_recovery_archive_witness_receipt(uuid,character varying,character varying,character varying,uuid,bigint,character varying,character varying,bigint,character varying,bigint,character varying,character varying,timestamp with time zone,timestamp with time zone,text)') IS NOT NULL AS function_exists`);
    if (!installed.rows[0]?.function_exists) throw new Error('Stage 219 migration is not installed in the dedicated test database.');
    adapter = new RecoveryArchiveWitnessPostgresAdapter(pool, injectedVerifier);
  });
  afterAll(async () => { await pool?.end(); });

  it('serializes concurrent identical batches into one durable receipt sequence', async () => {
    const authorityId = `stage219-${randomUUID()}`; const archiveId = randomUUID(); const input = batch(authorityId, archiveId);
    const results = await Promise.all(Array.from({ length: 6 }, () => adapter.appendVerifiedBatch(input)));
    expect(results.filter((result) => result.status === 'ADVANCED')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'IDEMPOTENT_REPLAY')).toHaveLength(5);
    const rows = await pool!.query<{ count: string; generation: string }>(`SELECT count(*)::text AS count, max(witness_generation)::text AS generation
      FROM recovery_archive_witness_receipts WHERE authority_id = $1`, [authorityId]);
    expect(rows.rows[0]).toEqual({ count: '2', generation: '2' });
  });

  it('retains the append-only witness head after recreating the connection pool', async () => {
    const authorityId = `stage219-${randomUUID()}`; const input = batch(authorityId, randomUUID());
    const result = await adapter.appendVerifiedBatch(input);
    expect(result.status).toBe('ADVANCED');
    await pool!.end(); pool = new Pool({ connectionString: databaseUrl, max: 2, connectionTimeoutMillis: 5000 });
    adapter = new RecoveryArchiveWitnessPostgresAdapter(pool, injectedVerifier);
    const head = await pool.query<{ witness_generation: string; receipt_hash: string }>(
      'SELECT witness_generation::text, receipt_hash FROM recovery_archive_witness_receipt_heads WHERE authority_id = $1', [authorityId]);
    expect(head.rows[0]).toEqual({ witness_generation: '2', receipt_hash: result.headHash });
  });

  it('rejects UPDATE and DELETE attempts against the append-only ledger', async () => {
    const authorityId = `stage219-${randomUUID()}`; const input = batch(authorityId, randomUUID());
    await adapter.appendVerifiedBatch(input);
    await expect(pool!.query('UPDATE recovery_archive_witness_receipts SET retain_until = now() WHERE authority_id = $1', [authorityId]))
      .rejects.toThrow(/permanent and append-only/);
    await expect(pool!.query('DELETE FROM recovery_archive_witness_receipts WHERE authority_id = $1', [authorityId]))
      .rejects.toThrow(/permanent and append-only/);
  });
});