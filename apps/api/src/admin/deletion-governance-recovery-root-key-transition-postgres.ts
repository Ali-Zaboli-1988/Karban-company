import type { Pool, PoolClient, QueryResultRow } from 'pg';
import {
  hashRecoveryGovernanceRootKeyTransition,
  verifyRecoveryGovernanceRootKeyTransitionHistory,
  type RecoveryGovernanceRootKeyTransitionHistoryDecision,
  type SignedRecoveryGovernanceRootKeyTransition,
} from './deletion-governance-recovery-root-key-transition.js';

const ZERO = '0'.repeat(64);

export interface RecoveryRootTransitionStoreAnchor {
  authorityId: string;
  initialRootKeyId: string;
  initialRootPublicKeyPem: string;
  initialGeneration: number;
  initialTransitionHash: string;
}

export interface RecoveryRootTransitionStoreReadInput extends RecoveryRootTransitionStoreAnchor {
  expectedTerminalGeneration: number;
  expectedTerminalTransitionHash: string;
  now: string;
}

export interface RecoveryRootTransitionStoreAppendInput extends RecoveryRootTransitionStoreReadInput {
  expectedPreviousGeneration: number;
  expectedPreviousTransitionHash: string;
  transitions: SignedRecoveryGovernanceRootKeyTransition[];
}

export class RecoveryRootTransitionStoreConflictError extends Error {
  constructor(readonly reasons: string[]) {
    super(`Recovery root-key transition store conflict: ${reasons.join(', ')}`);
    this.name = 'RecoveryRootTransitionStoreConflictError';
  }
}

export class RecoveryRootTransitionStoreCommitOutcomeUnknownError extends Error {
  constructor(readonly authorityId: string, readonly generation: number, readonly transitionHash: string, options?: ErrorOptions) {
    super('Recovery root-key transition COMMIT outcome is unknown; perform read-only reconciliation before retrying.', options);
    this.name = 'RecoveryRootTransitionStoreCommitOutcomeUnknownError';
  }
}

interface TransitionRow extends QueryResultRow {
  authority_id: string;
  generation: string;
  previous_transition_hash: string;
  transition_hash: string;
  transition_payload: SignedRecoveryGovernanceRootKeyTransition;
}
interface HeadRow extends QueryResultRow { authority_id: string; generation: string; transition_hash: string }

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function verifyHistory(input: RecoveryRootTransitionStoreReadInput, transitions: SignedRecoveryGovernanceRootKeyTransition[]): RecoveryGovernanceRootKeyTransitionHistoryDecision {
  return verifyRecoveryGovernanceRootKeyTransitionHistory({
    authorityId: input.authorityId,
    initialRootKeyId: input.initialRootKeyId,
    initialRootPublicKeyPem: input.initialRootPublicKeyPem,
    initialGeneration: input.initialGeneration,
    initialTransitionHash: input.initialTransitionHash,
    transitions,
    expectedTerminalGeneration: input.expectedTerminalGeneration,
    expectedTerminalTransitionHash: input.expectedTerminalTransitionHash,
    now: input.now,
  });
}

async function readPersisted(client: PoolClient, authorityId: string): Promise<{
  rows: TransitionRow[]; head: HeadRow | undefined;
}> {
  const [history, heads] = await Promise.all([
    client.query<TransitionRow>(`SELECT authority_id, generation::text, previous_transition_hash,
      transition_hash, transition_payload FROM recovery_root_key_transitions
      WHERE authority_id = $1 ORDER BY generation ASC`, [authorityId]),
    client.query<HeadRow>(`SELECT authority_id, generation::text, transition_hash
      FROM recovery_root_key_transition_heads WHERE authority_id = $1`, [authorityId]),
  ]);
  if (heads.rows.length > 1) throw new RecoveryRootTransitionStoreConflictError(['multiple_heads']);
  return { rows: history.rows, head: heads.rows[0] };
}

