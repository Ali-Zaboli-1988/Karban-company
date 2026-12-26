import type { Pool, PoolClient } from 'pg';
import {
  canonicalRecoveryRootTransitionWitnessChallengeArchiveEntry,
  hashRecoveryRootTransitionWitnessChallengeArchive,
  verifyRecoveryRootTransitionWitnessChallengeArchive,
  type RecoveryRootTransitionWitnessChallengeArchiveBundle,
  type RecoveryRootTransitionWitnessChallengeArchiveEntry,
} from './deletion-governance-recovery-root-transition-witness-challenge-archive.js';

const HASH = /^[a-f0-9]{64}$/;
const AUTHORITY = /^[A-Za-z0-9._:-]{1,128}$/;
const MAX_ENTRIES = 500;
const ZERO = '0'.repeat(64);

export class RecoveryRootTransitionWitnessChallengeArchiveStoreError extends Error {
  constructor(readonly errors: string[]) {
    super(
      `recovery_root_transition_witness_challenge_archive:${errors.join(',')}`,
    );
    this.name = 'RecoveryRootTransitionWitnessChallengeArchiveStoreError';
  }
}

export interface RecoveryRootTransitionWitnessChallengeArchiveInput {
  authorityId: string;
  expectedArchiveGeneration: number;
  expectedPreviousArchiveHash: string;
  cutoffAt: string;
  createdAt: string;
  now: string;
  limit?: number;
}

interface ChallengeRow {
  authority_id: string;
  challenge_nonce: string;
  witness_generation: string;
  previous_witness_hash: string;
  root_transition_generation: string;
  root_transition_hash: string;
  issued_at: Date | string;
  expires_at: Date | string;
  consumed_at: Date | string | null;
  consumed_checkpoint_hash: string | null;
  recorded_at: Date | string;
}

interface ArchiveBatchRow {
  authority_id: string;
  generation: string;
  previous_archive_hash: string;
  archive_hash: string;
  cutoff_at: Date | string;
  created_at: Date | string;
  entry_count: number;
  archive_payload: RecoveryRootTransitionWitnessChallengeArchiveBundle;
}

interface ArchiveHeadRow {
  authority_id: string;
  generation: string;
  archive_hash: string;
}

function iso(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime()))
    throw new RecoveryRootTransitionWitnessChallengeArchiveStoreError([
      'persisted_timestamp_invalid',
    ]);
  return date.toISOString();
}

function mapChallenge(
  row: ChallengeRow,
): RecoveryRootTransitionWitnessChallengeArchiveEntry {
  return {
    authorityId: row.authority_id,
    challengeNonce: row.challenge_nonce,
    witnessGeneration: Number(row.witness_generation),
    previousWitnessHash: row.previous_witness_hash,
    rootTransitionGeneration: Number(row.root_transition_generation),
    rootTransitionHash: row.root_transition_hash,
    issuedAt: iso(row.issued_at),
    expiresAt: iso(row.expires_at),
    consumedAt: row.consumed_at === null ? null : iso(row.consumed_at),
    consumedCheckpointHash: row.consumed_checkpoint_hash,
    recordedAt: iso(row.recorded_at),
  };
}

function validateInput(
  input: RecoveryRootTransitionWitnessChallengeArchiveInput,
): number {
  const cutoff = Date.parse(input.cutoffAt);
  const created = Date.parse(input.createdAt);
  const now = Date.parse(input.now);
  const limit = input.limit ?? MAX_ENTRIES;
  if (
    !AUTHORITY.test(input.authorityId) ||
    !Number.isSafeInteger(input.expectedArchiveGeneration) ||
    input.expectedArchiveGeneration < 0 ||
    !HASH.test(input.expectedPreviousArchiveHash) ||
    (input.expectedArchiveGeneration === 0 &&
      input.expectedPreviousArchiveHash !== ZERO) ||
    !Number.isFinite(cutoff) ||
    !Number.isFinite(created) ||
    !Number.isFinite(now) ||
    cutoff > now ||
    created < cutoff ||
    created > now ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > MAX_ENTRIES
  )
    throw new RecoveryRootTransitionWitnessChallengeArchiveStoreError([
      'archive_input_invalid',
    ]);
  return limit;
}

