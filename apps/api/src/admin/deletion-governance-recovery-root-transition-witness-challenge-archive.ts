import { createHash } from 'node:crypto';

const DOMAIN =
  'KARBANCO:RECOVERY-ROOT-TRANSITION-WITNESS-CHALLENGE-ARCHIVE:V1\\n';
const HASH = /^[a-f0-9]{64}$/;
const ZERO = '0'.repeat(64);
const AUTHORITY = /^[A-Za-z0-9._:-]{1,128}$/;
const MAX_ENTRIES = 500;
const MAX_CHALLENGE_TTL_MS = 5 * 60 * 1000;

export interface RecoveryRootTransitionWitnessChallengeArchiveEntry {
  authorityId: string;
  challengeNonce: string;
  witnessGeneration: number;
  previousWitnessHash: string;
  rootTransitionGeneration: number;
  rootTransitionHash: string;
  issuedAt: string;
  expiresAt: string;
  consumedAt: string | null;
  consumedCheckpointHash: string | null;
  recordedAt: string;
}

export interface RecoveryRootTransitionWitnessChallengeArchiveBundle {
  version: 1;
  authorityId: string;
  archiveGeneration: number;
  previousArchiveHash: string;
  cutoffAt: string;
  createdAt: string;
  entryCount: number;
  entries: RecoveryRootTransitionWitnessChallengeArchiveEntry[];
  archiveHash: string;
}

export interface VerifyRecoveryRootTransitionWitnessChallengeArchiveInput {
  bundle: RecoveryRootTransitionWitnessChallengeArchiveBundle;
  authorityId: string;
  expectedArchiveGeneration: number;
  expectedPreviousArchiveHash: string;
  cutoffAt: string;
  now: string;
}

export interface RecoveryRootTransitionWitnessChallengeArchiveDecision {
  status: 'VERIFIED' | 'REJECTED';
  archiveHash: string | null;
  archiveGeneration: number;
  entryCount: number;
  errors: string[];
  automaticMutationAllowed: false;
  sourceDeletionAllowed: false;
  sourceCompactionAllowed: false;
}

export function canonicalRecoveryRootTransitionWitnessChallengeArchiveEntry(
  entry: RecoveryRootTransitionWitnessChallengeArchiveEntry,
): string {
  return JSON.stringify({
    authorityId: entry.authorityId,
    challengeNonce: entry.challengeNonce,
    witnessGeneration: entry.witnessGeneration,
    previousWitnessHash: entry.previousWitnessHash,
    rootTransitionGeneration: entry.rootTransitionGeneration,
    rootTransitionHash: entry.rootTransitionHash,
    issuedAt: new Date(entry.issuedAt).toISOString(),
    expiresAt: new Date(entry.expiresAt).toISOString(),
    consumedAt:
      entry.consumedAt === null
        ? null
        : new Date(entry.consumedAt).toISOString(),
    consumedCheckpointHash: entry.consumedCheckpointHash,
    recordedAt: new Date(entry.recordedAt).toISOString(),
  });
}

export function canonicalRecoveryRootTransitionWitnessChallengeArchivePayload(
  bundle: Omit<
    RecoveryRootTransitionWitnessChallengeArchiveBundle,
    'archiveHash'
  >,
): string {
  return JSON.stringify({
    version: 1,
    authorityId: bundle.authorityId,
    archiveGeneration: bundle.archiveGeneration,
    previousArchiveHash: bundle.previousArchiveHash,
    cutoffAt: new Date(bundle.cutoffAt).toISOString(),
    createdAt: new Date(bundle.createdAt).toISOString(),
    entryCount: bundle.entryCount,
    entries: bundle.entries.map((entry) =>
      JSON.parse(
        canonicalRecoveryRootTransitionWitnessChallengeArchiveEntry(entry),
      ),
    ),
  });
}

export function hashRecoveryRootTransitionWitnessChallengeArchive(
  bundle: Omit<
    RecoveryRootTransitionWitnessChallengeArchiveBundle,
    'archiveHash'
  >,
): string {
  return createHash('sha256')
    .update(DOMAIN)
    .update(
      canonicalRecoveryRootTransitionWitnessChallengeArchivePayload(bundle),
    )
    .digest('hex');
}

