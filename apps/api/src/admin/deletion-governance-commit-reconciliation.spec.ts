import { describe, expect, it } from 'vitest';
import {
  reconcileAmbiguousDeletionApprovalCommit,
} from './deletion-governance-commit-reconciliation.js';
import type {
  DeletionApprovalTombstoneIdentity,
  DeletionApprovalTombstoneReader,
} from './deletion-governance-commit-reconciliation.js';

const expected: DeletionApprovalTombstoneIdentity = {
  reservationId: '11111111-1111-4111-8111-111111111111',
  deletionRequestId: '22222222-2222-4222-8222-222222222222',
  approvalId: '33333333-3333-4333-8333-333333333333',
  requestVersion: 4,
  approvalHash: 'a'.repeat(64),
  nonceHash: 'b'.repeat(64),
};

function reader(
  byRequestNonce: DeletionApprovalTombstoneIdentity | null,
  byApprovalHash: DeletionApprovalTombstoneIdentity | null,
): DeletionApprovalTombstoneReader {
  return {
    findByRequestNonce: async () => byRequestNonce,
    findByApprovalHash: async () => byApprovalHash,
  };
}

describe('ambiguous deletion approval COMMIT reconciliation — Stage 203', () => {
  it('confirms commit only when both unique lookups return the exact same tombstone', async () => {
    const result = await reconcileAmbiguousDeletionApprovalCommit(expected, reader(expected, { ...expected }));
    expect(result).toMatchObject({ status: 'committed', reservationId: expected.reservationId, errors: [] });
  });

  it('reports not committed only when both authoritative lookups return no row', async () => {
    const result = await reconcileAmbiguousDeletionApprovalCommit(expected, reader(null, null));
    expect(result.status).toBe('not_committed');
    expect(result.errors).toContain('tombstone_not_found_on_authoritative_primary');
  });

  it('rejects disagreement between the request/nonce and approval-hash lookups', async () => {
    const result = await reconcileAmbiguousDeletionApprovalCommit(expected, reader(expected, null));
    expect(result.status).toBe('conflict');
    expect(result.errors).toContain('unique_lookup_results_disagree');
  });

  it('rejects a row whose request, approval, reservation, version or hashes differ', async () => {
    const mismatched = { ...expected, requestVersion: 5 };
    const result = await reconcileAmbiguousDeletionApprovalCommit(expected, reader(mismatched, mismatched));
    expect(result.status).toBe('conflict');
    expect(result.errors).toContain('tombstone_identity_mismatch');
  });

  it('returns unresolved when either authoritative read fails and never retries', async () => {
    const failing: DeletionApprovalTombstoneReader = {
      findByRequestNonce: async () => { throw new Error('connection lost'); },
      findByApprovalHash: async () => expected,
    };
    const result = await reconcileAmbiguousDeletionApprovalCommit(expected, failing);
    expect(result.status).toBe('unresolved');
    expect(result.errors).toContain('authoritative_tombstone_read_failed');
    expect(result.retryAllowed).toBe(false);
  });

  it('fails closed for malformed expected identity or reader', async () => {
    const malformed = await reconcileAmbiguousDeletionApprovalCommit({ ...expected, nonceHash: 'bad' }, reader(null, null));
    expect(malformed.status).toBe('invalid_input');
    expect(malformed.errors).toContain('invalid_nonce_hash');
    const noReader = await reconcileAmbiguousDeletionApprovalCommit(expected, null as unknown as DeletionApprovalTombstoneReader);
    expect(noReader.status).toBe('invalid_input');
    expect(noReader.errors).toContain('tombstone_reader_invalid');
  });

  it('treats malformed lookup rows as conflict rather than throwing', async () => {
    const malformed = reader(undefined as unknown as DeletionApprovalTombstoneIdentity, undefined as unknown as DeletionApprovalTombstoneIdentity);
    const result = await reconcileAmbiguousDeletionApprovalCommit(expected, malformed);
    expect(result.status).toBe('conflict');
    expect(result.errors).toContain('tombstone_identity_mismatch');
  });

  it('never authorizes retries, replay, release, deletion or automatic mutation', async () => {
    const result = await reconcileAmbiguousDeletionApprovalCommit(expected, reader(expected, expected));
    expect(result).toMatchObject({ retryAllowed: false, replayAllowed: false, releaseAllowed: false, deletionAllowed: false, automaticMutationAllowed: false });
  });
});
