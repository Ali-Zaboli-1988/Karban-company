import type { Pool, PoolClient } from 'pg';
import {
  RECOVERY_ROOT_TRANSITION_WITNESS_GENESIS_HASH,
  hashRecoveryRootTransitionWitnessCheckpoint,
  verifyRecoveryRootTransitionWitnessCheckpoint,
  type RecoveryRootTransitionWitnessDecision,
  type SignedRecoveryRootTransitionWitnessCheckpoint,
  type TrustedRecoveryRootTransitionWitness,
} from './deletion-governance-recovery-root-transition-witness.js';

const HASH = /^[a-f0-9]{64}$/;

export class RecoveryRootTransitionWitnessStoreConflictError extends Error {
  constructor(readonly errors: string[]) {
    super(
      `recovery_root_transition_witness_store_conflict:${errors.join(',')}`,
    );
    this.name = 'RecoveryRootTransitionWitnessStoreConflictError';
  }
}

export interface RecoveryRootTransitionWitnessStoreAnchor {
  authorityId: string;
  expectedWitnessGeneration: number;
  expectedPreviousWitnessHash: string;
  expectedRootTransitionGeneration: number;
  expectedRootTransitionHash: string;
}

export interface RecoveryRootTransitionWitnessChallenge extends RecoveryRootTransitionWitnessStoreAnchor {
  witnessGeneration: number;
  previousWitnessHash: string;
  challengeNonce: string;
  issuedAt: string;
  expiresAt: string;
}

export interface RecoveryRootTransitionWitnessStoreIssueChallengeInput extends RecoveryRootTransitionWitnessStoreAnchor {
  challengeNonce: string;
  issuedAt: string;
  expiresAt: string;
  now: string;
}

export interface RecoveryRootTransitionWitnessStoreAppendInput extends RecoveryRootTransitionWitnessStoreAnchor {
  checkpoint: SignedRecoveryRootTransitionWitnessCheckpoint;
  trustedWitnesses: TrustedRecoveryRootTransitionWitness[];
  minimumApprovals: number;
  now: string;
}

interface PersistedCheckpointRow {
  authority_id: string;
  generation: string;
  previous_checkpoint_hash: string;
  checkpoint_hash: string;
  root_transition_generation: string;
  root_transition_hash: string;
  challenge_nonce: string;
  checkpoint_payload: SignedRecoveryRootTransitionWitnessCheckpoint;
}
interface PersistedHeadRow {
  authority_id: string;
  generation: string;
  checkpoint_hash: string;
  root_transition_generation: string;
  root_transition_hash: string;
}

async function readHead(
  client: Pool | PoolClient,
  authorityId: string,
): Promise<PersistedHeadRow | null> {
  const result = await client.query<PersistedHeadRow>(
    `SELECT authority_id, generation::text, checkpoint_hash, root_transition_generation::text, root_transition_hash
       FROM recovery_root_transition_witness_heads WHERE authority_id = $1`,
    [authorityId],
  );
  return result.rows[0] ?? null;
}

function validateAnchor(
  anchor: RecoveryRootTransitionWitnessStoreAnchor,
): void {
  if (
    !/^[A-Za-z0-9._:-]{1,128}$/.test(anchor.authorityId) ||
    !Number.isSafeInteger(anchor.expectedWitnessGeneration) ||
    anchor.expectedWitnessGeneration < 0 ||
    !HASH.test(anchor.expectedPreviousWitnessHash) ||
    !Number.isSafeInteger(anchor.expectedRootTransitionGeneration) ||
    anchor.expectedRootTransitionGeneration < 0 ||
    !HASH.test(anchor.expectedRootTransitionHash) ||
    (anchor.expectedWitnessGeneration === 0 &&
      anchor.expectedPreviousWitnessHash !==
        RECOVERY_ROOT_TRANSITION_WITNESS_GENESIS_HASH) ||
    (anchor.expectedRootTransitionGeneration === 0 &&
      anchor.expectedRootTransitionHash !==
        RECOVERY_ROOT_TRANSITION_WITNESS_GENESIS_HASH)
  )
    throw new RecoveryRootTransitionWitnessStoreConflictError([
      'external_anchor_invalid',
    ]);
}

export class RecoveryRootTransitionWitnessPostgresStore {
  constructor(private readonly pool: Pool) {}

