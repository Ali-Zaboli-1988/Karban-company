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
import { RecoveryRootTransitionWitnessChallengeArchivePostgresStore } from './deletion-governance-recovery-root-transition-witness-challenge-archive-postgres.js';

const databaseUrl = process.env.KARBAN_RECOVERY_ROOT_WITNESS_TEST_DATABASE_URL;
const databaseName =
  process.env.KARBAN_RECOVERY_ROOT_WITNESS_TEST_DATABASE_NAME;
const primaryDatabaseUrl =
  process.env.KARBAN_RECOVERY_ROOT_WITNESS_PRIMARY_DATABASE_URL;
const enabled = Boolean(databaseUrl || databaseName || primaryDatabaseUrl);
const NOW = '2026-12-26T12:00:00.000Z';
let pool: Pool | undefined;
let primaryPool: Pool | undefined;

function fixture(
  rootTransitionGeneration = 0,
  rootTransitionHash = RECOVERY_ROOT_TRANSITION_WITNESS_GENESIS_HASH,
) {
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
    rootTransitionGeneration,
    rootTransitionHash,
    challengeNonce: nonce,
    issuedAt: '2026-12-26T12:00:00.000Z',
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
    expectedRootTransitionGeneration: input.checkpoint.rootTransitionGeneration,
    expectedRootTransitionHash: input.checkpoint.rootTransitionHash,
    checkpoint: input.checkpoint,
    trustedWitnesses: input.trustedWitnesses,
    minimumApprovals: 2,
    now: NOW,
  };
}

async function issueChallenge(
  store: RecoveryRootTransitionWitnessPostgresStore,
  input: ReturnType<typeof fixture>,
  expiresAt = '2026-12-26T12:04:00.000Z',
) {
  return store.issueChallenge({
    authorityId: input.authorityId,
    expectedWitnessGeneration: 0,
    expectedPreviousWitnessHash: RECOVERY_ROOT_TRANSITION_WITNESS_GENESIS_HASH,
    expectedRootTransitionGeneration: input.checkpoint.rootTransitionGeneration,
    expectedRootTransitionHash: input.checkpoint.rootTransitionHash,
    challengeNonce: input.nonce,
    issuedAt: '2026-12-26T12:00:00.000Z',
    expiresAt,
    now: NOW,
  });
}

