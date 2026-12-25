import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signableRecoveryWitnessLifecycleEvent,
  type RecoveryWitnessLifecycleEvent, type RecoveryWitnessLifecycleGovernanceInput } from './deletion-governance-recovery-witness-lifecycle-governance.js';
import { recoveryWitnessPublicKeyFingerprint } from './deletion-governance-recovery-witness-registry.js';
import { RecoveryWitnessLifecyclePostgresLedger } from './deletion-governance-recovery-witness-lifecycle-postgres-ledger.js';
import { generateKeyPairSync, sign } from 'node:crypto';

const databaseUrl = process.env.KARBAN_WITNESS_LIFECYCLE_TEST_DATABASE_URL;
const expectedDatabaseName = process.env.KARBAN_WITNESS_LIFECYCLE_TEST_DATABASE_NAME;
const enabled = Boolean(databaseUrl || expectedDatabaseName);
let pool: Pool | undefined;
let ledger: RecoveryWitnessLifecyclePostgresLedger;
const governance = [generateKeyPairSync('ed25519'), generateKeyPairSync('ed25519')];
const trustedSigners = governance.map((pair, index) => ({ keyId: `integration-governance-${index}`,
  publicKeyPem: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString(), active: true }));
const witnessPair = generateKeyPairSync('ed25519');
const zero = '0'.repeat(64);
const now = '2026-12-26T00:00:00.000Z';
function makeInput(authorityId: string): RecoveryWitnessLifecycleGovernanceInput {
  const authority = { authorityId, contractVersion: 1 as const, active: true, minimumWitnesses: 1,
    allowedWitnessIds: ['integration-witness'], allowedSignerKeyIds: trustedSigners.map((s) => s.keyId),
    createdAt: '2026-12-20T00:00:00.000Z' };
  const witness = { witnessId: 'integration-witness', authorityId, keyId: 'integration-key',
    publicKeyPem: witnessPair.publicKey.export({ type: 'spki', format: 'pem' }).toString(), active: true };
  const registry = { authorityId, evaluatedAt: '2026-12-25T00:00:00.000Z', entries: [{ witness, status: 'ACTIVE' as const,
    registeredAt: '2026-12-24T00:00:00.000Z', expiresAt: null, revokedAt: null }] };
  const event: RecoveryWitnessLifecycleEvent = { version: 1, eventId: randomUUID(), authorityId, generation: 1,
    previousEventHash: zero, witnessId: witness.witnessId, action: 'SUSPEND', occurredAt: '2026-12-25T01:00:00.000Z',
    reasonCode: 'integration.test', previousKeyFingerprint: recoveryWitnessPublicKeyFingerprint(witness.publicKeyPem),
    nextWitness: null, approvals: [] };
  event.approvals = governance.map((pair, index) => ({ signerKeyId: `integration-governance-${index}`,
    signatureBase64: sign(null, Buffer.from(signableRecoveryWitnessLifecycleEvent(event)), pair.privateKey).toString('base64') }));
  return { authority, registry, events: [event], trustedSigners, expectedGeneration: 0, expectedHeadHash: zero,
    minimumApprovals: 2, now };
}

describe.skipIf(!enabled)('recovery witness lifecycle PostgreSQL integration — Stage 221', () => {
  beforeAll(async () => {
    if (!databaseUrl || !expectedDatabaseName) throw new Error('Set both KARBAN_WITNESS_LIFECYCLE_TEST_DATABASE_URL and KARBAN_WITNESS_LIFECYCLE_TEST_DATABASE_NAME.');
    if (!/^[a-z0-9_]+_test$/i.test(expectedDatabaseName)) throw new Error('Refusing integration test: database name must end with _test.');
    pool = new Pool({ connectionString: databaseUrl, max: 8, connectionTimeoutMillis: 5000 });
    const identity = await pool.query<{ database_name: string; in_recovery: boolean }>('SELECT current_database() AS database_name, pg_is_in_recovery() AS in_recovery');
    if (identity.rows[0]?.database_name !== expectedDatabaseName || identity.rows[0]?.in_recovery !== false)
      throw new Error('Refusing integration test: database identity or primary role mismatch.');
    const installed = await pool.query<{ function_exists: boolean }>(`SELECT to_regprocedure('append_recovery_witness_lifecycle_event(uuid,character varying,bigint,character varying,character varying,character varying,character varying,jsonb,timestamp with time zone,bigint,character varying)') IS NOT NULL AS function_exists`);
    if (!installed.rows[0]?.function_exists) throw new Error('Stage 221 migration is not installed in the dedicated test database.');
    ledger = new RecoveryWitnessLifecyclePostgresLedger(pool);
  });
  afterAll(async () => { await pool?.end(); });

  it('persists a signed lifecycle event and recognizes an exact retry after pool recreation', async () => {
    const input = makeInput(`stage221-${randomUUID()}`);
    const first = await ledger.appendVerifiedBatch(input);
    expect(first.status).toBe('ADVANCED');
    await pool!.end(); pool = new Pool({ connectionString: databaseUrl, max: 2, connectionTimeoutMillis: 5000 });
    ledger = new RecoveryWitnessLifecyclePostgresLedger(pool);
    const retry = await ledger.appendVerifiedBatch(input);
    expect(retry.status).toBe('IDEMPOTENT_REPLAY');
    const rows = await pool.query<{ count: string; generation: string }>(`SELECT count(*)::text AS count, max(generation)::text AS generation
      FROM recovery_witness_lifecycle_events WHERE authority_id = $1`, [input.authority.authorityId]);
    expect(rows.rows[0]).toEqual({ count: '1', generation: '1' });
  });

  it('rejects UPDATE and DELETE against the append-only lifecycle event ledger', async () => {
    const input = makeInput(`stage221-${randomUUID()}`);
    await ledger.appendVerifiedBatch(input);
    await expect(pool!.query('UPDATE recovery_witness_lifecycle_events SET action = $2 WHERE authority_id = $1',
      [input.authority.authorityId, 'REVOKE'])).rejects.toThrow(/permanent and append-only/);
    await expect(pool!.query('DELETE FROM recovery_witness_lifecycle_events WHERE authority_id = $1',
      [input.authority.authorityId])).rejects.toThrow(/permanent and append-only/);
  });
});