async function readArchiveHead(
  client: Pool | PoolClient,
  authorityId: string,
): Promise<ArchiveHeadRow | null> {
  const result = await client.query<ArchiveHeadRow>(
    `SELECT authority_id, generation::text, archive_hash
       FROM recovery_root_transition_witness_challenge_archive_heads WHERE authority_id = $1`,
    [authorityId],
  );
  return result.rows[0] ?? null;
}

export class RecoveryRootTransitionWitnessChallengeArchivePostgresStore {
  constructor(private readonly pool: Pool) {}

  async archiveExpiredChallenges(
    input: RecoveryRootTransitionWitnessChallengeArchiveInput,
  ): Promise<{
    status: 'ARCHIVED' | 'NOOP';
    bundle: RecoveryRootTransitionWitnessChallengeArchiveBundle | null;
  }> {
    const limit = validateInput(input);
    const client = await this.pool.connect();
    let transactionOpen = false;
    try {
      await client.query('BEGIN');
      transactionOpen = true;
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('recovery-root-transition-witness-challenge-archive:' || $1, 0))",
        [input.authorityId],
      );
      const head = await readArchiveHead(client, input.authorityId);
      const currentGeneration = head ? Number(head.generation) : 0;
      const currentHash = head?.archive_hash ?? ZERO;
      if (
        currentGeneration !== input.expectedArchiveGeneration ||
        currentHash !== input.expectedPreviousArchiveHash
      )
        throw new RecoveryRootTransitionWitnessChallengeArchiveStoreError([
          'archive_external_high_water_mismatch',
        ]);

      const rows = await client.query<ChallengeRow>(
        `SELECT c.authority_id, c.challenge_nonce, c.witness_generation::text,
                c.previous_witness_hash, c.root_transition_generation::text,
                c.root_transition_hash, c.issued_at, c.expires_at, c.consumed_at,
                c.consumed_checkpoint_hash, c.recorded_at
           FROM recovery_root_transition_witness_challenges c
          WHERE c.authority_id = $1 AND c.expires_at <= $2::timestamptz
            AND NOT EXISTS (
              SELECT 1 FROM recovery_root_transition_witness_challenge_archive_items i
               WHERE i.authority_id = c.authority_id AND i.challenge_nonce = c.challenge_nonce
            )
          ORDER BY c.challenge_nonce ASC LIMIT $3`,
        [input.authorityId, input.cutoffAt, limit],
      );
      if (rows.rows.length === 0) {
        await client.query('COMMIT');
        transactionOpen = false;
        return { status: 'NOOP', bundle: null };
      }

      const entries = rows.rows.map(mapChallenge);
      const payload = {
        version: 1 as const,
        authorityId: input.authorityId,
        archiveGeneration: currentGeneration + 1,
        previousArchiveHash: currentHash,
        cutoffAt: new Date(input.cutoffAt).toISOString(),
        createdAt: new Date(input.createdAt).toISOString(),
        entryCount: entries.length,
        entries,
      };
      const bundle: RecoveryRootTransitionWitnessChallengeArchiveBundle = {
        ...payload,
        archiveHash: hashRecoveryRootTransitionWitnessChallengeArchive(payload),
      };
      const decision = verifyRecoveryRootTransitionWitnessChallengeArchive({
        bundle,
        authorityId: input.authorityId,
        expectedArchiveGeneration: currentGeneration,
        expectedPreviousArchiveHash: currentHash,
        cutoffAt: input.cutoffAt,
        now: input.now,
      });
      if (
        decision.status !== 'VERIFIED' ||
        decision.archiveHash !== bundle.archiveHash
      )
        throw new RecoveryRootTransitionWitnessChallengeArchiveStoreError(
          decision.errors.length
            ? decision.errors
            : ['archive_verification_failed'],
        );

