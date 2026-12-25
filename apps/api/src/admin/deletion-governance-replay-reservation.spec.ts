import { generateKeyPairSync, sign } from 'node:crypto';
import {
  buildIndependentDeletionApprovalSigningMessage,
  verifyIndependentDeletionApproval,
} from './deletion-governance-independent-approval.js';
import type {
  IndependentDeletionApprovalPayload,
  IndependentDeletionApprovalSigner,
  TrustedDeletionApprover,
} from './deletion-governance-independent-approval.js';
import { InMemoryDeletionApprovalReplayReservationStore } from './deletion-governance-replay-reservation.js';

const payload: IndependentDeletionApprovalPayload = {
  approvalId: '11111111-1111-4111-8111-111111111111',
  deletionRequestId: '22222222-2222-4222-8222-222222222222',
  subjectType: 'user',
  subjectId: '33333333-3333-4333-8333-333333333333',
  requestVersion: 7,
  requestDigestSha256: 'a'.repeat(64),
  holdCode: 'manual_review',
  requestStatus: 'on_hold',
  requiredApprovalCount: 2,
};

function verifiedApproval(input: IndependentDeletionApprovalPayload = payload) {
  const first = makeSigner(input, '44444444-4444-4444-8444-444444444444', 'authority-a', 'deletion_approver');
  const second = makeSigner(input, '55555555-5555-4555-8555-555555555555', 'authority-b', 'independent_deletion_authority');
  const trusted: Record<string, TrustedDeletionApprover> = {
    [first.approval.userId]: first.trusted,
    [second.approval.userId]: second.trusted,
  };
  const decision = verifyIndependentDeletionApproval(input, [first.approval, second.approval], trusted);
  return { decision, trusted };
}

function makeSigner(
  approvalPayload: IndependentDeletionApprovalPayload,
  userId: string,
  authorityId: string,
  role: string,
) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const unsigned = { userId, authorityId, role, keyId: `key-${userId.slice(0, 8)}` };
  const signatureBase64 = sign(null, buildIndependentDeletionApprovalSigningMessage(approvalPayload, unsigned), privateKey).toString('base64');
  const approval: IndependentDeletionApprovalSigner = { ...unsigned, signatureBase64 };
  const trusted: TrustedDeletionApprover = {
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    keyId: unsigned.keyId,
    authorityId,
    role: role as TrustedDeletionApprover['role'],
    active: true,
  };
  return { approval, trusted };
}

const nonce = '0123456789abcdefghijklmnopqrstuv';

