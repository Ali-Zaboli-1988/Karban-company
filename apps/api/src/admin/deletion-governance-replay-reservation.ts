import { randomUUID } from 'node:crypto';
import {
  calculateIndependentDeletionApprovalHash,
} from './deletion-governance-independent-approval.js';
import type {
  IndependentDeletionApprovalDecision,
  IndependentDeletionApprovalPayload,
} from './deletion-governance-independent-approval.js';

export interface DeletionApprovalReplayReservation {
  reservationId: string;
  deletionRequestId: string;
  requestVersion: number;
  approvalHash: string;
  reservedAt: string;
}

export interface DeletionApprovalReplayReservationDecision {
  decision: 'reserved' | 'rejected';
  reservation: DeletionApprovalReplayReservation | null;
  reasonCodes: string[];
  automaticMutationAllowed: false;
  replayAllowed: false;
  releaseAllowed: false;
  deletionAllowed: false;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256_PATTERN = /^[a-f0-9]{64}$/i;
const NONCE_PATTERN = /^[A-Za-z0-9_-]{22,128}$/;
const DEFAULT_MAX_RESERVATIONS = 100_000;

/**
 * Single-process replay reservation for already-verified deletion approval
 * evidence. Reservations are deliberately non-expiring and cannot be released.
 * This in-memory adapter is not durable and is not a production replay boundary.
 */
export class InMemoryDeletionApprovalReplayReservationStore {
  private readonly reservationsByRequestNonce = new Map<string, DeletionApprovalReplayReservation>();
  private readonly reservationsByApprovalHash = new Map<string, DeletionApprovalReplayReservation>();

  constructor(private readonly maxReservations = DEFAULT_MAX_RESERVATIONS) {
    if (!Number.isSafeInteger(maxReservations) || maxReservations < 1 || maxReservations > 1_000_000) {
      throw new Error('maxReservations must be an integer between 1 and 1000000.');
    }
  }

  /**
   * The method contains no await point: the two Map insertions are atomic with
   * respect to other calls in this Node.js process. A duplicate is always
   * rejected, including an identical retry; uncertain durable commits are a
   * separate reconciliation concern for later stages.
   */
  reserve(
    payload: IndependentDeletionApprovalPayload,
    approval: IndependentDeletionApprovalDecision,
    nonce: string,
  ): DeletionApprovalReplayReservationDecision {
    const reasons: string[] = [];
    if (!payload || typeof payload !== 'object') reasons.push('approval_payload_missing_or_invalid');
    else {
      if (!UUID_PATTERN.test(payload.deletionRequestId)) reasons.push('invalid_deletion_request_id');
      if (!Number.isSafeInteger(payload.requestVersion) || payload.requestVersion < 1) reasons.push('invalid_request_version');
      if (payload.requestStatus !== 'on_hold') reasons.push('request_not_on_hold');
    }
    if (!approval || typeof approval !== 'object' || approval.status !== 'verified') {
      reasons.push('approval_not_verified');
    } else {
      if (!SHA256_PATTERN.test(approval.approvalHash ?? '')) reasons.push('approval_hash_invalid');
      if (!Number.isSafeInteger(approval.requiredApprovalCount) || approval.requiredApprovalCount < 2
        || approval.requiredApprovalCount > 4
        || !Number.isSafeInteger(approval.verifiedApproverCount)
        || approval.verifiedApproverCount < approval.requiredApprovalCount
        || !Array.isArray(approval.errors) || approval.errors.length > 0) {
        reasons.push('approval_threshold_not_satisfied');
      }
      if (approval.automaticMutationAllowed !== false || approval.replayAllowed !== false
        || approval.deletionAllowed !== false || approval.releaseAllowed !== false) {
        reasons.push('approval_decision_has_unsafe_capabilities');
      }
    }
    if (!NONCE_PATTERN.test(nonce)) reasons.push('nonce_invalid');

    let expectedApprovalHash = '';
    if (reasons.length === 0) {
      try {
        expectedApprovalHash = calculateIndependentDeletionApprovalHash(payload);
        if (expectedApprovalHash !== approval.approvalHash) reasons.push('approval_hash_payload_mismatch');
      } catch {
        reasons.push('approval_payload_cannot_be_canonicalized');
      }
    }
    if (reasons.length > 0) return this.rejected(reasons);

    const requestNonceKey = `${payload.deletionRequestId.toLowerCase()}:${nonce}`;
    if (this.reservationsByRequestNonce.has(requestNonceKey)) {
      return this.rejected(['request_nonce_already_reserved']);
    }
    if (this.reservationsByApprovalHash.has(expectedApprovalHash)) {
      return this.rejected(['approval_hash_already_reserved']);
    }
    if (this.reservationsByRequestNonce.size >= this.maxReservations) {
      return this.rejected(['reservation_capacity_exceeded']);
    }

    const reservation: DeletionApprovalReplayReservation = Object.freeze({
      reservationId: randomUUID(),
      deletionRequestId: payload.deletionRequestId,
      requestVersion: payload.requestVersion,
      approvalHash: expectedApprovalHash,
      reservedAt: new Date().toISOString(),
    });
    this.reservationsByRequestNonce.set(requestNonceKey, reservation);
    this.reservationsByApprovalHash.set(expectedApprovalHash, reservation);

    return {
      decision: 'reserved',
      reservation,
      reasonCodes: [],
      automaticMutationAllowed: false,
      replayAllowed: false,
      releaseAllowed: false,
      deletionAllowed: false,
    };
  }

  get size(): number {
    return this.reservationsByRequestNonce.size;
  }

  private rejected(reasonCodes: string[]): DeletionApprovalReplayReservationDecision {
    return {
      decision: 'rejected',
      reservation: null,
      reasonCodes,
      automaticMutationAllowed: false,
      replayAllowed: false,
      releaseAllowed: false,
      deletionAllowed: false,
    };
  }
}
