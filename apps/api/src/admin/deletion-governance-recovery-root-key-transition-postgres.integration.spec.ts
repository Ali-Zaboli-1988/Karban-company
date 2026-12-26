import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  hashRecoveryGovernanceRootKeyTransition,
  recoveryGovernanceRootKeyFingerprint,
  signableRecoveryGovernanceRootKeyTransitionNewRootProof,
  signableRecoveryGovernanceRootKeyTransitionOldRoot,
  type SignedRecoveryGovernanceRootKeyTransition,
} from './deletion-governance-recovery-root-key-transition.js';
import {
  RECOVERY_ROOT_TRANSITION_GENESIS_HASH,
  RecoveryRootKeyTransitionPostgresStore,
} from './deletion-governance-recovery-root-key-transition-postgres.js';

const databaseUrl = process.env.KARBAN_RECOVERY_ROOT_TRANSITION_TEST_DATABASE_URL;
const databaseName = process.env.KARBAN_RECOVERY_ROOT_TRANSITION_TEST_DATABASE_NAME;
const primaryDatabaseUrl = process.env.KARBAN_RECOVERY_ROOT_TRANSITION_PRIMARY_DATABASE_URL;
const enabled = Boolean(databaseUrl || databaseName || primaryDatabaseUrl);
const NOW = '2026-12-26T12:00:00.000Z';
let pool: Pool | undefined;
let primaryPool: Pool | undefined;

function fixture() {
  const authorityId = `stage236-${randomUUID()}`;
  const roots = [generateKeyPairSync('ed25519'), generateKeyPairSync('ed25519'), generateKeyPairSync('ed25519')];
  const pem = (index: number) => roots[index].publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const transitions: SignedRecoveryGovernanceRootKeyTransition[] = [];
  for (let index = 0; index < 2; index += 1) {
    const oldPem = pem(index); const newPem = pem(index + 1);
    const transition: SignedRecoveryGovernanceRootKeyTransition = {
      version: 1, authorityId, generation: index + 1,
      previousTransitionHash: index === 0 ? RECOVERY_ROOT_TRANSITION_GENESIS_HASH : hashRecoveryGovernanceRootKeyTransition(transitions[index - 1]),
      oldRootKeyId: `root-${index}`, oldRootFingerprint: recoveryGovernanceRootKeyFingerprint(oldPem),
      newRootKeyId: `root-${index + 1}`, newRootPublicKeyPem: newPem,
      newRootFingerprint: recoveryGovernanceRootKeyFingerprint(newPem),
      issuedAt: '2026-12-25T00:00:00.000Z', notBefore: '2026-12-25T01:00:00.000Z',
      expiresAt: '2026-12-27T00:00:00.000Z', oldRootSignatureBase64: '', newRootProofBase64: '',
    };
    transition.oldRootSignatureBase64 = sign(null, Buffer.from(signableRecoveryGovernanceRootKeyTransitionOldRoot(transition)), roots[index].privateKey).toString('base64');
    transition.newRootProofBase64 = sign(null, Buffer.from(signableRecoveryGovernanceRootKeyTransitionNewRootProof(transition)), roots[index + 1].privateKey).toString('base64');
    transitions.push(transition);
  }
  return { authorityId, initialRootKeyId: 'root-0', initialRootPublicKeyPem: pem(0), transitions };
}

function readInput(input: ReturnType<typeof fixture>) {
  const last = input.transitions[input.transitions.length - 1];
  return { authorityId: input.authorityId, initialRootKeyId: input.initialRootKeyId,
    initialRootPublicKeyPem: input.initialRootPublicKeyPem, initialGeneration: 0,
    initialTransitionHash: RECOVERY_ROOT_TRANSITION_GENESIS_HASH, expectedTerminalGeneration: input.transitions.length,
    expectedTerminalTransitionHash: hashRecoveryGovernanceRootKeyTransition(last), now: NOW };
}