function assertPersistedPrefix(
  anchor: RecoveryRootTransitionStoreAnchor,
  rows: TransitionRow[],
  transitions: SignedRecoveryGovernanceRootKeyTransition[],
  expectedGeneration: number,
  expectedHash: string,
  head: HeadRow | undefined,
): void {
  const persistedCount = expectedGeneration - anchor.initialGeneration;
  if (!Number.isSafeInteger(persistedCount) || persistedCount < 0 || rows.length !== persistedCount)
    throw new RecoveryRootTransitionStoreConflictError(['persisted_history_length_mismatch']);
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]; const transition = transitions[index];
    if (!transition || row.authority_id !== anchor.authorityId
      || Number(row.generation) !== anchor.initialGeneration + index + 1
      || row.generation !== String(transition.generation)
      || row.previous_transition_hash !== transition.previousTransitionHash
      || row.transition_hash !== hashRecoveryGovernanceRootKeyTransition(transition)
      || row.transition_hash !== hashRecoveryGovernanceRootKeyTransition(row.transition_payload)
      || stableJson(row.transition_payload) !== stableJson(transition))
      throw new RecoveryRootTransitionStoreConflictError([`persisted_history_mismatch_at_${index + 1}`]);
  }
  if (expectedGeneration === anchor.initialGeneration) {
    if (head || expectedHash !== anchor.initialTransitionHash)
      throw new RecoveryRootTransitionStoreConflictError(['persisted_genesis_head_mismatch']);
  } else if (!head || head.authority_id !== anchor.authorityId
    || Number(head.generation) !== expectedGeneration || head.transition_hash !== expectedHash) {
    throw new RecoveryRootTransitionStoreConflictError(['persisted_head_mismatch']);
  }
}

export class RecoveryRootKeyTransitionPostgresStore {
  constructor(private readonly pool: Pool) {}