describe.skipIf(!enabled)(
  'independent recovery root-transition witness PostgreSQL store — Stages 241–242',
  () => {
    beforeAll(async () => {
      if (!databaseUrl || !databaseName || !primaryDatabaseUrl)
        throw new Error(
          'Stage 242 witness and primary database URLs plus the witness database name are required.',
        );
      if (!/^[a-z0-9_]+_test$/i.test(databaseName))
        throw new Error(
          'Refusing Stage 242 integration test: database name must end with _test.',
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
          'Refusing Stage 242 integration test: witness and application databases must be distinct primary endpoints.',
        );
      const exists = await pool.query<{ exists: boolean }>(
        `SELECT to_regclass('public.recovery_root_transition_witness_checkpoints') IS NOT NULL AS exists`,
      );
      if (exists.rows[0]?.exists)
        throw new Error(
          'Refusing Stage 242 integration test: migration 0006 already exists; use a fresh isolated database.',
        );
      const migration = readFileSync(
        new URL(
          '../../../../database/recovery-anchor-store/migrations/0006_independent_root_transition_witness_checkpoints.sql',
          import.meta.url,
        ),
        'utf8',
      );
      await pool.query(migration);
      const challengeMigration = readFileSync(
        new URL(
          '../../../../database/recovery-anchor-store/migrations/0007_single_use_root_transition_witness_challenges.sql',
          import.meta.url,
        ),
        'utf8',
      );
      await pool.query(challengeMigration);
      const archiveMigration = readFileSync(
        new URL(
          '../../../../database/recovery-anchor-store/migrations/0008_recovery_root_transition_witness_challenge_archives.sql',
          import.meta.url,
        ),
        'utf8',
      );
      await pool.query(archiveMigration);
    }, 30_000);
    afterAll(async () => {
      await Promise.all([pool?.end(), primaryPool?.end()]);
    });

    it('persists a quorum-approved checkpoint and survives pool recreation', async () => {
      const input = fixture();
      const store = new RecoveryRootTransitionWitnessPostgresStore(pool!);
      await issueChallenge(store, input);
      expect((await store.append(appendInput(input))).status).toBe('ADVANCED');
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
      const duplicateConsume = await pool!.query<{ consumed: boolean }>(
        `SELECT consume_recovery_root_transition_witness_challenge(
          $1, 1, $2, 0, $3, $4, $5, $6::timestamptz, $7::timestamptz, $8::timestamptz
        ) AS consumed`,
        [
          input.authorityId,
          RECOVERY_ROOT_TRANSITION_WITNESS_GENESIS_HASH,
          RECOVERY_ROOT_TRANSITION_WITNESS_GENESIS_HASH,
          input.nonce,
          input.checkpoint.checkpointHash,
          input.checkpoint.issuedAt,
          input.checkpoint.expiresAt,
          NOW,
        ],
      );
      expect(duplicateConsume.rows[0]?.consumed).toBe(false);
    });

    it('supports exact idempotent replay but rejects stale expected-generation CAS', async () => {
      const input = fixture();
      const store = new RecoveryRootTransitionWitnessPostgresStore(pool!);
      await issueChallenge(store, input);
      expect((await store.append(appendInput(input))).status).toBe('ADVANCED');
      expect((await store.append(appendInput(input))).status).toBe(
        'IDEMPOTENT_REPLAY',
      );
      const expiredReplay = await store.append({
        ...appendInput(input),
        now: '2026-12-26T12:10:00.000Z',
      });
      expect(expiredReplay.status).toBe('IDEMPOTENT_REPLAY');

      const staleAppend = store.append({
        ...appendInput(input),
        expectedWitnessGeneration: 1,
        expectedPreviousWitnessHash: input.checkpoint.checkpointHash,
      });
      await expect(staleAppend).rejects.toThrow();
    });

    it('requires an issued, unexpired, anchor-bound challenge and consumes it exactly once', async () => {
      const input = fixture();
      const store = new RecoveryRootTransitionWitnessPostgresStore(pool!);
      await expect(store.append(appendInput(input))).rejects.toThrow();
      await issueChallenge(store, input, '2026-12-26T12:01:00.000Z');
      await expect(
        store.append({
          ...appendInput(input),
          now: '2026-12-26T12:02:00.000Z',
        }),
      ).rejects.toThrow(/challenge/);
      const row = await pool!.query<{ consumed_at: Date | null }>(
        'SELECT consumed_at FROM recovery_root_transition_witness_challenges WHERE authority_id = $1 AND challenge_nonce = $2',
        [input.authorityId, input.nonce],
      );
      expect(row.rows[0]?.consumed_at).toBeNull();
    });

    it('requires the signed checkpoint validity window to match the persisted challenge exactly', async () => {
      const input = fixture();
      const store = new RecoveryRootTransitionWitnessPostgresStore(pool!);
      await issueChallenge(store, input, '2026-12-26T12:03:00.000Z');
      await expect(store.append(appendInput(input))).rejects.toThrow(
        /challenge/,
      );
    });

    it('allows a new witness checkpoint to pin a later verified root-transition head without rolling back', async () => {
      const nextRootHash = 'd'.repeat(64);
      const input = fixture(1, nextRootHash);
      const store = new RecoveryRootTransitionWitnessPostgresStore(pool!);
      await issueChallenge(store, input);
      expect((await store.append(appendInput(input))).status).toBe('ADVANCED');
      await expect(store.loadHead(input.authorityId)).resolves.toMatchObject({
        generation: 1,
        rootTransitionGeneration: 1,
        rootTransitionHash: nextRootHash,
      });
      await expect(
        store.issueChallenge({
          authorityId: input.authorityId,
          expectedWitnessGeneration: 1,
          expectedPreviousWitnessHash: input.checkpoint.checkpointHash,
          expectedRootTransitionGeneration: 0,
          expectedRootTransitionHash:
            RECOVERY_ROOT_TRANSITION_WITNESS_GENESIS_HASH,
          challengeNonce: randomBytes(32).toString('hex'),
          issuedAt: NOW,
          expiresAt: '2026-12-26T12:04:00.000Z',
          now: NOW,
        }),
      ).rejects.toThrow(/challenge_external_anchor_mismatch/);
    });

    it('archives expired challenges as a verifiable immutable batch without deleting source rows', async () => {
      const input = fixture();
      const witnessStore = new RecoveryRootTransitionWitnessPostgresStore(
        pool!,
      );
      const archiveStore =
        new RecoveryRootTransitionWitnessChallengeArchivePostgresStore(pool!);
      await issueChallenge(witnessStore, input);
      const archived = await archiveStore.archiveExpiredChallenges({
        authorityId: input.authorityId,
        expectedArchiveGeneration: 0,
        expectedPreviousArchiveHash: '0'.repeat(64),
        cutoffAt: '2026-12-26T12:05:00.000Z',
        createdAt: '2026-12-26T12:10:00.000Z',
        now: '2026-12-26T12:10:00.000Z',
      });
      expect(archived.status).toBe('ARCHIVED');
      expect(archived.bundle?.entryCount).toBe(1);
      await expect(
        archiveStore.loadHistory(
          input.authorityId,
          1,
          archived.bundle!.archiveHash,
          '2026-12-26T12:10:00.000Z',
        ),
      ).resolves.toMatchObject({
        generation: 1,
        archiveHash: archived.bundle?.archiveHash,
        bundles: [{ entryCount: 1 }],
      });
      const source = await pool!.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM recovery_root_transition_witness_challenges WHERE authority_id = $1',
        [input.authorityId],
      );
      expect(source.rows[0]?.count).toBe('1');
    });

    it('archives multiple pages in a contiguous hash chain and returns NOOP when exhausted', async () => {
      const input = fixture();
      const second = { ...input, nonce: randomBytes(32).toString('hex') };
      const witnessStore = new RecoveryRootTransitionWitnessPostgresStore(
        pool!,
      );
      const archiveStore =
        new RecoveryRootTransitionWitnessChallengeArchivePostgresStore(pool!);
      await issueChallenge(witnessStore, input);
      await issueChallenge(witnessStore, second);
      const first = await archiveStore.archiveExpiredChallenges({
        authorityId: input.authorityId,
        expectedArchiveGeneration: 0,
        expectedPreviousArchiveHash: '0'.repeat(64),
        cutoffAt: '2026-12-26T12:05:00.000Z',
        createdAt: '2026-12-26T12:10:00.000Z',
        now: '2026-12-26T12:10:00.000Z',
        limit: 1,
      });
      expect(first.status).toBe('ARCHIVED');
      const secondBatch = await archiveStore.archiveExpiredChallenges({
        authorityId: input.authorityId,
        expectedArchiveGeneration: 1,
        expectedPreviousArchiveHash: first.bundle!.archiveHash,
        cutoffAt: '2026-12-26T12:05:00.000Z',
        createdAt: '2026-12-26T12:10:01.000Z',
        now: '2026-12-26T12:10:01.000Z',
        limit: 1,
      });
      expect(secondBatch.status).toBe('ARCHIVED');
      await expect(
        archiveStore.loadHistory(
          input.authorityId,
          2,
          secondBatch.bundle!.archiveHash,
          '2026-12-26T12:10:02.000Z',
        ),
      ).resolves.toMatchObject({
        generation: 2,
        bundles: [{ entryCount: 1 }, { entryCount: 1 }],
      });
      await expect(
        archiveStore.archiveExpiredChallenges({
          authorityId: input.authorityId,
          expectedArchiveGeneration: 2,
          expectedPreviousArchiveHash: secondBatch.bundle!.archiveHash,
          cutoffAt: '2026-12-26T12:05:00.000Z',
          createdAt: '2026-12-26T12:10:03.000Z',
          now: '2026-12-26T12:10:03.000Z',
          limit: 1,
        }),
      ).resolves.toMatchObject({ status: 'NOOP', bundle: null });
    });

    it('does not archive challenges newer than the requested expiry cutoff', async () => {
      const input = fixture();
      const witnessStore = new RecoveryRootTransitionWitnessPostgresStore(
        pool!,
      );
      const archiveStore =
        new RecoveryRootTransitionWitnessChallengeArchivePostgresStore(pool!);
      await issueChallenge(witnessStore, input);
      await expect(
        archiveStore.archiveExpiredChallenges({
          authorityId: input.authorityId,
          expectedArchiveGeneration: 0,
          expectedPreviousArchiveHash: '0'.repeat(64),
          cutoffAt: '2026-12-26T12:00:00.000Z',
          createdAt: '2026-12-26T12:10:00.000Z',
          now: '2026-12-26T12:10:00.000Z',
        }),
      ).resolves.toMatchObject({ status: 'NOOP', bundle: null });
    });

    it('rejects stale archive high-water and enforces archive batch/item immutability', async () => {
      const input = fixture();
      const witnessStore = new RecoveryRootTransitionWitnessPostgresStore(
        pool!,
      );
      const archiveStore =
        new RecoveryRootTransitionWitnessChallengeArchivePostgresStore(pool!);
      await issueChallenge(witnessStore, input);
      const archived = await archiveStore.archiveExpiredChallenges({
        authorityId: input.authorityId,
        expectedArchiveGeneration: 0,
        expectedPreviousArchiveHash: '0'.repeat(64),
        cutoffAt: '2026-12-26T12:05:00.000Z',
        createdAt: '2026-12-26T12:10:00.000Z',
        now: '2026-12-26T12:10:00.000Z',
      });
      await expect(
        archiveStore.archiveExpiredChallenges({
          authorityId: input.authorityId,
          expectedArchiveGeneration: 0,
          expectedPreviousArchiveHash: '0'.repeat(64),
          cutoffAt: '2026-12-26T12:05:00.000Z',
          createdAt: '2026-12-26T12:10:01.000Z',
          now: '2026-12-26T12:10:01.000Z',
        }),
      ).rejects.toThrow(/archive_external_high_water_mismatch/);
      await expect(
        pool!.query(
          'UPDATE recovery_root_transition_witness_challenge_archive_batches SET archive_hash = $3 WHERE authority_id = $1 AND generation = $2',
          [input.authorityId, 1, 'f'.repeat(64)],
        ),
      ).rejects.toThrow(/append-only/);
      await expect(
        pool!.query(
          'DELETE FROM recovery_root_transition_witness_challenge_archive_items WHERE authority_id = $1',
          [input.authorityId],
        ),
      ).rejects.toThrow(/append-only/);
      await expect(
        pool!.query(
          'TRUNCATE recovery_root_transition_witness_challenge_archive_batches, recovery_root_transition_witness_challenge_archive_items, recovery_root_transition_witness_challenge_archive_heads',
        ),
      ).rejects.toThrow(/append-only/);
      expect(archived.status).toBe('ARCHIVED');
    });

    it('rejects tampered quorum data and enforces append-only checkpoint rows', async () => {
      const input = fixture();
      const store = new RecoveryRootTransitionWitnessPostgresStore(pool!);
      await issueChallenge(store, input);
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
      await expect(
        pool!.query(
          'DELETE FROM recovery_root_transition_witness_challenges WHERE authority_id = $1',
          [input.authorityId],
        ),
      ).rejects.toThrow(/cannot be deleted/);
      await expect(
        pool!.query(
          "UPDATE recovery_root_transition_witness_challenges SET expires_at = expires_at + interval '1 minute' WHERE authority_id = $1",
          [input.authorityId],
        ),
      ).rejects.toThrow(/immutable consume transition/);
      await expect(
        pool!.query('TRUNCATE recovery_root_transition_witness_challenges'),
      ).rejects.toThrow(/cannot truncate/);
    });
  },
);