describe.skipIf(!enabled)('durable recovery root-key transition PostgreSQL store — Stage 236', () => {
  beforeAll(async () => {
    if (!databaseUrl || !databaseName || !primaryDatabaseUrl) throw new Error('Stage 236 trust-store and primary database URLs plus the trust-store name are required.');
    if (!/^[a-z0-9_]+_test$/i.test(databaseName)) throw new Error('Refusing Stage 236 integration test: database name must end with _test.');
    pool = new Pool({ connectionString: databaseUrl, max: 8, connectionTimeoutMillis: 5000 });
    primaryPool = new Pool({ connectionString: primaryDatabaseUrl, max: 2, connectionTimeoutMillis: 5000 });
    const identitySql = 'SELECT current_database() AS database_name, inet_server_addr()::text AS server_address, inet_server_port() AS server_port, pg_is_in_recovery() AS in_recovery';
    const [identity, primaryIdentity] = await Promise.all([pool.query<{ database_name: string; server_address: string; server_port: number; in_recovery: boolean }>(identitySql),
      primaryPool.query<{ database_name: string; server_address: string; server_port: number; in_recovery: boolean }>(identitySql)]);
    const row = identity.rows[0]; const primary = primaryIdentity.rows[0];
    if (!row || !primary || row.database_name !== databaseName || row.in_recovery || primary.in_recovery
      || `${row.server_address}:${row.server_port}` === `${primary.server_address}:${primary.server_port}`)
      throw new Error('Refusing Stage 236 integration test: trust-store and application database endpoints must be distinct primaries.');
    const exists = await pool.query<{ exists: boolean }>(`SELECT to_regclass('public.recovery_root_key_transitions') IS NOT NULL AS exists`);
    if (exists.rows[0]?.exists) throw new Error('Refusing Stage 236 integration test: migration 0005 already exists; use a fresh isolated database.');
    const migration = readFileSync(new URL('../../../../database/recovery-anchor-store/migrations/0005_recovery_root_key_transition_history.sql', import.meta.url), 'utf8');
    await pool.query(migration);
  }, 30_000);
  afterAll(async () => { await Promise.all([pool?.end(), primaryPool?.end()]); });

  it('persists a cross-signed chain, survives pool recreation and verifies the independently pinned terminal anchor', async () => {
    const input = fixture(); const store = new RecoveryRootKeyTransitionPostgresStore(pool!);
    const firstHash = hashRecoveryGovernanceRootKeyTransition(input.transitions[0]);
    const first = { ...readInput(input), expectedTerminalGeneration: 1, expectedTerminalTransitionHash: firstHash,
      expectedPreviousGeneration: 0, expectedPreviousTransitionHash: RECOVERY_ROOT_TRANSITION_GENESIS_HASH,
      transitions: input.transitions.slice(0, 1) };
    expect((await store.appendVerifiedHistory(first)).status).toBe('ADVANCED');
    const second = { ...readInput(input), expectedPreviousGeneration: 1, expectedPreviousTransitionHash: firstHash,
      transitions: input.transitions };
    expect((await store.appendVerifiedHistory(second)).status).toBe('ADVANCED');
    await pool!.end(); pool = new Pool({ connectionString: databaseUrl!, max: 4, connectionTimeoutMillis: 5000 });
    const loaded = await new RecoveryRootKeyTransitionPostgresStore(pool!).loadVerifiedHistory(readInput(input));
    expect(loaded.status).toBe('VERIFIED');
    expect(loaded.terminalRoot?.keyId).toBe('root-2');
    expect(loaded.historicalRootIntervals).toHaveLength(3);
  });

  it('allows exact replay without changing the append-only head', async () => {
    const input = fixture(); const store = new RecoveryRootKeyTransitionPostgresStore(pool!);
    const hash = hashRecoveryGovernanceRootKeyTransition(input.transitions[1]);
    const initialAppend = { ...readInput(input), expectedPreviousGeneration: 0,
      expectedPreviousTransitionHash: RECOVERY_ROOT_TRANSITION_GENESIS_HASH, transitions: input.transitions };
    expect((await store.appendVerifiedHistory(initialAppend)).status).toBe('ADVANCED');
    const replay = { ...readInput(input), expectedPreviousGeneration: 2, expectedPreviousTransitionHash: hash,
      transitions: input.transitions };
    expect((await store.appendVerifiedHistory(replay)).status).toBe('IDEMPOTENT_REPLAY');
    expect((await store.appendVerifiedHistory(replay)).status).toBe('IDEMPOTENT_REPLAY');
  });

  it('rejects a stale external head, a fork, a tampered signature and a wrong terminal pin', async () => {
    const input = fixture(); const store = new RecoveryRootKeyTransitionPostgresStore(pool!);
    const hash = hashRecoveryGovernanceRootKeyTransition(input.transitions[1]);
    const request = { ...readInput(input), expectedPreviousGeneration: 0,
      expectedPreviousTransitionHash: RECOVERY_ROOT_TRANSITION_GENESIS_HASH, transitions: input.transitions };
    await expect(store.appendVerifiedHistory({ ...request, expectedPreviousTransitionHash: 'f'.repeat(64) })).rejects.toThrow();
    const fork = fixture(); fork.transitions[1].previousTransitionHash = 'f'.repeat(64);
    await expect(store.appendVerifiedHistory({ ...request, transitions: fork.transitions,
      expectedTerminalTransitionHash: hashRecoveryGovernanceRootKeyTransition(fork.transitions[1]) })).rejects.toThrow();
    const forged = fixture(); forged.transitions[0].oldRootSignatureBase64 = Buffer.alloc(64).toString('base64');
    await expect(store.appendVerifiedHistory({ ...request, transitions: forged.transitions,
      expectedTerminalTransitionHash: hashRecoveryGovernanceRootKeyTransition(forged.transitions[1]) })).rejects.toThrow();
    await expect(store.loadVerifiedHistory({ ...readInput(input), expectedTerminalTransitionHash: 'e'.repeat(64) })).resolves.toMatchObject({ status: 'REJECTED' });
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
  });

  it('enforces append-only rows and rejects stale direct append CAS', async () => {
    const input = fixture(); const store = new RecoveryRootKeyTransitionPostgresStore(pool!);
    const hash = hashRecoveryGovernanceRootKeyTransition(input.transitions[0]);
    await store.appendVerifiedHistory({ ...readInput(input), expectedTerminalGeneration: 1,
      expectedTerminalTransitionHash: hash, expectedPreviousGeneration: 0,
      expectedPreviousTransitionHash: RECOVERY_ROOT_TRANSITION_GENESIS_HASH, transitions: input.transitions.slice(0, 1) });
    await expect(pool!.query('UPDATE recovery_root_key_transitions SET transition_hash = $2 WHERE authority_id = $1',
      [input.authorityId, 'f'.repeat(64)])).rejects.toThrow(/append-only/);
    await expect(pool!.query('DELETE FROM recovery_root_key_transitions WHERE authority_id = $1',
      [input.authorityId])).rejects.toThrow(/append-only/);
    await expect(pool!.query(`SELECT append_recovery_root_key_transition(
      $1::varchar, 2::bigint, $2::varchar, $3::varchar, $4::jsonb, 0::bigint, $5::varchar)`,
      [input.authorityId, hash, 'f'.repeat(64), JSON.stringify({ ...input.transitions[0], generation: 2, previousTransitionHash: hash }), RECOVERY_ROOT_TRANSITION_GENESIS_HASH]))
      .rejects.toThrow(/CAS or chain continuity failed/);
    const loaded = await store.loadVerifiedHistory({ ...readInput(input), expectedTerminalGeneration: 1,
      expectedTerminalTransitionHash: hash });
    expect(loaded.status).toBe('VERIFIED');
  });
});