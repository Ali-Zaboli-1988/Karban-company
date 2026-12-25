import {
  hashRecoveryCheckpoint,
  verifyRecoveryCheckpoint,
  type IndependentRecoveryObservation,
  type RecoveryCheckpoint,
  type TrustedRecoverySigner,
} from './deletion-governance-recovery-checkpoint-verifier.js';
import type { RecoveryHighWaterHead } from './deletion-governance-recovery-high-water-authority.js';

const GENESIS_HASH = '0'.repeat(64);
const HASH = /^[a-f0-9]{64}$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const MAX_RECOVERY_CHECKPOINT_CHAIN_LENGTH = 100_000;

export type RecoveryVerifiedCheckpointChainStatus =
  | 'VERIFIED'
  | 'ANCHOR_MISSING'
  | 'CHAIN_EMPTY'
  | 'CHAIN_TOO_LARGE'
  | 'AUTHORITY_MISMATCH'
  | 'GENERATION_GAP'
  | 'PARENT_HASH_MISMATCH'
  | 'DUPLICATE_CHECKPOINT'
  | 'SIGNATURE_INVALID'
  | 'CHECKPOINT_INVALID'
  | 'CHAIN_BEHIND_ANCHOR'
  | 'CHAIN_AHEAD_OF_ANCHOR'
  | 'ANCHOR_HASH_MISMATCH';

export interface RecoveryVerifiedCheckpointChainInput {
  authorityId: string;
  chain: readonly RecoveryCheckpoint[];
  anchor: RecoveryHighWaterHead | null;
  trustedSigners: Readonly<Record<string, TrustedRecoverySigner>>;
  observations: Readonly<Record<string, IndependentRecoveryObservation>>;
}

export interface RecoveryVerifiedCheckpointChainDecision {
  status: RecoveryVerifiedCheckpointChainStatus;
  authorityId: string;
  verifiedCheckpointCount: number;
  firstGeneration: number | null;
  lastGeneration: number | null;
  chainHeadHash: string | null;
  anchorGeneration: number | null;
  anchorHash: string | null;
  errors: string[];
  automaticMutationAllowed: false;
  replayAllowed: false;
  deletionAllowed: false;
  releaseAllowed: false;
}

function decision(
  input: RecoveryVerifiedCheckpointChainInput,
  status: RecoveryVerifiedCheckpointChainStatus,
  errors: string[],
  verifiedCheckpointCount = 0,
): RecoveryVerifiedCheckpointChainDecision {
  const tail = input.chain?.[input.chain.length - 1];
  return {
    status,
    authorityId: input.authorityId ?? '',
    verifiedCheckpointCount,
    firstGeneration: input.chain?.[0]?.generation ?? null,
    lastGeneration: tail?.generation ?? null,
    chainHeadHash: tail && HASH.test(tail.parentHash) ? safeCheckpointHash(tail) : null,
    anchorGeneration: input.anchor?.generation ?? null,
    anchorHash: input.anchor?.checkpointHash ?? null,
    errors: [...new Set(errors)],
    automaticMutationAllowed: false,
    replayAllowed: false,
    deletionAllowed: false,
    releaseAllowed: false,
  };
}

function safeCheckpointHash(checkpoint: RecoveryCheckpoint): string | null {
  try { return hashRecoveryCheckpoint(checkpoint); } catch { return null; }
}

/**
 * Verifies a caller-supplied, genesis-to-anchor checkpoint chain. This is a
 * bounded, read-only verifier: it never repairs, persists or advances an anchor.
 */
