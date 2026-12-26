import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  RECOVERY_ROOT_TRANSITION_WITNESS_GENESIS_HASH,
  hashRecoveryRootTransitionWitnessCheckpoint,
  signRecoveryRootTransitionWitnessAttestation,
  type RecoveryRootTransitionWitnessStatement,
  type SignedRecoveryRootTransitionWitnessCheckpoint,
  type TrustedRecoveryRootTransitionWitness,
} from './deletion-governance-recovery-root-transition-witness.js';
import { RecoveryRootTransitionWitnessPostgresStore } from './deletion-governance-recovery-root-transition-witness-postgres.js';

const databaseUrl = process.env.KARBAN_RECOVERY_ROOT_WITNESS_TEST_DATABASE_URL;
const databaseName =
  process.env.KARBAN_RECOVERY_ROOT_WITNESS_TEST_DATABASE_NAME;
const primaryDatabaseUrl =
  process.env.KARBAN_RECOVERY_ROOT_WITNESS_PRIMARY_DATABASE_URL;
const enabled = Boolean(databaseUrl || databaseName || primaryDatabaseUrl);
const NOW = '2026-12-26T12:00:00.000Z';
let pool: Pool | undefined;
let primaryPool: Pool | undefined;

function fixture() {
  const authorityId = `stage239-${randomBytes(8).toString('hex')}`;
  const nonce = randomBytes(32).toString('hex');
  const witnessKeys = [
    generateKeyPairSync('ed25519'),
    generateKeyPairSync('ed25519'),
  ];
  const trustedWitnesses: TrustedRecoveryRootTransitionWitness[] =
    witnessKeys.map((pair, index) => ({
      witnessId: `witness-${index + 1}`,
      authorityId,
      keyId: `key-${index + 1}`,
      publicKeyPem: pair.publicKey
        .export({ type: 'spki', format: 'pem' })
        .toString(),
      active: true,
      validFrom: '2026-12-25T00:00:00.000Z',
      validUntil: null,
    }));
  const statement: RecoveryRootTransitionWitnessStatement = {
    version: 1,
    authorityId,
    witnessGeneration: 1,
    previousWitnessHash: RECOVERY_ROOT_TRANSITION_WITNESS_GENESIS_HASH,
    rootTransitionGeneration: 0,
    rootTransitionHash: RECOVERY_ROOT_TRANSITION_WITNESS_GENESIS_HASH,
    challengeNonce: nonce,
    issuedAt: '2026-12-26T11:59:00.000Z',
    expiresAt: '2026-12-26T12:04:00.000Z',
  };
  const attestations = witnessKeys.map((pair, index) =>
    signRecoveryRootTransitionWitnessAttestation({
      statement,
      witnessId: `witness-${index + 1}`,
      keyId: `key-${index + 1}`,
      privateKeyPem: pair.privateKey
        .export({ type: 'pkcs8', format: 'pem' })
        .toString(),
    }),
  );
  const checkpoint = {
    ...statement,
    attestations,
    checkpointHash: '',
  } as SignedRecoveryRootTransitionWitnessCheckpoint;
  checkpoint.checkpointHash =
    hashRecoveryRootTransitionWitnessCheckpoint(checkpoint);
  return { authorityId, nonce, trustedWitnesses, checkpoint };
}

function appendInput(input: ReturnType<typeof fixture>) {
  return {
    authorityId: input.authorityId,
    expectedWitnessGeneration: 0,
    expectedPreviousWitnessHash: RECOVERY_ROOT_TRANSITION_WITNESS_GENESIS_HASH,
    expectedRootTransitionGeneration: 0,
    expectedRootTransitionHash: RECOVERY_ROOT_TRANSITION_WITNESS_GENESIS_HASH,
    checkpoint: input.checkpoint,
    trustedWitnesses: input.trustedWitnesses,
    minimumApprovals: 2,
    expectedChallengeNonce: input.nonce,
    now: NOW,
  };
}

