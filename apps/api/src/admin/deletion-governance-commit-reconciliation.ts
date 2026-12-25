export interface DeletionApprovalTombstoneIdentity {
  reservationId: string;
  deletionRequestId: string;
  approvalId: string;
  requestVersion: number;
  approvalHash: string;
  nonceHash: string;
}

export interface DeletionApprovalTombstoneSnapshot {
  source: 'authoritative_primary' | 'replica' | 'unknown';
  consistentSnapshot: boolean;
  originalTransactionResolved: boolean;
  byRequestNonce: DeletionApprovalTombstoneIdentity | null;
  byApprovalHash: DeletionApprovalTombstoneIdentity | null;
}

export interface DeletionApprovalTombstoneReader {
  /**
   * Must read both unique keys in one consistent snapshot from the writable
   * authoritative primary, after the original transaction is known to have
   * ended. A normal SELECT returning no visible row is not sufficient while
   * the original transaction may still be in flight.
   */
  readAuthoritativeSnapshot(
    expected: DeletionApprovalTombstoneIdentity,
  ): Promise<DeletionApprovalTombstoneSnapshot>;
}

export interface DeletionApprovalCommitReconciliationDecision {
  status: 'committed' | 'not_committed' | 'conflict' | 'unresolved' | 'invalid_input';
  reservationId: string | null;
  errors: string[];
  retryAllowed: false;
  automaticMutationAllowed: false;
  replayAllowed: false;
  deletionAllowed: false;
  releaseAllowed: false;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256_PATTERN = /^[a-f0-9]{64}$/i;

/**
 * Reconciles an ambiguous tombstone COMMIT without retrying the INSERT.
 * A negative result is emitted only after the original transaction is known
 * to be resolved and both keys were read from one authoritative-primary
 * snapshot. This contract does not itself implement or prove that adapter.
 */
export async function reconcileAmbiguousDeletionApprovalCommit(
  expected: DeletionApprovalTombstoneIdentity,
  reader: DeletionApprovalTombstoneReader,
): Promise<DeletionApprovalCommitReconciliationDecision> {
  const inputErrors: string[] = [];
  if (!expected || typeof expected !== 'object') inputErrors.push('expected_tombstone_missing');
  else {
    if (!UUID_PATTERN.test(expected.reservationId)) inputErrors.push('invalid_reservation_id');
    if (!UUID_PATTERN.test(expected.deletionRequestId)) inputErrors.push('invalid_deletion_request_id');
    if (!UUID_PATTERN.test(expected.approvalId)) inputErrors.push('invalid_approval_id');
    if (!Number.isSafeInteger(expected.requestVersion) || expected.requestVersion < 1) inputErrors.push('invalid_request_version');
    if (!SHA256_PATTERN.test(expected.approvalHash)) inputErrors.push('invalid_approval_hash');
    if (!SHA256_PATTERN.test(expected.nonceHash)) inputErrors.push('invalid_nonce_hash');
  }
  if (!reader || typeof reader.readAuthoritativeSnapshot !== 'function') inputErrors.push('tombstone_reader_invalid');
  if (inputErrors.length > 0) return decision('invalid_input', null, inputErrors);

  let snapshot: DeletionApprovalTombstoneSnapshot;
  try {
    snapshot = await reader.readAuthoritativeSnapshot(expected);
  } catch {
    return decision('unresolved', null, ['authoritative_tombstone_snapshot_failed']);
  }

  if (!snapshot || typeof snapshot !== 'object'
    || snapshot.source !== 'authoritative_primary'
    || snapshot.consistentSnapshot !== true
    || snapshot.originalTransactionResolved !== true) {
    return decision('unresolved', null, ['authoritative_stable_snapshot_not_proven']);
  }

  const byRequestNonce = snapshot.byRequestNonce;
  const byApprovalHash = snapshot.byApprovalHash;
  if (byRequestNonce === null && byApprovalHash === null) {
    return decision('not_committed', null, ['tombstone_absent_after_original_transaction_resolution']);
  }
  if (byRequestNonce === null || byApprovalHash === null) {
    return decision('conflict', null, ['unique_lookup_results_disagree']);
  }
  if (!matchesIdentity(byRequestNonce, expected)
    || !matchesIdentity(byApprovalHash, expected)
    || !matchesIdentity(byRequestNonce, byApprovalHash)) {
    return decision('conflict', null, ['tombstone_identity_mismatch']);
  }
  return decision('committed', expected.reservationId, []);
}

function matchesIdentity(
  actual: DeletionApprovalTombstoneIdentity | null | undefined,
  expected: DeletionApprovalTombstoneIdentity,
): boolean {
  if (!actual || typeof actual !== 'object') return false;
  if (typeof actual.reservationId !== 'string'
    || typeof actual.deletionRequestId !== 'string'
    || typeof actual.approvalId !== 'string'
    || typeof actual.approvalHash !== 'string'
    || typeof actual.nonceHash !== 'string') return false;
  return actual.reservationId.toLowerCase() === expected.reservationId.toLowerCase()
    && actual.deletionRequestId.toLowerCase() === expected.deletionRequestId.toLowerCase()
    && actual.approvalId.toLowerCase() === expected.approvalId.toLowerCase()
    && actual.requestVersion === expected.requestVersion
    && actual.approvalHash.toLowerCase() === expected.approvalHash.toLowerCase()
    && actual.nonceHash.toLowerCase() === expected.nonceHash.toLowerCase();
}

function decision(
  status: DeletionApprovalCommitReconciliationDecision['status'],
  reservationId: string | null,
  errors: string[],
): DeletionApprovalCommitReconciliationDecision {
  return {
    status,
    reservationId,
    errors,
    retryAllowed: false,
    automaticMutationAllowed: false,
    replayAllowed: false,
    deletionAllowed: false,
    releaseAllowed: false,
  };
}
