export interface DeletionApprovalTombstoneIdentity {
  reservationId: string;
  deletionRequestId: string;
  approvalId: string;
  requestVersion: number;
  approvalHash: string;
  nonceHash: string;
}

export interface DeletionApprovalTombstoneReader {
  findByRequestNonce(deletionRequestId: string, nonceHash: string): Promise<DeletionApprovalTombstoneIdentity | null>;
  findByApprovalHash(approvalHash: string): Promise<DeletionApprovalTombstoneIdentity | null>;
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
 * Reconciles an ambiguous tombstone COMMIT by checking both unique lookup keys.
 * The reader must query the authoritative primary; this contract never retries
 * an INSERT and never authorizes replay, release, deletion or mutation.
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
  if (!reader || typeof reader.findByRequestNonce !== 'function' || typeof reader.findByApprovalHash !== 'function') {
    inputErrors.push('tombstone_reader_invalid');
  }
  if (inputErrors.length > 0) return decision('invalid_input', null, inputErrors);

  let byRequestNonce: DeletionApprovalTombstoneIdentity | null;
  let byApprovalHash: DeletionApprovalTombstoneIdentity | null;
  try {
    [byRequestNonce, byApprovalHash] = await Promise.all([
      reader.findByRequestNonce(expected.deletionRequestId, expected.nonceHash),
      reader.findByApprovalHash(expected.approvalHash),
    ]);
  } catch {
    return decision('unresolved', null, ['authoritative_tombstone_read_failed']);
  }

  if (byRequestNonce === null && byApprovalHash === null) {
    return decision('not_committed', null, ['tombstone_not_found_on_authoritative_primary']);
  }
  if (byRequestNonce === null || byApprovalHash === null) {
    return decision('conflict', null, ['unique_lookup_results_disagree']);
  }

  if (!matchesIdentity(byRequestNonce, expected) || !matchesIdentity(byApprovalHash, expected)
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
