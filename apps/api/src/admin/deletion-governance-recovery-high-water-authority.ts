import {
  verifyRecoveryCheckpoint,
  type IndependentRecoveryObservation,
  type RecoveryCheckpoint,
  type TrustedRecoverySigner,
} from './deletion-governance-recovery-checkpoint-verifier.js';

const HASH = /^[a-f0-9]{64}$/;
const GENESIS_HASH = '0'.repeat(64);

export interface RecoveryHighWaterHead {
  authorityId: string;
  generation: number;
  checkpointId: string;
  checkpointHash: string;
}

export interface RecoveryHighWaterExpectedHead {
  generation: number;
  checkpointHash: string;
}

export interface RecoveryHighWaterHistoryEntry {
  authorityId: string;
  generation: number;
  checkpointId: string;
  checkpointHash: string;
}

export interface RecoveryHighWaterAdvanceInput {
  checkpoint: RecoveryCheckpoint;
  trustedSigners: Readonly<Record<string, TrustedRecoverySigner>>;
  observation: IndependentRecoveryObservation | null;
  currentHead: RecoveryHighWaterHead | null;
  expectedHead: RecoveryHighWaterExpectedHead;
  history: readonly RecoveryHighWaterHistoryEntry[];
}

export interface RecoveryHighWaterDecision {
  status: 'ADVANCED' | 'IDEMPOTENT_REPLAY' | 'REJECTED';
  authorityId: string;
  generation: number;
  checkpointHash: string | null;
  nextHead: RecoveryHighWaterHead | null;
  errors: string[];
  appendOnly: true;
  automaticMutationAllowed: false;
  replayAllowed: false;
  deletionAllowed: false;
  releaseAllowed: false;
}

/**
 * Pure high-water transition policy. Persistence must independently enforce
 * the same CAS and append-only invariants inside a database transaction.
 */
export function evaluateRecoveryHighWaterAdvance(
  input: RecoveryHighWaterAdvanceInput,
): RecoveryHighWaterDecision {
  const { checkpoint, currentHead, expectedHead, history } = input;
  const errors: string[] = [];
  const authorityId = checkpoint?.authorityId ?? '';
  const generation = checkpoint?.generation ?? 0;
  let checkpointHash: string | null = null;

  if (!checkpoint || !Array.isArray(history)) errors.push('high_water_input_invalid');
  if (!Number.isSafeInteger(expectedHead?.generation) || expectedHead.generation < 0
    || !HASH.test(expectedHead?.checkpointHash ?? '')) errors.push('expected_head_invalid');
  if (expectedHead?.generation === 0 && expectedHead.checkpointHash !== GENESIS_HASH)
    errors.push('expected_genesis_head_invalid');
  if (expectedHead?.generation > 0 && expectedHead.checkpointHash === GENESIS_HASH)
    errors.push('expected_non_genesis_head_invalid');

  const currentGeneration = currentHead?.generation ?? 0;
  const currentHash = currentHead?.checkpointHash ?? GENESIS_HASH;
  if (currentHead) {
    if (!currentHead.authorityId?.trim() || currentHead.authorityId !== authorityId
      || !Number.isSafeInteger(currentHead.generation) || currentHead.generation < 1
      || !HASH.test(currentHead.checkpointHash) || !currentHead.checkpointId?.trim())
      errors.push('current_head_invalid');
  }
  if (expectedHead?.generation !== currentGeneration || expectedHead?.checkpointHash !== currentHash)
    errors.push('compare_and_swap_conflict');

  if (checkpoint && !errors.includes('high_water_input_invalid')) {
    const verification = verifyRecoveryCheckpoint(checkpoint, input.trustedSigners, input.observation);
    if (verification.status !== 'VERIFIED') errors.push(...verification.errors.map((error) => `checkpoint_${error}`));
    else checkpointHash = verification.checkpointHash;
  }

  const seenIds = new Set<string>();
  const seenGenerations = new Set<number>();
  const seenHashes = new Set<string>();
  for (const item of history ?? []) {
    if (item.authorityId !== authorityId || !Number.isSafeInteger(item.generation)
      || item.generation < 1 || !HASH.test(item.checkpointHash)
      || !item.checkpointId?.trim()) {
      errors.push('history_entry_invalid');
      continue;
    }
    if (seenIds.has(item.checkpointId)) errors.push('history_duplicate_checkpoint_id');
    if (seenGenerations.has(item.generation)) errors.push('history_duplicate_generation');
    if (seenHashes.has(item.checkpointHash)) errors.push('history_duplicate_checkpoint_hash');
    seenIds.add(item.checkpointId);
    seenGenerations.add(item.generation);
    seenHashes.add(item.checkpointHash);
  }

  const replay = (history ?? []).find((item) => item.checkpointId === checkpoint?.checkpointId);
  if (replay) {
    if (replay.authorityId === authorityId && replay.generation === generation
      && replay.checkpointHash === checkpointHash && currentHead !== null && currentHead.checkpointId === replay.checkpointId
      && currentHead.generation === replay.generation && currentHead.checkpointHash === replay.checkpointHash
      && errors.every((error) => error === 'compare_and_swap_conflict')) {
      return {
        status: 'IDEMPOTENT_REPLAY', authorityId, generation, checkpointHash,
        nextHead: currentHead, errors: [], appendOnly: true,
        automaticMutationAllowed: false, replayAllowed: false, deletionAllowed: false, releaseAllowed: false,
      };
    }
    errors.push('checkpoint_id_reuse_or_non_head_replay');
  }
  if (history?.some((item) => item.checkpointHash === checkpointHash && item.checkpointId !== checkpoint.checkpointId))
    errors.push('checkpoint_hash_reuse');

  if (checkpoint && checkpointHash) {
    if (checkpoint.authorityId !== authorityId) errors.push('checkpoint_authority_mismatch');
    if (checkpoint.generation !== currentGeneration + 1) errors.push('generation_not_next');
    if (checkpoint.parentHash.toLowerCase() !== currentHash) errors.push('parent_hash_not_current_head');
    if (seenGenerations.has(checkpoint.generation)) errors.push('generation_already_recorded');
    if (seenIds.has(checkpoint.checkpointId)) errors.push('checkpoint_id_already_recorded');
    if (seenHashes.has(checkpointHash)) errors.push('checkpoint_hash_already_recorded');
    if (history?.some((item) => item.generation >= checkpoint.generation)) errors.push('generation_rollback_or_fork');
    if (history?.some((item) => item.generation === currentGeneration
      && (item.checkpointHash !== currentHash || item.checkpointId !== currentHead?.checkpointId)))
      errors.push('history_head_mismatch');
  }

  const uniqueErrors = [...new Set(errors)];
  const accepted = uniqueErrors.length === 0 && checkpoint !== null && checkpointHash !== null;
  const nextHead = accepted ? {
    authorityId,
    generation,
    checkpointId: checkpoint.checkpointId,
    checkpointHash: checkpointHash as string,
  } : null;
  return {
    status: accepted ? 'ADVANCED' : 'REJECTED', authorityId, generation,
    checkpointHash: accepted ? checkpointHash : null, nextHead,
    errors: uniqueErrors, appendOnly: true,
    automaticMutationAllowed: false, replayAllowed: false, deletionAllowed: false, releaseAllowed: false,
  };
}