export function verifyRecoveryRootTransitionWitnessChallengeArchive(
  input: VerifyRecoveryRootTransitionWitnessChallengeArchiveInput,
): RecoveryRootTransitionWitnessChallengeArchiveDecision {
  const errors: string[] = [];
  const bundle = input?.bundle;
  const now = Date.parse(input?.now ?? '');
  const cutoff = Date.parse(input?.cutoffAt ?? '');
  const bundleCutoff = Date.parse(bundle?.cutoffAt ?? '');
  const createdAt = Date.parse(bundle?.createdAt ?? '');
  const entries = Array.isArray(bundle?.entries) ? bundle.entries : [];

  if (
    bundle?.version !== 1 ||
    !AUTHORITY.test(input?.authorityId ?? '') ||
    bundle.authorityId !== input.authorityId
  )
    errors.push('challenge_archive_authority_or_version_invalid');
  if (
    !Number.isSafeInteger(input?.expectedArchiveGeneration) ||
    input.expectedArchiveGeneration < 0 ||
    !Number.isSafeInteger(bundle?.archiveGeneration) ||
    bundle.archiveGeneration !== input.expectedArchiveGeneration + 1
  )
    errors.push('challenge_archive_generation_invalid');
  if (
    !HASH.test(input?.expectedPreviousArchiveHash ?? '') ||
    bundle?.previousArchiveHash !== input.expectedPreviousArchiveHash
  )
    errors.push('challenge_archive_parent_mismatch');
  if (
    !Number.isFinite(now) ||
    !Number.isFinite(cutoff) ||
    cutoff > now ||
    !Number.isFinite(bundleCutoff) ||
    bundleCutoff !== cutoff ||
    !Number.isFinite(createdAt) ||
    createdAt > now
  )
    errors.push('challenge_archive_time_window_invalid');
  if (
    !Array.isArray(bundle?.entries) ||
    entries.length < 1 ||
    entries.length > MAX_ENTRIES ||
    bundle?.entryCount !== entries.length
  )
    errors.push('challenge_archive_entry_count_invalid');

  let previousNonce = '';
  for (const entry of entries.slice(0, MAX_ENTRIES)) {
    if (
      !entry ||
      entry.authorityId !== input.authorityId ||
      !HASH.test(entry.challengeNonce ?? '') ||
      (previousNonce !== '' && entry.challengeNonce <= previousNonce)
    )
      errors.push('challenge_archive_entry_identity_or_order_invalid');
    previousNonce = entry?.challengeNonce ?? previousNonce;
    const issuedAt = Date.parse(entry?.issuedAt ?? '');
    const expiresAt = Date.parse(entry?.expiresAt ?? '');
    const recordedAt = Date.parse(entry?.recordedAt ?? '');
    const consumedAt =
      entry?.consumedAt === null ? null : Date.parse(entry?.consumedAt ?? '');
    if (
      !Number.isSafeInteger(entry?.witnessGeneration) ||
      entry.witnessGeneration < 1 ||
      !HASH.test(entry?.previousWitnessHash ?? '') ||
      !Number.isSafeInteger(entry?.rootTransitionGeneration) ||
      entry.rootTransitionGeneration < 0 ||
      !HASH.test(entry?.rootTransitionHash ?? '') ||
      (entry?.witnessGeneration === 1 && entry.previousWitnessHash !== ZERO) ||
      (entry?.rootTransitionGeneration === 0 &&
        entry.rootTransitionHash !== ZERO) ||
      !Number.isFinite(issuedAt) ||
      !Number.isFinite(expiresAt) ||
      expiresAt <= issuedAt ||
      expiresAt - issuedAt > MAX_CHALLENGE_TTL_MS ||
      expiresAt > cutoff ||
      !Number.isFinite(recordedAt) ||
      recordedAt > createdAt ||
      (consumedAt !== null &&
        (!Number.isFinite(consumedAt) ||
          consumedAt < issuedAt ||
          consumedAt >= expiresAt)) ||
      (entry?.consumedAt === null) !==
        (entry?.consumedCheckpointHash === null) ||
      (entry?.consumedCheckpointHash !== null &&
        !HASH.test(entry?.consumedCheckpointHash ?? ''))
    )
      errors.push(
        `challenge_archive_entry_invalid:${entry?.challengeNonce ?? 'unknown'}`,
      );
  }

  let archiveHash: string | null = null;
  try {
    if (entries.length >= 1 && entries.length <= MAX_ENTRIES) {
      const computed = hashRecoveryRootTransitionWitnessChallengeArchive({
        version: bundle.version,
        authorityId: bundle.authorityId,
        archiveGeneration: bundle.archiveGeneration,
        previousArchiveHash: bundle.previousArchiveHash,
        cutoffAt: bundle.cutoffAt,
        createdAt: bundle.createdAt,
        entryCount: bundle.entryCount,
        entries,
      });
      if (
        !HASH.test(bundle?.archiveHash ?? '') ||
        computed !== bundle.archiveHash
      )
        errors.push('challenge_archive_hash_mismatch');
      else archiveHash = computed;
    }
  } catch {
    errors.push('challenge_archive_canonicalization_failed');
  }

  const finalErrors = [...new Set(errors)].sort();
  const accepted = finalErrors.length === 0;
  return {
    status: accepted ? 'VERIFIED' : 'REJECTED',
    archiveHash: accepted ? archiveHash : null,
    archiveGeneration: Number.isSafeInteger(bundle?.archiveGeneration)
      ? bundle.archiveGeneration
      : 0,
    entryCount: entries.length,
    errors: finalErrors,
    automaticMutationAllowed: false,
    sourceDeletionAllowed: false,
    sourceCompactionAllowed: false,
  };
}
