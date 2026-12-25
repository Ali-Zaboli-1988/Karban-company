import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { hashRecoveryWitnessLifecycleEvent, signableRecoveryWitnessLifecycleEvent,
  type RecoveryWitnessLifecycleEvent, type RecoveryWitnessLifecycleGovernanceInput } from './deletion-governance-recovery-witness-lifecycle-governance.js';
import { recoveryWitnessPublicKeyFingerprint } from './deletion-governance-recovery-witness-registry.js';
import { RecoveryWitnessLifecycleLedgerCommitOutcomeUnknownError, RecoveryWitnessLifecycleLedgerConflictError,
  RecoveryWitnessLifecycleLedgerNotReadyError, RecoveryWitnessLifecycleLedgerRejectedError,
  RecoveryWitnessLifecyclePostgresLedger } from './deletion-governance-recovery-witness-lifecycle-postgres-ledger.js';

const zero = '0'.repeat(64);
const authority = { authorityId: 'ledger-authority', contractVersion: 1 as const, active: true, minimumWitnesses: 1,
  allowedWitnessIds: ['witness-a'], allowedSignerKeyIds: ['governance-a', 'governance-b'], createdAt: '2026-12-20T00:00:00.000Z' };
const governance = [generateKeyPairSync('ed25519'), generateKeyPairSync('ed25519')];
const trustedSigners = governance.map((pair, index) => ({ keyId: `governance-${index ? 'b' : 'a'}`,
  publicKeyPem: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString(), active: true }));
const witnessPair = generateKeyPairSync('ed25519');
const witness = { witnessId: 'witness-a', authorityId: authority.authorityId, keyId: 'witness-key',
  publicKeyPem: witnessPair.publicKey.export({ type: 'spki', format: 'pem' }).toString(), active: true };
const registry = { authorityId: authority.authorityId, evaluatedAt: '2026-12-25T00:00:00.000Z', entries: [
  { witness, status: 'ACTIVE' as const, registeredAt: '2026-12-24T00:00:00.000Z', expiresAt: null, revokedAt: null },
] };
function event(generation: number, parent: string, overrides: Partial<RecoveryWitnessLifecycleEvent> = {}): RecoveryWitnessLifecycleEvent {
  const base: RecoveryWitnessLifecycleEvent = { version: 1, eventId: `00000000-0000-4000-8000-${String(generation).padStart(12, '0')}`,
    authorityId: authority.authorityId, generation, previousEventHash: parent, witnessId: 'witness-a', action: 'SUSPEND',
    occurredAt: `2026-12-25T0${generation}:00:00.000Z`, reasonCode: 'security.review',
    previousKeyFingerprint: recoveryWitnessPublicKeyFingerprint(witness.publicKeyPem), nextWitness: null, approvals: [], ...overrides };
  base.approvals = governance.map((pair, index) => ({ signerKeyId: `governance-${index ? 'b' : 'a'}`,
    signatureBase64: sign(null, Buffer.from(signableRecoveryWitnessLifecycleEvent(base)), pair.privateKey).toString('base64') }));
  return base;
}
const first = event(1, zero);
const second = event(2, hashRecoveryWitnessLifecycleEvent(first), { action: 'REINSTATE', occurredAt: '2026-12-25T02:00:00.000Z' });
const makeInput = (events = [first, second]): RecoveryWitnessLifecycleGovernanceInput => ({ authority, registry, events,
  trustedSigners, expectedGeneration: 0, expectedHeadHash: zero, minimumApprovals: 2, now: '2026-12-26T00:00:00.000Z' });
const ready = { in_recovery: false, wal_level: 'replica', archive_mode: 'on', archive_command_configured: true,
  synchronous_commit: 'remote_apply', synchronous_standby_names: 'FIRST 1 (standby_a)', synchronous_streaming_standby_count: '1' };
function fakePool(handler: (sql: string, values?: unknown[]) => { rows: unknown[] } = () => ({ rows: [] })) {
  const queries: string[] = []; const client = { query: vi.fn(async (sql: string, values?: unknown[]) => {
    queries.push(sql);
    if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK' || sql.startsWith('SET LOCAL') || sql.includes('pg_advisory_xact_lock')) return { rows: [] };
    if (sql.includes('pg_is_in_recovery')) return { rows: [ready] };
    if (sql.includes('recovery_witness_lifecycle_heads')) return handler(sql, values);
    if (sql.includes('recovery_witness_lifecycle_events')) return handler(sql, values);
    if (sql.includes('append_recovery_witness_lifecycle_event')) return handler(sql, values);
    return handler(sql, values);
  }), release: vi.fn() };
  return { pool: { connect: vi.fn(async () => client) } as never, client, queries };
}

