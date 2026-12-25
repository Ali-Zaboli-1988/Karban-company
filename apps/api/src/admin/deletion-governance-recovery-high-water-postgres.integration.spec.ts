import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashRecoveryCheckpoint, type RecoveryCheckpoint, type TrustedRecoverySigner } from './deletion-governance-recovery-checkpoint-verifier.js';
import { RecoveryHighWaterPostgresAdapter } from './deletion-governance-recovery-high-water-postgres-adapter.js';

const databaseUrl = process.env.KARBAN_HIGH_WATER_TEST_DATABASE_URL;
const expectedDatabaseName = process.env.KARBAN_HIGH_WATER_TEST_DATABASE_NAME;
const enabled = Boolean(databaseUrl || expectedDatabaseName);
const pair = generateKeyPairSync('ed25519');
const publicKeyPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const poolSize = 12;
let pool: Pool | undefined;
let adapter: RecoveryHighWaterPostgresAdapter;
let authorityId: string;
const trustedSigners: Readonly<Record<string, TrustedRecoverySigner>> = {
  'high-water-test-key': { authorityId: '', publicKeyPem, active: true },
};

function makeCheckpoint(id = randomUUID()): RecoveryCheckpoint {
  const value: RecoveryCheckpoint = {
    checkpointId: id, authorityId, generation: 1, parentHash: '0'.repeat(64),
    ledgerHash: 'a'.repeat(64), createdAt: new Date().toISOString(),
    keyId: 'high-water-test-key', signatureBase64: '',
  };
  const canonical = JSON.stringify({ authorityId: value.authorityId, checkpointId: value.checkpointId,
    createdAt: new Date(value.createdAt).toISOString(), generation: value.generation,
    keyId: value.keyId, ledgerHash: value.ledgerHash, parentHash: value.parentHash, version: 1 });
  value.signatureBase64 = sign(null, Buffer.from(`KARBANCO:RECOVERY-CHECKPOINT:V1\n${canonical}`), pair.privateKey).toString('base64');
  return value;
}
function makeInput(value: RecoveryCheckpoint) {
  return {
    checkpoint: value, trustedSigners: { 'high-water-test-key': { ...trustedSigners['high-water-test-key'], authorityId } },
    observation: { observationId: randomUUID(), sourceId: 'dedicated-high-water-test-witness',
      authorityId, generation: 1, checkpointHash: hashRecoveryCheckpoint(value), observedAt: new Date().toISOString() },
    currentHead: null, expectedHead: { generation: 0, checkpointHash: '0'.repeat(64) }, history: [],
  };
}

describe.skipIf(!enabled)('recovery high-water PostgreSQL integration — Stage 214', () => {
  beforeAll(async () => {
    if (!databaseUrl || !expectedDatabaseName) {
      throw new Error('Set both KARBAN_HIGH_WATER_TEST_DATABASE_URL and KARBAN_HIGH_WATER_TEST_DATABASE_NAME.');
    }
    if (!/^[a-z0-9_]+_test$/i.test(expectedDatabaseName)) {
      throw new Error('Refusing integration test: expected database name must end with _test.');
    }
    pool = new Pool({ connectionString: databaseUrl, max: poolSize, connectionTimeoutMillis: 5000 });
    const identity = await pool.query<{ database_name: string; in_recovery: boolean }>(
      'SELECT current_database() AS database_name, pg_is_in_recovery() AS in_recovery',
    );
    if (identity.rows[0]?.database_name !== expectedDatabaseName || identity.rows[0]?.in_recovery !== false) {
      throw new Error('Refusing integration test: connected database identity or primary role did not match explicit test expectations.');
    }
    const installed = await pool.query<{ function_exists: boolean }>(
      `SELECT to_regprocedure('append_recovery_high_water_event(character varying,bigint,character varying,bigint,uuid,character varying,character varying,character varying,character varying,timestamp with time zone)') IS NOT NULL AS function_exists`,
    );
    if (!installed.rows[0]?.function_exists) throw new Error('Stage 213 high-water migration is not installed in the dedicated test database.');
    adapter = new RecoveryHighWaterPostgresAdapter(pool);
  });

  afterAll(async () => { await pool?.end(); });

  it('serializes eight identical concurrent append attempts into one durable event', async () => {
    authorityId = `stage214-${randomUUID()}`;
    const value = makeCheckpoint();
    const attempts = await Promise.allSettled(Array.from({ length: 8 }, () => adapter.append(makeInput(value))));
    const successes = attempts.filter((item) => item.status === 'fulfilled');
    const failures = attempts.filter((item) => item.status === 'rejected');
    expect(successes).toHaveLength(8);
    expect(failures).toHaveLength(0);
    expect(successes.filter((item) => item.status === 'fulfilled' && item.value.status === 'ADVANCED')).toHaveLength(1);
    expect(successes.filter((item) => item.status === 'fulfilled' && item.value.status === 'IDEMPOTENT_REPLAY')).toHaveLength(7);
    const count = await pool!.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM recovery_high_water_events WHERE authority_id = $1', [authorityId],
    );
    expect(count.rows[0]?.count).toBe('1');
  });

  it('retains the high-water head after closing and recreating the connection pool', async () => {
    authorityId = `stage214-${randomUUID()}`;
    const value = makeCheckpoint();
    const result = await adapter.append(makeInput(value));
    expect(result.status).toBe('ADVANCED');
    await pool!.end();
    pool = new Pool({ connectionString: databaseUrl, max: 2, connectionTimeoutMillis: 5000 });
    adapter = new RecoveryHighWaterPostgresAdapter(pool);
    const persisted = await pool.query<{ generation: string; checkpoint_id: string; checkpoint_hash: string }>(
      'SELECT generation::text, checkpoint_id::text, checkpoint_hash FROM recovery_high_water_heads WHERE authority_id = $1',
      [authorityId],
    );
    expect(persisted.rows).toEqual([{ generation: '1', checkpoint_id: value.checkpointId, checkpoint_hash: hashRecoveryCheckpoint(value) }]);
  });
});