  async issueChallenge(
    input: RecoveryRootTransitionWitnessStoreIssueChallengeInput,
  ): Promise<RecoveryRootTransitionWitnessChallenge> {
    validateAnchor(input);
    const issuedAt = Date.parse(input.issuedAt);
    const expiresAt = Date.parse(input.expiresAt);
    const now = Date.parse(input.now);
    if (
      !HASH.test(input.challengeNonce) ||
      !Number.isFinite(issuedAt) ||
      !Number.isFinite(expiresAt) ||
      !Number.isFinite(now) ||
      issuedAt > now + 30_000 ||
      issuedAt > now ||
      expiresAt <= now ||
      expiresAt <= issuedAt ||
      expiresAt - issuedAt > 5 * 60_000
    )
      throw new RecoveryRootTransitionWitnessStoreConflictError([
        'challenge_window_invalid',
      ]);

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const head = await readHead(client, input.authorityId);
      const currentGeneration = head ? Number(head.generation) : 0;
      const currentHash =
        head?.checkpoint_hash ?? RECOVERY_ROOT_TRANSITION_WITNESS_GENESIS_HASH;
      const currentRootGeneration = head
        ? Number(head.root_transition_generation)
        : 0;
      const currentRootHash =
        head?.root_transition_hash ??
        RECOVERY_ROOT_TRANSITION_WITNESS_GENESIS_HASH;
      if (
        currentGeneration !== input.expectedWitnessGeneration ||
        currentHash !== input.expectedPreviousWitnessHash ||
        currentRootGeneration > input.expectedRootTransitionGeneration ||
        (currentRootGeneration === input.expectedRootTransitionGeneration &&
          currentRootHash !== input.expectedRootTransitionHash)
      )
        throw new RecoveryRootTransitionWitnessStoreConflictError([
          'challenge_external_anchor_mismatch',
        ]);
      const inserted = await client.query<{ issue_status: string }>(
        `SELECT issue_recovery_root_transition_witness_challenge(
          $1::varchar, $2::bigint, $3::varchar, $4::bigint, $5::varchar, $6::varchar, $7::timestamptz, $8::timestamptz, $9::timestamptz
        ) AS issue_status`,
        [
          input.authorityId,
          input.expectedWitnessGeneration,
          input.expectedPreviousWitnessHash,
          input.expectedRootTransitionGeneration,
          input.expectedRootTransitionHash,
          input.challengeNonce,
          input.issuedAt,
          input.expiresAt,
          input.now,
        ],
      );
      if (inserted.rows[0]?.issue_status !== 'ISSUED')
        throw new RecoveryRootTransitionWitnessStoreConflictError([
          'unexpected_challenge_issue_status',
        ]);
      await client.query('COMMIT');
      return {
        authorityId: input.authorityId,
        witnessGeneration: input.expectedWitnessGeneration + 1,
        previousWitnessHash: input.expectedPreviousWitnessHash,
        expectedWitnessGeneration: input.expectedWitnessGeneration,
        expectedPreviousWitnessHash: input.expectedPreviousWitnessHash,
        expectedRootTransitionGeneration:
          input.expectedRootTransitionGeneration,
        expectedRootTransitionHash: input.expectedRootTransitionHash,
        challengeNonce: input.challengeNonce,
        issuedAt: input.issuedAt,
        expiresAt: input.expiresAt,
      };
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        /* connection is discarded */
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async loadHead(authorityId: string): Promise<{
    generation: number;
    checkpointHash: string;
    rootTransitionGeneration: number;
    rootTransitionHash: string;
  } | null> {
    if (!/^[A-Za-z0-9._:-]{1,128}$/.test(authorityId))
      throw new RecoveryRootTransitionWitnessStoreConflictError([
        'authority_invalid',
      ]);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const head = await readHead(client, authorityId);
      if (!head) {
        const count = await client.query<{ count: string }>(
          'SELECT count(*)::text AS count FROM recovery_root_transition_witness_checkpoints WHERE authority_id = $1',
          [authorityId],
        );
        if (count.rows[0]?.count !== '0')
          throw new RecoveryRootTransitionWitnessStoreConflictError([
            'head_missing_for_existing_history',
          ]);
        await client.query('COMMIT');
        return null;
      }
      const history = await client.query<PersistedCheckpointRow>(
        `SELECT authority_id, generation::text, previous_checkpoint_hash, checkpoint_hash,
                root_transition_generation::text, root_transition_hash, challenge_nonce, checkpoint_payload
           FROM recovery_root_transition_witness_checkpoints WHERE authority_id = $1 ORDER BY generation ASC`,
        [authorityId],
      );
      let previousHash = RECOVERY_ROOT_TRANSITION_WITNESS_GENESIS_HASH;
      let previousRootGeneration = 0;
      let previousRootHash = RECOVERY_ROOT_TRANSITION_WITNESS_GENESIS_HASH;
      for (let index = 0; index < history.rows.length; index += 1) {
        const row = history.rows[index];
        const generation = index + 1;
        if (
          row.authority_id !== authorityId ||
          Number(row.generation) !== generation ||
          row.previous_checkpoint_hash !== previousHash ||
          row.checkpoint_hash !==
            hashRecoveryRootTransitionWitnessCheckpoint(
              row.checkpoint_payload,
            ) ||
          row.checkpoint_payload.checkpointHash !== row.checkpoint_hash ||
          row.checkpoint_payload.witnessGeneration !== generation ||
          row.checkpoint_payload.previousWitnessHash !== previousHash ||
          row.checkpoint_payload.authorityId !== authorityId ||
          Number(row.root_transition_generation) < previousRootGeneration ||
          (Number(row.root_transition_generation) === previousRootGeneration &&
            row.root_transition_hash !== previousRootHash) ||
          row.checkpoint_payload.rootTransitionGeneration !==
            Number(row.root_transition_generation) ||
          row.checkpoint_payload.rootTransitionHash !==
            row.root_transition_hash ||
          row.checkpoint_payload.challengeNonce !== row.challenge_nonce
        )
          throw new RecoveryRootTransitionWitnessStoreConflictError([
            `persisted_history_integrity_invalid_at_${generation}`,
          ]);
        previousHash = row.checkpoint_hash;
        previousRootGeneration = Number(row.root_transition_generation);
        previousRootHash = row.root_transition_hash;
      }
      const row = history.rows[history.rows.length - 1];
      if (
        !row ||
        history.rows.length !== Number(head.generation) ||
        row.checkpoint_hash !== head.checkpoint_hash ||
        row.root_transition_generation !== head.root_transition_generation ||
        row.root_transition_hash !== head.root_transition_hash
      )
        throw new RecoveryRootTransitionWitnessStoreConflictError([
          'persisted_head_checkpoint_mismatch',
        ]);
      await client.query('COMMIT');
      return {
        generation: Number(head.generation),
        checkpointHash: head.checkpoint_hash,
        rootTransitionGeneration: Number(head.root_transition_generation),
        rootTransitionHash: head.root_transition_hash,
      };
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        /* discard through pool lifecycle */
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async append(input: RecoveryRootTransitionWitnessStoreAppendInput): Promise<{
    status: 'ADVANCED' | 'IDEMPOTENT_REPLAY';
    decision: RecoveryRootTransitionWitnessDecision;
  }> {
    validateAnchor(input);
    const client = await this.pool.connect();
    let transactionOpen = false;
    try {
      await client.query('BEGIN');
      transactionOpen = true;
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('recovery-root-transition-witness:' || $1, 0))",
        [input.authorityId],
      );
      const head = await readHead(client, input.authorityId);
      const currentGeneration = head ? Number(head.generation) : 0;
      const currentHash =
        head?.checkpoint_hash ?? RECOVERY_ROOT_TRANSITION_WITNESS_GENESIS_HASH;
      const currentRootGeneration = head
        ? Number(head.root_transition_generation)
        : 0;
      const currentRootHash =
        head?.root_transition_hash ??
        RECOVERY_ROOT_TRANSITION_WITNESS_GENESIS_HASH;

      const checkpoint = input.checkpoint;
      const isExactHeadReplay =
        currentGeneration === checkpoint.witnessGeneration &&
        currentHash === checkpoint.checkpointHash &&
        currentRootGeneration === checkpoint.rootTransitionGeneration &&
        currentRootHash === checkpoint.rootTransitionHash &&
        checkpoint.witnessGeneration === input.expectedWitnessGeneration + 1 &&
        checkpoint.previousWitnessHash === input.expectedPreviousWitnessHash &&
        checkpoint.rootTransitionGeneration ===
          input.expectedRootTransitionGeneration &&
        checkpoint.rootTransitionHash === input.expectedRootTransitionHash;

      if (isExactHeadReplay) {
        const persisted = await client.query<PersistedCheckpointRow>(
          `SELECT authority_id, generation::text, previous_checkpoint_hash, checkpoint_hash,
                  root_transition_generation::text, root_transition_hash, challenge_nonce, checkpoint_payload
             FROM recovery_root_transition_witness_checkpoints WHERE authority_id = $1 AND generation = $2`,
          [input.authorityId, checkpoint.witnessGeneration],
        );
        const row = persisted.rows[0];
        const incomingHash =
          hashRecoveryRootTransitionWitnessCheckpoint(checkpoint);
        if (
          !row ||
          row.authority_id !== input.authorityId ||
          Number(row.generation) !== checkpoint.witnessGeneration ||
          row.previous_checkpoint_hash !== checkpoint.previousWitnessHash ||
          row.checkpoint_hash !== currentHash ||
          incomingHash !== currentHash ||
          row.root_transition_generation !==
            String(checkpoint.rootTransitionGeneration) ||
          row.root_transition_hash !== checkpoint.rootTransitionHash ||
          row.challenge_nonce !== checkpoint.challengeNonce ||
          row.checkpoint_payload.checkpointHash !== currentHash ||
          hashRecoveryRootTransitionWitnessCheckpoint(
            row.checkpoint_payload,
          ) !== currentHash
        )
          throw new RecoveryRootTransitionWitnessStoreConflictError([
            'persisted_replay_checkpoint_mismatch',
          ]);

        // This exact immutable payload was accepted before it was persisted. Reconcile it
        // before freshness checks so a lost response can be retried after its TTL expires.
        const decision: RecoveryRootTransitionWitnessDecision = {
          status: 'VERIFIED',
          checkpointHash: currentHash,
          witnessGeneration: checkpoint.witnessGeneration,
          rootTransitionGeneration: checkpoint.rootTransitionGeneration,
          verifiedWitnessIds: checkpoint.attestations
            .map((item) => item.witnessId)
            .sort(),
          errors: [],
          automaticMutationAllowed: false,
          replayAllowed: false,
          deletionAllowed: false,
          releaseAllowed: false,
        };
        await client.query('COMMIT');
        transactionOpen = false;
        return { status: 'IDEMPOTENT_REPLAY', decision };
      }

      const decision = verifyRecoveryRootTransitionWitnessCheckpoint({
        checkpoint,
        authorityId: input.authorityId,
        trustedWitnesses: input.trustedWitnesses,
        minimumApprovals: input.minimumApprovals,
        expectedWitnessGeneration: input.expectedWitnessGeneration,
        expectedPreviousWitnessHash: input.expectedPreviousWitnessHash,
        expectedRootTransitionGeneration:
          input.expectedRootTransitionGeneration,
        expectedRootTransitionHash: input.expectedRootTransitionHash,
        expectedChallengeNonce: checkpoint.challengeNonce,
        now: input.now,
      });
      if (
        decision.status !== 'VERIFIED' ||
        decision.checkpointHash !== checkpoint.checkpointHash
      )
        throw new RecoveryRootTransitionWitnessStoreConflictError(
          decision.errors.length
            ? decision.errors
            : ['checkpoint_verification_failed'],
        );

      if (
        currentGeneration !== input.expectedWitnessGeneration ||
        currentHash !== input.expectedPreviousWitnessHash ||
        currentRootGeneration > input.expectedRootTransitionGeneration ||
        (currentRootGeneration === input.expectedRootTransitionGeneration &&
          currentRootHash !== input.expectedRootTransitionHash)
      )
        throw new RecoveryRootTransitionWitnessStoreConflictError([
          'persisted_high_water_mismatch',
        ]);

      const consumed = await client.query<{ consumed: boolean }>(
        `SELECT consume_recovery_root_transition_witness_challenge(
          $1::varchar, $2::bigint, $3::varchar, $4::bigint, $5::varchar, $6::varchar, $7::varchar, $8::timestamptz, $9::timestamptz, $10::timestamptz
        ) AS consumed`,
        [
          input.authorityId,
          checkpoint.witnessGeneration,
          checkpoint.previousWitnessHash,
          checkpoint.rootTransitionGeneration,
          checkpoint.rootTransitionHash,
          checkpoint.challengeNonce,
          checkpoint.checkpointHash,
          checkpoint.issuedAt,
          checkpoint.expiresAt,
          input.now,
        ],
      );
      if (consumed.rows[0]?.consumed !== true)
        throw new RecoveryRootTransitionWitnessStoreConflictError([
          'challenge_missing_expired_consumed_or_anchor_mismatch',
        ]);

      const inserted = await client.query<{ append_status: string }>(
        `SELECT append_recovery_root_transition_witness_checkpoint(
          $1::varchar, $2::bigint, $3::varchar, $4::varchar, $5::bigint, $6::varchar, $7::varchar, $8::jsonb
        ) AS append_status`,
        [
          input.authorityId,
          checkpoint.witnessGeneration,
          checkpoint.previousWitnessHash,
          checkpoint.checkpointHash,
          checkpoint.rootTransitionGeneration,
          checkpoint.rootTransitionHash,
          checkpoint.challengeNonce,
          JSON.stringify(checkpoint),
        ],
      );
      if (inserted.rows[0]?.append_status !== 'ADVANCED')
        throw new RecoveryRootTransitionWitnessStoreConflictError([
          'unexpected_append_status',
        ]);
      await client.query('COMMIT');
      transactionOpen = false;
      return { status: 'ADVANCED', decision };
    } catch (error) {
      if (transactionOpen) {
        try {
          await client.query('ROLLBACK');
        } catch {
          /* connection is discarded */
        }
      }
      throw error;
    } finally {
      client.release();
    }
  }
}