describe.skipIf(!enabled)(
  'independent recovery root-transition witness PostgreSQL store — Stage 239',
  () => {
    beforeAll(async () => {
      if (!databaseUrl || !databaseName || !primaryDatabaseUrl)
        throw new Error(
          'Stage 239 witness and primary database URLs plus the witness database name are required.',
        );
      if (!/^[a-z0-9_]+_test$/i.test(databaseName))
        throw new Error(
          'Refusing Stage 239 integration test: database name must end with _test.',
        );
      pool = new Pool({
        connectionString: databaseUrl,
        max: 8,
        connectionTimeoutMillis: 5000,
      });
      primaryPool = new Pool({
        connectionString: primaryDatabaseUrl,
        max: 2,
        connectionTimeoutMillis: 5000,
      });
      const identitySql =
        'SELECT current_database() AS database_name, inet_server_addr()::text AS server_address, inet_server_port() AS server_port, pg_is_in_recovery() AS in_recovery';
      const [identity, primaryIdentity] = await Promise.all([
        pool.query(identitySql),
        primaryPool.query(identitySql),
      ]);
      const row = identity.rows[0];
      const primary = primaryIdentity.rows[0];
      if (
        !row ||
        !primary ||
        row.database_name !== databaseName ||
        row.in_recovery ||
        primary.in_recovery ||
        `${row.server_address}:${row.server_port}` ===
          `${primary.server_address}:${primary.server_port}`
      )
        throw new Error(
          'Refusing Stage 239 integration test: witness and application databases must be distinct primary endpoints.',
        );
      const exists = await pool.query<{ exists: boolean }>(
        `SELECT to_regclass('public.recovery_root_transition_witness_checkpoints') IS NOT NULL AS exists`,
      );
      if (exists.rows[0]?.exists)
        throw new Error(
          'Refusing Stage 239 integration test: migration 0006 already exists; use a fresh isolated database.',
        );
      const migration = readFileSync(
        new URL(
          '../../../../database/recovery-anchor-store/migrations/0006_independent_root_transition_witness_checkpoints.sql',
          import.meta.url,
        ),
        'utf8',
      );
      await pool.query(migration);
    }, 30_000);
    afterAll(async () => {
      await Promise.all([pool?.end(), primaryPool?.end()]);
    });

    it('persists a quorum-approved checkpoint and survives pool recreation', async () => {
      const input = fixture();
      expect(
        (
          await new RecoveryRootTransitionWitnessPostgresStore(pool!).append(
            appendInput(input),
          )
        ).status,
      ).toBe('ADVANCED');
      await pool!.end();
      pool = new Pool({
        connectionString: databaseUrl!,
        max: 4,
        connectionTimeoutMillis: 5000,
      });
      await expect(
        new RecoveryRootTransitionWitnessPostgresStore(pool!).loadHead(
          input.authorityId,
        ),
      ).resolves.toMatchObject({
        generation: 1,
        checkpointHash: input.checkpoint.checkpointHash,
        rootTransitionGeneration: 0,
        rootTransitionHash: RECOVERY_ROOT_TRANSITION_WITNESS_GENESIS_HASH,
      });
    });

    it('supports exact idempotent replay but rejects stale expected-generation CAS', async () => {
      const input = fixture();
      const store = new RecoveryRootTransitionWitnessPostgresStore(pool!);
      expect((await store.append(appendInput(input))).status).toBe('ADVANCED');
      expect((await store.append(appendInput(input))).status).toBe('IDEMPOTENT_REPLAY');
      expect(
        (
          await store.append({
            ...appendInput(input),
            now: '2026-12-26T12:10:00.000Z',
          })
        ).status,
      ).toBe('IDEMPOTENT_REPLAY');
      await expect(
        store.append({
          ...appendInput(input),
          expectedWitnessGeneration: 1,
          expectedPreviousWitnessHash: input.checkpoint.checkpointHash,
        }),
      )).rejects.toThrow();
    });

    it('rejects tampered quorum data and enforces append-only checkpoint rows',
      async () => {
        const input = fixture();
        const store = new RecoveryRootTransitionWitnessPostgresStore(pool!);
        const forged = {
          ...input,
          checkpoint: {
            ...input.checkpoint,
            attestations: input.checkpoint.attestations.slice(0, 1),
          },
        };
        forged.checkpoint.checkpointHash =
          hashRecoveryRootTransitionWitnessCheckpoint(forged.checkpoint);
        await expect(store.append(appendInput(forged))).rejects.toThrow();
        await store.append(appendInput(input));
        await expect(
          pool!.query(
            'UPDATE recovery_root_transition_witness_checkpoints SET checkpoint_hash = $2 WHERE authority_id = $1',
            [input.authorityId, 'f'.repeat(64)],
          ),
        ).rejects.toThrow(/append-only/);
        await expect(
          pool!.query(
            'DELETE FROM recovery_root_transition_witness_checkpoints WHERE authority_id = $1',
            [input.authorityId],
          ),
        ).rejects.toThrow(/append-only/);
      },
    },
);