export function verifyRecoveryCheckpointChain(
  input: RecoveryVerifiedCheckpointChainInput,
): RecoveryVerifiedCheckpointChainDecision {
  if (!input?.anchor) return decision(input, 'ANCHOR_MISSING', ['high_water_anchor_missing']);
  if (!Array.isArray(input.chain)) return decision(input, 'CHECKPOINT_INVALID', ['checkpoint_chain_not_array']);
  if (input.chain.length === 0) return decision(input, 'CHAIN_EMPTY', ['checkpoint_chain_empty']);
  if (input.chain.length > MAX_RECOVERY_CHECKPOINT_CHAIN_LENGTH)
    return decision(input, 'CHAIN_TOO_LARGE', ['checkpoint_chain_exceeds_limit']);
  if (!input.authorityId?.trim() || input.authorityId.length > 128
    || input.anchor.authorityId !== input.authorityId
    || !Number.isSafeInteger(input.anchor.generation) || input.anchor.generation < 1
    || !UUID.test(input.anchor.checkpointId) || !HASH.test(input.anchor.checkpointHash)) {
    return decision(input, 'AUTHORITY_MISMATCH', ['anchor_or_requested_authority_invalid']);
  }

  // Detect duplicate identities across the whole supplied sequence before
  // per-checkpoint observation checks (which are keyed by checkpoint ID).
  const preflightIds = new Set<string>();
  const preflightHashes = new Set<string>();
  for (let index = 0; index < input.chain.length; index += 1) {
    const item = input.chain[index];
    if (!item || typeof item !== 'object')
      return decision(input, 'CHECKPOINT_INVALID', [`checkpoint_${index}_structure_invalid`]);
    if (typeof item.checkpointId === 'string') {
      if (preflightIds.has(item.checkpointId))
        return decision(input, 'DUPLICATE_CHECKPOINT', [`checkpoint_${index}_id_duplicate`]);
      preflightIds.add(item.checkpointId);
    }
    const itemHash = safeCheckpointHash(item);
    if (itemHash) {
      if (preflightHashes.has(itemHash))
        return decision(input, 'DUPLICATE_CHECKPOINT', [`checkpoint_${index}_hash_duplicate`]);
      preflightHashes.add(itemHash);
    }
  }

  const ids = new Set<string>();
  const hashes = new Set<string>();
  let previousHash = GENESIS_HASH;
  let previousTimestamp = Number.NEGATIVE_INFINITY;
  let verified = 0;

  for (let index = 0; index < input.chain.length; index += 1) {
    const checkpoint = input.chain[index];
    if (!checkpoint || typeof checkpoint !== 'object'
      || !UUID.test(checkpoint.checkpointId ?? '')
      || !Number.isSafeInteger(checkpoint.generation) || checkpoint.generation < 1
      || !HASH.test(checkpoint.parentHash ?? '') || !HASH.test(checkpoint.ledgerHash ?? '')
      || !Number.isFinite(Date.parse(checkpoint.createdAt ?? ''))
      || !checkpoint.keyId?.trim() || checkpoint.keyId.length > 128) {
      return decision(input, 'CHECKPOINT_INVALID', [`checkpoint_${index}_structure_invalid`], verified);
    }
    if (checkpoint.authorityId !== input.authorityId)
      return decision(input, 'AUTHORITY_MISMATCH', [`checkpoint_${index}_authority_mismatch`], verified);
    if (ids.has(checkpoint.checkpointId))
      return decision(input, 'DUPLICATE_CHECKPOINT', [`checkpoint_${index}_id_duplicate`], verified);
    const checkpointHash = safeCheckpointHash(checkpoint);
    if (!checkpointHash)
      return decision(input, 'CHECKPOINT_INVALID', [`checkpoint_${index}_canonical_hash_failed`], verified);
    if (hashes.has(checkpointHash))
      return decision(input, 'DUPLICATE_CHECKPOINT', [`checkpoint_${index}_hash_duplicate`], verified);
    ids.add(checkpoint.checkpointId);
    hashes.add(checkpointHash);

    if (checkpoint.generation !== index + 1)
      return decision(input, 'GENERATION_GAP', [`checkpoint_${index}_generation_not_contiguous`], verified);
    if (checkpoint.parentHash.toLowerCase() !== previousHash)
      return decision(input, 'PARENT_HASH_MISMATCH', [`checkpoint_${index}_parent_hash_mismatch`], verified);
    const createdAt = Date.parse(checkpoint.createdAt);
    if (createdAt < previousTimestamp)
      return decision(input, 'CHECKPOINT_INVALID', [`checkpoint_${index}_timestamp_regressed`], verified);

    const observation = input.observations?.[checkpoint.checkpointId] ?? null;
    const verification = verifyRecoveryCheckpoint(checkpoint, input.trustedSigners, observation);
    if (verification.status !== 'VERIFIED') {
      const signatureErrors = verification.errors.filter((error) => error.includes('signature') || error.includes('signer') || error.includes('public_key'));
      const status = signatureErrors.length > 0 ? 'SIGNATURE_INVALID' : 'CHECKPOINT_INVALID';
      return decision(input, status, verification.errors.map((error) => `checkpoint_${index}_${error}`), verified);
    }
    if (verification.checkpointHash !== checkpointHash)
      return decision(input, 'CHECKPOINT_INVALID', [`checkpoint_${index}_hash_inconsistent`], verified);
    previousHash = checkpointHash;
    previousTimestamp = createdAt;
    verified += 1;
  }

  const tail = input.chain[input.chain.length - 1];
  if (tail.generation < input.anchor.generation)
    return decision(input, 'CHAIN_BEHIND_ANCHOR', ['chain_generation_behind_high_water_anchor'], verified);
  if (tail.generation > input.anchor.generation)
    return decision(input, 'CHAIN_AHEAD_OF_ANCHOR', ['chain_generation_ahead_of_high_water_anchor'], verified);
  const tailHash = safeCheckpointHash(tail);
  if (tailHash !== input.anchor.checkpointHash || tail.checkpointId !== input.anchor.checkpointId)
    return decision(input, 'ANCHOR_HASH_MISMATCH', ['chain_tail_does_not_match_high_water_anchor'], verified);
  return decision(input, 'VERIFIED', [], verified);
}