      const inserted = await client.query<{ append_status: string }>(
        `SELECT append_recovery_root_transition_witness_challenge_archive(
          $1::varchar, $2::bigint, $3::varchar, $4::varchar,
          $5::timestamptz, $6::timestamptz, $7::integer, $8::jsonb
        ) AS append_status`,
        [
          input.authorityId,
          bundle.archiveGeneration,
          bundle.previousArchiveHash,
          bundle.archiveHash,
          bundle.cutoffAt,
          bundle.createdAt,
          bundle.entryCount,
          JSON.stringify(bundle),
        ],
      );
      if (inserted.rows[0]?.append_status !== 'ARCHIVED')
        throw new RecoveryRootTransitionWitnessChallengeArchiveStoreError([
          'unexpected_archive_append_status',
        ]);
      await client.query('COMMIT');
      transactionOpen = false;
      return { status: 'ARCHIVED', bundle };
    } catch (error) {
      if (transactionOpen) {
        try {
          await client.query('ROLLBACK');
        } catch {
          /* discard through pool lifecycle */
        }
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async loadHistory(
    authorityId: string,
    expectedArchiveGeneration: number,
    expectedArchiveHash: string,
    now: string,
  ): Promise<{
    generation: number;
    archiveHash: string;
    bundles: RecoveryRootTransitionWitnessChallengeArchiveBundle[];
  } | null> {
    if (
      !AUTHORITY.test(authorityId) ||
      !Number.isSafeInteger(expectedArchiveGeneration) ||
      expectedArchiveGeneration < 0 ||
      !HASH.test(expectedArchiveHash) ||
      (expectedArchiveGeneration === 0 && expectedArchiveHash !== ZERO) ||
      !Number.isFinite(Date.parse(now))
    )
      throw new RecoveryRootTransitionWitnessChallengeArchiveStoreError([
        'archive_read_input_invalid',
      ]);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const head = await readArchiveHead(client, authorityId);
      const batches = await client.query<ArchiveBatchRow>(
        `SELECT authority_id, generation::text, previous_archive_hash, archive_hash,
                cutoff_at, created_at, entry_count, archive_payload
           FROM recovery_root_transition_witness_challenge_archive_batches
          WHERE authority_id = $1 ORDER BY generation ASC`,
        [authorityId],
      );
      if (!head) {
        if (expectedArchiveGeneration !== 0 || expectedArchiveHash !== ZERO)
          throw new RecoveryRootTransitionWitnessChallengeArchiveStoreError([
            'archive_external_high_water_mismatch',
          ]);
        if (batches.rows.length !== 0)
          throw new RecoveryRootTransitionWitnessChallengeArchiveStoreError([
            'archive_head_missing_for_history',
          ]);
        await client.query('COMMIT');
        return null;
      }

      if (
        Number(head.generation) !== expectedArchiveGeneration ||
        head.archive_hash !== expectedArchiveHash
      )
        throw new RecoveryRootTransitionWitnessChallengeArchiveStoreError([
          'archive_external_high_water_mismatch',
        ]);
      const bundles: RecoveryRootTransitionWitnessChallengeArchiveBundle[] = [];
      let previousHash = ZERO;
      for (let index = 0; index < batches.rows.length; index += 1) {
        const row = batches.rows[index];
        const bundle = row.archive_payload;
        const generation = index + 1;
        if (
          row.authority_id !== authorityId ||
          Number(row.generation) !== generation ||
          row.previous_archive_hash !== previousHash ||
          row.archive_hash !== bundle.archiveHash ||
          row.entry_count !== bundle.entryCount ||
          iso(row.cutoff_at) !== new Date(bundle.cutoffAt).toISOString() ||
          iso(row.created_at) !== new Date(bundle.createdAt).toISOString()
        )
          throw new RecoveryRootTransitionWitnessChallengeArchiveStoreError([
            `archive_batch_binding_invalid_at_${generation}`,
          ]);
        const decision = verifyRecoveryRootTransitionWitnessChallengeArchive({
          bundle,
          authorityId,
          expectedArchiveGeneration: generation - 1,
          expectedPreviousArchiveHash: previousHash,
          cutoffAt: bundle.cutoffAt,
          now,
        });
        if (
          decision.status !== 'VERIFIED' ||
          decision.archiveHash !== row.archive_hash
        )
          throw new RecoveryRootTransitionWitnessChallengeArchiveStoreError(
            decision.errors.length
              ? decision.errors
              : [`archive_integrity_invalid_at_${generation}`],
          );

        const items = await client.query<{
          challenge_nonce: string;
          entry_payload: RecoveryRootTransitionWitnessChallengeArchiveEntry;
        }>(
          `SELECT challenge_nonce, entry_payload FROM recovery_root_transition_witness_challenge_archive_items
            WHERE authority_id = $1 AND archive_generation = $2 ORDER BY challenge_nonce ASC`,
          [authorityId, generation],
        );
        if (items.rows.length !== bundle.entries.length)
          throw new RecoveryRootTransitionWitnessChallengeArchiveStoreError([
            `archive_item_count_invalid_at_${generation}`,
          ]);
        const expectedEntries = [...bundle.entries].sort((a, b) =>
          a.challengeNonce.localeCompare(b.challengeNonce),
        );
        for (let itemIndex = 0; itemIndex < items.rows.length; itemIndex += 1) {
          if (
            items.rows[itemIndex].challenge_nonce !==
              expectedEntries[itemIndex].challengeNonce ||
            canonicalRecoveryRootTransitionWitnessChallengeArchiveEntry(
              items.rows[itemIndex].entry_payload,
            ) !==
              canonicalRecoveryRootTransitionWitnessChallengeArchiveEntry(
                expectedEntries[itemIndex],
              )
          )
            throw new RecoveryRootTransitionWitnessChallengeArchiveStoreError([
              `archive_item_payload_invalid_at_${generation}_${itemIndex}`,
            ]);
        }
        const sourceRows = await client.query<ChallengeRow>(
          `SELECT c.authority_id, c.challenge_nonce, c.witness_generation::text,
                  c.previous_witness_hash, c.root_transition_generation::text,
                  c.root_transition_hash, c.issued_at, c.expires_at, c.consumed_at,
                  c.consumed_checkpoint_hash, c.recorded_at
             FROM recovery_root_transition_witness_challenges c
             JOIN recovery_root_transition_witness_challenge_archive_items i
               ON i.authority_id = c.authority_id AND i.challenge_nonce = c.challenge_nonce
            WHERE i.authority_id = $1 AND i.archive_generation = $2
            ORDER BY c.challenge_nonce ASC`,
          [authorityId, generation],
        );
        if (
          sourceRows.rows.length !== expectedEntries.length ||
          sourceRows.rows.some(
            (source, sourceIndex) =>
              canonicalRecoveryRootTransitionWitnessChallengeArchiveEntry(
                mapChallenge(source),
              ) !==
              canonicalRecoveryRootTransitionWitnessChallengeArchiveEntry(
                expectedEntries[sourceIndex],
              ),
          )
        )
          throw new RecoveryRootTransitionWitnessChallengeArchiveStoreError([
            `archive_source_row_mismatch_at_${generation}`,
          ]);
        previousHash = row.archive_hash;
        bundles.push(bundle);
      }
      const last = batches.rows[batches.rows.length - 1];
      if (
        batches.rows.length !== Number(head.generation) ||
        !last ||
        last.archive_hash !== head.archive_hash ||
        Number(last.generation) !== Number(head.generation)
      )
        throw new RecoveryRootTransitionWitnessChallengeArchiveStoreError([
          'archive_head_terminal_mismatch',
        ]);
      await client.query('COMMIT');
      return {
        generation: Number(head.generation),
        archiveHash: head.archive_hash,
        bundles,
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
}
