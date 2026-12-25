import { describe, expect, it } from 'vitest';
import {
  reconcileAmbiguousDeletionApprovalCommit,
} from './deletion-governance-commit-reconciliation.js';
import type {
  DeletionApprovalTombstoneIdentity,
  DeletionApprovalTombstoneReader,
  DeletionApprovalTombstoneSnapshot,
} from './deletion-governance-commit-reconciliation.js';

const expected: DeletionApprovalTombstoneIdentity = {
  reservationId: '11111111-1111-4111-8111-111111111111',
  deletionRequestId: '22222222-2222-4222-8222-222222222222',
  approvalId: '33333333-3333-4333-8333-333333333333',
  requestVersion: 4,
  approvalHash: 'a'.repeat(64),
  nonceHash: 'b'.repeat(64),
};

function snapshot(
  byRequestNonce: DeletionApprovalTombstoneIdentity | null,
  byApprovalHash: DeletionApprovalTombstoneIdentity | null,
  overrides: Partial<DeletionApprovalTombstoneSnapshot> = {},
): DeletionApprovalTombstoneSnapshot {
  return {
    source: 'authoritative_primary',
    consistentSnapshot: true,
    originalTransactionResolved: true,
    byRequestNonce,
    byApprovalHash,
    ...overrides,
  };
}

function reader(value: DeletionApprovalTombstoneSnapshot): DeletionApprovalTombstoneReader {
  return { readAuthoritativeSnapshot: async () => value };
}

describe('ambiguous deletion approval COMMIT reconciliation — Stage 203', () => {
  it('confirms commit only when both unique keys return the exact same tombstone in a stable primary snapshot', async () => {
    const result = await reconcileAmbiguousDeletionApprovalCommit(expected, reader(snapshot(expected, { ...expected })));
    expect(result).toMatchObject({ status: 'committed', reservationId: expected.reservationId, errors: [] });
  });

  it('reports not committed only after the original transaction is resolved and both keys are absent', async () => {
    const result = await reconcileAmbiguousDeletionApprovalCommit(expected, reader(snapshot(null, null)));
    expect(result.status).toBe('not_committed');
    expect(result.errors).toContain('tombstone_absent_after_original_transaction_resolution');
  });

  it('does not mistake an in-flight transaction for a rolled-back insert', async () => {
    const result = await reconcileAmbiguousDeletionApprovalCommit(
      expected,
      reader(snapshot(null, null, { originalTransactionResolved: false })),
    );
    expect(result.status).toBe('unresolved');
    expect(result.errors).toContain('authoritative_stable_snapshot_not_proven');
  });

  it('rejects replica or inconsistent-snapshot reads as unresolved', async () => {
    const replica = await reconcileAmbiguousDeletionApprovalCommit(
      expected,
      reader(snapshot(null, null, { source: 'replica' })),
    );
    const inconsistent = await reconcileAmbiguousDeletionApprovalCommit(
      expected,
      reader(snapshot(null, null, { consistentSnapshot: false })),
    );
    expect(replica.status).toBe('unresolved');
    expect(inconsistent.status).toBe('unresolved');
  });

  it('rejects disagreement between the request/nonce and approval-hash lookups', async () => {
    const result = await reconcileAmbiguousDeletionApprovalCommit(expected, reader(snapshot(expected, null)));
    expect(result.status).toBe('conflict');
    expect(result.errors).toContain('unique_lookup_results_disagree');
  });

  it('rejects a row whose request, approval, reservation, version or hashes differ', async () => {
    const mismatched = { ...expected, requestVersion: 5 };
    const result = await reconcileAmbiguousDeletionApprovalCommit(expected, reader(snapshot(mismatched, mismatched)));
    expect(result.status).toBe('conflict');
    expect(result.errors).toContain('tombstone_identity_mismatch');
  });

  it('returns unresolved when the authoritative snapshot read fails and never retries', async () => {
    const failing: DeletionApprovalTombstoneReader = {
      readAuthoritativeSnapshot: async () => { throw new Error('connection lost'); },
    };
    const result = await reconcileAmbiguousDeletionApprovalCommit(expected, failing);
    expect(result.status).toBe('unresolved');
    expect(result.errors).toContain('authoritative_tombstone_snapshot_failed');
    expect(result.retryAllowed).toBe(false);
  });

  it('fails closed for malformed expected identity or reader', async () => {
    const malformed = await reconcileAmbiguousDeletionApprovalCommit(
      { ...expected, nonceHash: 'bad' }, reader(snapshot(null, null)),
    );
    expect(malformed.status).toBe('invalid_input');
    expect(malformed.errors).toContain('invalid_nonce_hash');
    const noReader = await reconcileAmbiguousDeletionApprovalCommit(
      expected, null as unknown as DeletionApprovalTombstoneReader,
    );
    expect(noReader.status).toBe('invalid_input');
    expect(noReader.errors).toContain('tombstone_reader_invalid');
  });

  it('treats malformed lookup rows as conflict rather than throwing', async () => {
    const malformed = snapshot(undefined as unknown as DeletionApprovalTombstoneIdentity, undefined as unknown as DeletionApprovalTombstoneIdentity);
    const result = await reconcileAmbiguousDeletionApprovalCommit(expected, reader(malformed));
    expect(result.status).toBe('conflict');
    expect(result.errors).toContain('tombstone_identity_mismatch');
  });

  it('never authorizes retries, replay, release, deletion or automatic mutation', async () => {
    const result = await reconcileAmbiguousDeletionApprovalCommit(expected, reader(snapshot(expected, expected)));
    expect(result).toMatchObject({ retryAllowed: false, replayAllowed: false, releaseAllowed: false, deletionAllowed: false, automaticMutationAllowed: false });
  });
});