describe('in-memory deletion approval replay reservation — Stage 201', () => {
  it('reserves only a verified threshold approval and returns a non-mutating receipt', () => {
    const evidence = verifiedApproval();
    const store = new InMemoryDeletionApprovalReplayReservationStore();
    const result = store.reserve(payload, evidence.decision, nonce);
    expect(result).toMatchObject({
      decision: 'reserved',
      reasonCodes: [],
      automaticMutationAllowed: false,
      replayAllowed: false,
      releaseAllowed: false,
      deletionAllowed: false,
    });
    expect(result.reservation?.approvalHash).toBe(evidence.decision.approvalHash);
    expect(store.size).toBe(1);
  });

  it('rejects unverified, below-threshold, or hash-mismatched approval evidence', () => {
    const evidence = verifiedApproval();
    const store = new InMemoryDeletionApprovalReplayReservationStore();
    expect(store.reserve(payload, { ...evidence.decision, status: 'rejected' }, nonce).reasonCodes)
      .toContain('approval_not_verified');
    expect(store.reserve(payload, { ...evidence.decision, verifiedApproverCount: 1 }, nonce).reasonCodes)
      .toContain('approval_threshold_not_satisfied');
    expect(store.reserve(payload, { ...evidence.decision, verifiedApproverCount: Number.NaN }, nonce).reasonCodes)
      .toContain('approval_threshold_not_satisfied');
    expect(store.reserve(payload, { ...evidence.decision, errors: ['forged-error'] }, nonce).reasonCodes)
      .toContain('approval_threshold_not_satisfied');
    expect(store.reserve({ ...payload, requestVersion: 8 }, evidence.decision, nonce).reasonCodes)
      .toContain('approval_hash_payload_mismatch');
  });

  it('rejects invalid request IDs, versions, status, hashes, and nonces', () => {
    const evidence = verifiedApproval();
    const store = new InMemoryDeletionApprovalReplayReservationStore();
    expect(store.reserve({ ...payload, deletionRequestId: 'bad' }, evidence.decision, nonce).reasonCodes)
      .toContain('invalid_deletion_request_id');
    expect(store.reserve({ ...payload, requestVersion: 0 }, evidence.decision, nonce).reasonCodes)
      .toContain('invalid_request_version');
    expect(store.reserve({ ...payload, requestStatus: 'queued' }, evidence.decision, nonce).reasonCodes)
      .toContain('request_not_on_hold');
    expect(store.reserve(payload, { ...evidence.decision, approvalHash: 'bad' }, nonce).reasonCodes)
      .toContain('approval_hash_invalid');
    expect(store.reserve(payload, evidence.decision, 'short').reasonCodes).toContain('nonce_invalid');
  });

  it('rejects an identical reservation retry as replay', () => {
    const evidence = verifiedApproval();
    const store = new InMemoryDeletionApprovalReplayReservationStore();
    expect(store.reserve(payload, evidence.decision, nonce).decision).toBe('reserved');
    expect(store.reserve(payload, evidence.decision, nonce).reasonCodes).toContain('request_nonce_already_reserved');
    expect(store.size).toBe(1);
  });

  it('rejects nonce reuse with another approval and approval-hash reuse with another nonce', () => {
    const first = verifiedApproval();
    const store = new InMemoryDeletionApprovalReplayReservationStore();
    expect(store.reserve(payload, first.decision, nonce).decision).toBe('reserved');

    const secondPayload = { ...payload, approvalId: '99999999-9999-4999-8999-999999999999', requestVersion: 8 };
    const second = verifiedApproval(secondPayload);
    expect(store.reserve(secondPayload, second.decision, nonce).reasonCodes).toContain('request_nonce_already_reserved');
    expect(store.reserve(payload, first.decision, `${nonce}x`).reasonCodes).toContain('approval_hash_already_reserved');
  });

  it('allows independent requests with distinct nonces and approval hashes', () => {
    const first = verifiedApproval();
    const secondPayload = {
      ...payload,
      approvalId: '99999999-9999-4999-8999-999999999999',
      deletionRequestId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      requestVersion: 1,
    };
    const second = verifiedApproval(secondPayload);
    const store = new InMemoryDeletionApprovalReplayReservationStore();
    expect(store.reserve(payload, first.decision, nonce).decision).toBe('reserved');
    expect(store.reserve(secondPayload, second.decision, `${nonce}x`).decision).toBe('reserved');
    expect(store.size).toBe(2);
  });

  it('admits exactly one winner for eight concurrent identical claims', async () => {
    const evidence = verifiedApproval();
    const store = new InMemoryDeletionApprovalReplayReservationStore();
    const results = await Promise.all(Array.from({ length: 8 }, async () => store.reserve(payload, evidence.decision, nonce)));
    expect(results.filter((result) => result.decision === 'reserved')).toHaveLength(1);
    expect(results.filter((result) => result.decision === 'rejected')).toHaveLength(7);
    expect(store.size).toBe(1);
  });

  it('fails closed when the in-memory capacity is reached and never expires reservations', () => {
    const evidence = verifiedApproval();
    const store = new InMemoryDeletionApprovalReplayReservationStore(1);
    expect(store.reserve(payload, evidence.decision, nonce).decision).toBe('reserved');
    const nextPayload = { ...payload, approvalId: '99999999-9999-4999-8999-999999999999', deletionRequestId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' };
    const next = verifiedApproval(nextPayload);
    expect(store.reserve(nextPayload, next.decision, `${nonce}x`).reasonCodes).toContain('reservation_capacity_exceeded');
    expect(store.size).toBe(1);
  });

  it('documents the process-local boundary: a new instance has no prior reservations', () => {
    const evidence = verifiedApproval();
    const firstProcess = new InMemoryDeletionApprovalReplayReservationStore();
    expect(firstProcess.reserve(payload, evidence.decision, nonce).decision).toBe('reserved');
    const restartedProcess = new InMemoryDeletionApprovalReplayReservationStore();
    expect(restartedProcess.reserve(payload, evidence.decision, nonce).decision).toBe('reserved');
  });
});