describe('recovery witness lifecycle PostgreSQL ledger — Stage 221', () => {
  it('verifies and appends an entire contiguous lifecycle batch in one transaction', async () => {
    const fake = fakePool((sql) => sql.includes('append_recovery_witness_lifecycle_event') ? { rows: [{ append_status: 'ADVANCED' }] } : { rows: [] });
    const result = await new RecoveryWitnessLifecyclePostgresLedger(fake.pool).appendVerifiedBatch(makeInput());
    expect(result).toMatchObject({ status: 'ADVANCED', head: { generation: 2, eventId: second.eventId } });
    expect(fake.queries.filter((sql) => sql.includes('append_recovery_witness_lifecycle_event'))).toHaveLength(2);
    expect(fake.queries.at(-1)).toBe('COMMIT');
    expect(fake.client.release).toHaveBeenCalledWith(false);
  });
  it('rejects invalid signatures before acquiring a database connection', async () => {
    const fake = fakePool(); const invalid = { ...first, approvals: [] };
    await expect(new RecoveryWitnessLifecyclePostgresLedger(fake.pool).appendVerifiedBatch(makeInput([invalid])))
      .rejects.toBeInstanceOf(RecoveryWitnessLifecycleLedgerRejectedError);
    expect(fake.pool.connect).not.toHaveBeenCalled();
  });
  it('fails closed when the primary or synchronous durability is not proven', async () => {
    const fake = fakePool();
    fake.client.query.mockImplementation(async (sql: string) => {
      fake.queries.push(sql);
      if (sql === 'BEGIN' || sql.startsWith('SET LOCAL')) return { rows: [] };
      if (sql.includes('pg_is_in_recovery')) return { rows: [{ ...ready, synchronous_streaming_standby_count: '0' }] };
      return { rows: [] };
    });
    await expect(new RecoveryWitnessLifecyclePostgresLedger(fake.pool).appendVerifiedBatch(makeInput()))
      .rejects.toBeInstanceOf(RecoveryWitnessLifecycleLedgerNotReadyError);
    expect(fake.queries.some((sql) => sql.includes('append_recovery_witness_lifecycle_event'))).toBe(false);
  });
  it('rejects a stale head using compare-and-swap before appending', async () => {
    const fake = fakePool((sql) => sql.includes('recovery_witness_lifecycle_heads')
      ? { rows: [{ authority_id: authority.authorityId, generation: '3', event_id: first.eventId, event_hash: 'f'.repeat(64) }] } : { rows: [] });
    await expect(new RecoveryWitnessLifecyclePostgresLedger(fake.pool).appendVerifiedBatch(makeInput()))
      .rejects.toBeInstanceOf(RecoveryWitnessLifecycleLedgerConflictError);
    expect(fake.queries.some((sql) => sql.includes('append_recovery_witness_lifecycle_event'))).toBe(false);
  });
  it('recognizes an exact persisted batch replay only when current head and every event hash match', async () => {
    const hashes = [hashRecoveryWitnessLifecycleEvent(first), hashRecoveryWitnessLifecycleEvent(second)];
    const fake = fakePool((sql) => {
      if (sql.includes('recovery_witness_lifecycle_heads')) return { rows: [{ authority_id: authority.authorityId,
        generation: '2', event_id: second.eventId, event_hash: hashes[1] }] };
      if (sql.includes('recovery_witness_lifecycle_events')) return { rows: [first, second].map((item, index) => ({
        event_id: item.eventId, generation: String(item.generation), event_hash: hashes[index],
        previous_event_hash: item.previousEventHash, event_payload: item,
      })) };
      return { rows: [] };
    });
    const result = await new RecoveryWitnessLifecyclePostgresLedger(fake.pool).appendVerifiedBatch(makeInput());
    expect(result.status).toBe('IDEMPOTENT_REPLAY');
    expect(fake.queries.some((sql) => sql.includes('append_recovery_witness_lifecycle_event'))).toBe(false);
  });
  it('destroys a connection after ambiguous COMMIT and never rolls back after commit attempt', async () => {
    const fake = fakePool((sql) => sql.includes('append_recovery_witness_lifecycle_event') ? { rows: [{ append_status: 'ADVANCED' }] } : { rows: [] });
    fake.client.query.mockImplementation(async (sql: string) => {
      fake.queries.push(sql);
      if (sql === 'COMMIT') throw new Error('connection reset');
      if (sql === 'BEGIN' || sql === 'ROLLBACK' || sql.startsWith('SET LOCAL') || sql.includes('pg_advisory_xact_lock')) return { rows: [] };
      if (sql.includes('pg_is_in_recovery')) return { rows: [ready] };
      if (sql.includes('recovery_witness_lifecycle_heads')) return { rows: [] };
      if (sql.includes('append_recovery_witness_lifecycle_event')) return { rows: [{ append_status: 'ADVANCED' }] };
      return { rows: [] };
    });
    await expect(new RecoveryWitnessLifecyclePostgresLedger(fake.pool).appendVerifiedBatch(makeInput()))
      .rejects.toBeInstanceOf(RecoveryWitnessLifecycleLedgerCommitOutcomeUnknownError);
    expect(fake.client.release).toHaveBeenCalledWith(true);
    expect(fake.queries).not.toContain('ROLLBACK');
  });
  it('reconciles ambiguous commit read-only on the primary', async () => {
    const hashes = [hashRecoveryWitnessLifecycleEvent(first), hashRecoveryWitnessLifecycleEvent(second)];
    const fake = fakePool((sql) => {
      if (sql.includes('recovery_witness_lifecycle_heads')) return { rows: [{ authority_id: authority.authorityId,
        generation: '2', event_id: second.eventId, event_hash: hashes[1] }] };
      if (sql.includes('recovery_witness_lifecycle_events')) return { rows: [first, second].map((item, index) => ({
        event_id: item.eventId, generation: String(item.generation), event_hash: hashes[index],
        previous_event_hash: item.previousEventHash, event_payload: item,
      })) };
      return { rows: [] };
    });
    const error = new RecoveryWitnessLifecycleLedgerCommitOutcomeUnknownError(authority.authorityId, 1, 2,
      first.eventId, second.eventId, hashes[1]);
    const result = await new RecoveryWitnessLifecyclePostgresLedger(fake.pool).reconcileAmbiguousCommit(error);
    expect(result).toMatchObject({ status: 'APPLIED', head: { generation: 2, eventHash: hashes[1] } });
    expect(fake.queries.some((sql) => sql.includes('append_recovery_witness_lifecycle_event'))).toBe(false);
  });
});