  /** Read the complete immutable chain in one repeatable-read snapshot and verify its external terminal pin. */
  async loadVerifiedHistory(input: RecoveryRootTransitionStoreReadInput): Promise<RecoveryGovernanceRootKeyTransitionHistoryDecision> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const persisted = await readPersisted(client, input.authorityId);
      const transitions = persisted.rows.map((row) => row.transition_payload);
      if (persisted.rows.some((row, index) => row.authority_id !== input.authorityId
        || Number(row.generation) !== input.initialGeneration + index + 1
        || row.previous_transition_hash !== (index === 0 ? input.initialTransitionHash : persisted.rows[index - 1].transition_hash)
        || row.transition_hash !== hashRecoveryGovernanceRootKeyTransition(row.transition_payload))) {
        throw new RecoveryRootTransitionStoreConflictError(['persisted_chain_integrity_invalid']);
      }
      const terminalGeneration = input.initialGeneration + transitions.length;
      const terminalHash = transitions.length ? persisted.rows[persisted.rows.length - 1].transition_hash : input.initialTransitionHash;
      if (persisted.rows.length && (!persisted.head || Number(persisted.head.generation) !== terminalGeneration
        || persisted.head.transition_hash !== terminalHash))
        throw new RecoveryRootTransitionStoreConflictError(['persisted_head_does_not_match_history']);
      if (!persisted.rows.length && persisted.head)
        throw new RecoveryRootTransitionStoreConflictError(['unexpected_head_without_history']);
      await client.query('COMMIT');
      return verifyHistory(input, transitions);
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch { /* read-only connection is discarded by pool lifecycle */ }
      throw error;
    } finally { client.release(); }
  }

  /** Verify the entire supplied chain, compare its persisted prefix, then append only the new suffix under SQL CAS. */
  async appendVerifiedHistory(input: RecoveryRootTransitionStoreAppendInput): Promise<{
    status: 'ADVANCED' | 'IDEMPOTENT_REPLAY';
    decision: RecoveryGovernanceRootKeyTransitionHistoryDecision;
  }> {
    const decision = verifyHistory(input, input.transitions);
    if (decision.status !== 'VERIFIED') throw new RecoveryRootTransitionStoreConflictError(decision.errors);
    if (input.initialGeneration !== 0 || input.initialTransitionHash !== ZERO
      || input.expectedPreviousGeneration < input.initialGeneration
      || input.expectedPreviousGeneration > input.expectedTerminalGeneration
      || input.transitions.length !== input.expectedTerminalGeneration - input.initialGeneration)
      throw new RecoveryRootTransitionStoreConflictError(['append_anchor_or_chain_length_invalid']);
    const expectedPreviousIndex = input.expectedPreviousGeneration - input.initialGeneration;
    const expectedPreviousHash = expectedPreviousIndex === 0 ? input.initialTransitionHash
      : hashRecoveryGovernanceRootKeyTransition(input.transitions[expectedPreviousIndex - 1]);
    if (expectedPreviousHash !== input.expectedPreviousTransitionHash)
      throw new RecoveryRootTransitionStoreConflictError(['external_previous_anchor_mismatch']);

    const client = await this.pool.connect();
    let transactionOpen = false; let commitAttempted = false; let destroyClient = false;
    try {
      await client.query('BEGIN'); transactionOpen = true;
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('recovery-root-transition:' || $1, 0))", [input.authorityId]);
      const persisted = await readPersisted(client, input.authorityId);
      assertPersistedPrefix(input, persisted.rows, input.transitions, input.expectedPreviousGeneration,
        input.expectedPreviousTransitionHash, persisted.head);
      let generation = input.expectedPreviousGeneration;
      let parentHash = input.expectedPreviousTransitionHash;
      for (const transition of input.transitions.slice(expectedPreviousIndex)) {
        const transitionHash = hashRecoveryGovernanceRootKeyTransition(transition);
        const result = await client.query<{ append_status: string }>(`SELECT append_recovery_root_key_transition(
          $1::varchar, $2::bigint, $3::varchar, $4::varchar, $5::jsonb, $6::bigint, $7::varchar) AS append_status`,
          [input.authorityId, transition.generation, transition.previousTransitionHash, transitionHash,
            JSON.stringify(transition), generation, parentHash]);
        if (result.rows[0]?.append_status !== 'ADVANCED')
          throw new RecoveryRootTransitionStoreConflictError(['unexpected_idempotent_replay_during_suffix_append']);
        generation = transition.generation; parentHash = transitionHash;
      }
      commitAttempted = true;
      try { await client.query('COMMIT'); transactionOpen = false; }
      catch (error) {
        destroyClient = true;
        throw new RecoveryRootTransitionStoreCommitOutcomeUnknownError(input.authorityId,
          input.expectedTerminalGeneration, input.expectedTerminalTransitionHash, { cause: error });
      }
      return { status: expectedPreviousIndex === input.transitions.length ? 'IDEMPOTENT_REPLAY' : 'ADVANCED', decision };
    } catch (error) {
      if (transactionOpen && !commitAttempted) {
        try { await client.query('ROLLBACK'); transactionOpen = false; } catch { destroyClient = true; }
      }
      throw error;
    } finally { client.release(destroyClient); }
  }

  /** Reconcile an uncertain COMMIT by reading the authoritative primary; never retries a write. */
  async reconcileAmbiguousCommit(error: RecoveryRootTransitionStoreCommitOutcomeUnknownError): Promise<'APPLIED' | 'NOT_APPLIED' | 'CONFLICT'> {
    const client = await this.pool.connect(); let destroyClient = false; let transactionOpen = false;
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'); transactionOpen = true;
      const role = await client.query<{ in_recovery: boolean }>('SELECT pg_is_in_recovery() AS in_recovery');
      if (role.rows[0]?.in_recovery !== false) throw new RecoveryRootTransitionStoreConflictError(['reconciliation_endpoint_not_primary']);
      const persisted = await readPersisted(client, error.authorityId);
      const event = persisted.rows.find((row) => Number(row.generation) === error.generation);
      const result = event?.transition_hash === error.transitionHash && Number(persisted.head?.generation) === error.generation
        && persisted.head?.transition_hash === error.transitionHash ? 'APPLIED'
        : !event && (!persisted.head || Number(persisted.head.generation) < error.generation) ? 'NOT_APPLIED' : 'CONFLICT';
      await client.query('COMMIT'); transactionOpen = false;
      return result;
    } catch (cause) {
      if (transactionOpen) { try { await client.query('ROLLBACK'); } catch { destroyClient = true; } }
      destroyClient = true; throw cause;
    } finally { client.release(destroyClient); }
  }
}

export const RECOVERY_ROOT_TRANSITION_GENESIS_HASH = ZERO;