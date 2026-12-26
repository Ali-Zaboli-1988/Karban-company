import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  hashRecoveryRootTransitionWitnessChallengeArchive,
  verifyRecoveryRootTransitionWitnessChallengeArchive,
  type RecoveryRootTransitionWitnessChallengeArchiveBundle,
  type RecoveryRootTransitionWitnessChallengeArchiveEntry,
} from './deletion-governance-recovery-root-transition-witness-challenge-archive.js';

const ZERO = '0'.repeat(64);
const NOW = '2026-12-26T12:10:00.000Z';
const CUTOFF = '2026-12-26T12:05:00.000Z';

function entry(
  nonce = randomBytes(32).toString('hex'),
): RecoveryRootTransitionWitnessChallengeArchiveEntry {
  return {
    authorityId: 'archive-authority',
    challengeNonce: nonce,
    witnessGeneration: 1,
    previousWitnessHash: ZERO,
    rootTransitionGeneration: 0,
    rootTransitionHash: ZERO,
    issuedAt: '2026-12-26T12:00:00.000Z',
    expiresAt: '2026-12-26T12:02:00.000Z',
    consumedAt: null,
    consumedCheckpointHash: null,
    recordedAt: '2026-12-26T12:00:00.100Z',
  };
}

function bundle(
  entries = [entry()],
): RecoveryRootTransitionWitnessChallengeArchiveBundle {
  const ordered = [...entries].sort((a, b) =>
    a.challengeNonce.localeCompare(b.challengeNonce),
  );
  const payload = {
    version: 1 as const,
    authorityId: 'archive-authority',
    archiveGeneration: 1,
    previousArchiveHash: ZERO,
    cutoffAt: CUTOFF,
    createdAt: NOW,
    entryCount: ordered.length,
    entries: ordered,
  };
  return {
    ...payload,
    archiveHash: hashRecoveryRootTransitionWitnessChallengeArchive(payload),
  };
}

function verify(
  candidate: RecoveryRootTransitionWitnessChallengeArchiveBundle,
) {
  return verifyRecoveryRootTransitionWitnessChallengeArchive({
    bundle: candidate,
    authorityId: 'archive-authority',
    expectedArchiveGeneration: 0,
    expectedPreviousArchiveHash: ZERO,
    cutoffAt: CUTOFF,
    now: NOW,
  });
}

describe('recovery root-transition witness challenge archive protocol — Stage 242', () => {
  it('verifies a canonical expired-challenge archive batch', () => {
    const result = verify(
      bundle([entry('a'.repeat(64)), entry('b'.repeat(64))]),
    );
    expect(result).toMatchObject({
      status: 'VERIFIED',
      entryCount: 2,
      sourceDeletionAllowed: false,
      sourceCompactionAllowed: false,
    });
  });

  it('is invariant to object property order in archived entries', () => {
    const original = bundle([entry('a'.repeat(64))]);
    const reordered = {
      ...original,
      entries: original.entries.map((item) => ({
        recordedAt: item.recordedAt,
        consumedCheckpointHash: item.consumedCheckpointHash,
        consumedAt: item.consumedAt,
        expiresAt: item.expiresAt,
        issuedAt: item.issuedAt,
        rootTransitionHash: item.rootTransitionHash,
        rootTransitionGeneration: item.rootTransitionGeneration,
        previousWitnessHash: item.previousWitnessHash,
        witnessGeneration: item.witnessGeneration,
        challengeNonce: item.challengeNonce,
        authorityId: item.authorityId,
      })),
    };
    expect(verify(reordered).status).toBe('VERIFIED');
  });

  it('rejects a stale generation, parent fork, wrong authority and altered hash', () => {
    const original = bundle();
    expect(verify({ ...original, archiveGeneration: 3 }).errors).toContain(
      'challenge_archive_generation_invalid',
    );
    expect(
      verify({ ...original, previousArchiveHash: 'f'.repeat(64) }).errors,
    ).toContain('challenge_archive_parent_mismatch');
    expect(verify({ ...original, authorityId: 'other' }).errors).toContain(
      'challenge_archive_authority_or_version_invalid',
    );
    expect(
      verify({ ...original, archiveHash: 'f'.repeat(64) }).errors,
    ).toContain('challenge_archive_hash_mismatch');
  });

  it('rejects unexpired, post-cutoff, duplicate and unsorted challenge entries', () => {
    const base = entry('a'.repeat(64));
    const unexpired = { ...base, expiresAt: '2026-12-26T12:06:00.000Z' };
    expect(verify(bundle([unexpired])).status).toBe('REJECTED');
    const duplicate = bundle([base, { ...base }]);
    expect(verify(duplicate).status).toBe('REJECTED');
    const reverse = bundle([entry('b'.repeat(64)), entry('a'.repeat(64))]);
    expect(
      verify({
        ...reverse,
        entries: [...reverse.entries].reverse(),
        archiveHash: hashRecoveryRootTransitionWitnessChallengeArchive({
          ...reverse,
          entries: [...reverse.entries].reverse(),
        }),
      }).status,
    ).toBe('REJECTED');
  });

  it('preserves valid consumed challenge evidence and rejects genesis-pin substitutions', () => {
    const base = entry('a'.repeat(64));
    const consumed = {
      ...base,
      consumedAt: '2026-12-26T12:01:00.000Z',
      consumedCheckpointHash: 'b'.repeat(64),
    };
    expect(verify(bundle([consumed])).status).toBe('VERIFIED');
    expect(
      verify(
        bundle([
          {
            ...base,
            witnessGeneration: 1,
            previousWitnessHash: 'c'.repeat(64),
          },
        ]),
      ).status,
    ).toBe('REJECTED');
    expect(
      verify(
        bundle([
          {
            ...base,
            rootTransitionGeneration: 0,
            rootTransitionHash: 'd'.repeat(64),
          },
        ]),
      ).status,
    ).toBe('REJECTED');
    expect(
      verify(bundle([{ ...consumed, consumedAt: '2026-12-26T12:02:00.000Z' }]))
        .status,
    ).toBe('REJECTED');
  });

  it('rejects malformed consumed-state pairs, invalid challenge windows and future cutoffs', () => {
    const base = entry('a'.repeat(64));
    expect(
      verify(bundle([{ ...base, consumedAt: '2026-12-26T12:01:00.000Z' }]))
        .status,
    ).toBe('REJECTED');
    expect(
      verify(bundle([{ ...base, expiresAt: '2026-12-26T12:10:00.000Z' }]))
        .status,
    ).toBe('REJECTED');
    const original = bundle();
    expect(
      verify({ ...original, cutoffAt: '2026-12-26T12:20:00.000Z' }).status,
    ).toBe('REJECTED');
  });

  it('never authorizes deletion or compaction', () => {
    expect(verify(bundle())).toMatchObject({
      automaticMutationAllowed: false,
      sourceDeletionAllowed: false,
      sourceCompactionAllowed: false,
    });
  });
});
