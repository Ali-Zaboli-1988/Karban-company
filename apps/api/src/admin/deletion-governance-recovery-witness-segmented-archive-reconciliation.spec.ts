import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import type { RecoveryAuthorityContract } from './deletion-governance-recovery-authority-contract.js';
import { createSignedRecoveryWitnessSegmentAnchor } from './deletion-governance-recovery-witness-independent-anchor.js';
import { hashRecoveryWitnessLifecycleEvent, signableRecoveryWitnessLifecycleEvent,
  type RecoveryWitnessLifecycleEvent, type TrustedRecoveryWitnessGovernanceSigner } from './deletion-governance-recovery-witness-lifecycle-governance.js';
import { createRecoveryWitnessLedgerSegmentCheckpoint, hashRecoveryWitnessLedgerRegistrySnapshot,
  hashRecoveryWitnessLedgerSegmentCheckpoint, type RecoveryWitnessLedgerSegment } from './deletion-governance-recovery-witness-ledger-segmented-checkpoints.js';
import type { RecoveryWitnessLedgerPersistedEvent } from './deletion-governance-recovery-witness-ledger-reconstruction.js';
import { type RecoveryWitnessRegistryPolicy } from './deletion-governance-recovery-witness-registry.js';
import { reconcileRecoveryWitnessSegmentedArchive, RecoveryWitnessSegmentedArchiveReader,
  reconcileRecoveryWitnessSegmentedArchiveWithTrustRegistry, type RecoveryWitnessArchiveReconciliationInput } from './deletion-governance-recovery-witness-segmented-archive-reconciliation.js';
import { createRecoveryAnchorTrustApproval, hashRecoveryAnchorTrustEvent, type RecoveryAnchorTrustEvent,
  type RecoveryAnchorTrustGovernanceSigner } from './deletion-governance-recovery-witness-anchor-trust-registry.js';

const authorityId = 'stage-225-reconciliation'; const now = '2026-12-26T00:00:00.000Z'; const zero = '0'.repeat(64);
const authority: RecoveryAuthorityContract = { authorityId, contractVersion: 1, active: true, minimumWitnesses: 1,
  allowedWitnessIds: ['witness-a'], allowedSignerKeyIds: ['approval-a', 'approval-b', 'checkpoint-key', 'anchor-key'],
  createdAt: '2026-12-20T00:00:00.000Z' };
const governancePairs = [generateKeyPairSync('ed25519'), generateKeyPairSync('ed25519')];
const checkpointPair = generateKeyPairSync('ed25519'); const anchorPair = generateKeyPairSync('ed25519');
const witnessPair = generateKeyPairSync('ed25519');
const trustedSigners: TrustedRecoveryWitnessGovernanceSigner[] = governancePairs.map((pair, index) => ({
  keyId: `approval-${index ? 'b' : 'a'}`, publicKeyPem: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString(), active: true }));
trustedSigners.push({ keyId: 'checkpoint-key', publicKeyPem: checkpointPair.publicKey.export({ type: 'spki', format: 'pem' }).toString(), active: true });
const anchorSigners = [{ keyId: 'anchor-key', publicKeyPem: anchorPair.publicKey.export({ type: 'spki', format: 'pem' }).toString(), active: true }];
const genesisRegistry: RecoveryWitnessRegistryPolicy = { authorityId, evaluatedAt: '2026-12-24T00:00:00.000Z', entries: [] };
const witness = { witnessId: 'witness-a', authorityId, keyId: 'witness-key',
  publicKeyPem: witnessPair.publicKey.export({ type: 'spki', format: 'pem' }).toString(), active: true };
function build(): RecoveryWitnessArchiveReconciliationInput {
  const event: RecoveryWitnessLifecycleEvent = { version: 1, eventId: randomUUID(), authorityId, generation: 1,
    previousEventHash: zero, witnessId: witness.witnessId, action: 'REGISTER', occurredAt: '2026-12-25T00:00:01.000Z',
    reasonCode: 'recovery.reconcile_test', previousKeyFingerprint: null, nextWitness: witness, approvals: [] };
  event.approvals = governancePairs.map((pair, index) => ({ signerKeyId: `approval-${index ? 'b' : 'a'}`,
    signatureBase64: sign(null, Buffer.from(signableRecoveryWitnessLifecycleEvent(event)), pair.privateKey).toString('base64') }));
  const eventHash = hashRecoveryWitnessLifecycleEvent(event);
  const row: RecoveryWitnessLedgerPersistedEvent = { eventId: event.eventId, authorityId, generation: 1,
    witnessId: event.witnessId, action: event.action, previousEventHash: zero, eventHash,
    occurredAt: event.occurredAt, eventPayload: event };
  const endRegistry: RecoveryWitnessRegistryPolicy = { authorityId, evaluatedAt: event.occurredAt,
    entries: [{ witness, status: 'ACTIVE', registeredAt: event.occurredAt, expiresAt: null, revokedAt: null }] };
  const checkpoint = createRecoveryWitnessLedgerSegmentCheckpoint({ checkpointId: randomUUID(), authorityId,
    segmentIndex: 0, startGeneration: 1, parentEventHash: zero, previousCheckpointHash: zero,
    startRegistry: genesisRegistry, endRegistry, events: [row], createdAt: now, keyId: 'checkpoint-key',
    privateKeyPem: checkpointPair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() });
  const segment: RecoveryWitnessLedgerSegment = { checkpoint, startRegistry: genesisRegistry, events: [row] };
  const checkpointHash = hashRecoveryWitnessLedgerSegmentCheckpoint(checkpoint);
  const anchor = createSignedRecoveryWitnessSegmentAnchor({ anchorId: randomUUID(), authorityId, segmentCount: 1,
    generation: 1, headEventHash: eventHash, headCheckpointHash: checkpointHash, checkpointId: checkpoint.checkpointId,
    previousAnchorHash: zero, issuedAt: now, keyId: 'anchor-key',
    privateKeyPem: anchorPair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() });
  return { authority, genesisRegistry, expectedGenesisRegistryHash: hashRecoveryWitnessLedgerRegistrySnapshot(genesisRegistry),
    segments: [segment], anchors: [anchor], ledgerEvents: [row], trustedSigners, anchorSigners, minimumApprovals: 2, now,
    archiveHead: { segmentIndex: 0, generation: 1, checkpointId: checkpoint.checkpointId, checkpointHash },
    anchorHead: { segmentCount: 1, generation: 1, anchorId: anchor.anchorId, anchorHash: anchor.anchorHash },
    ledgerHead: { generation: 1, eventId: event.eventId, eventHash } };
}

describe('segmented recovery archive reconciliation — Stage 225', () => {
  it('reconciles archive, independent anchor chain and lifecycle ledger and rehydrates Registry read-only', () => {
    const result = reconcileRecoveryWitnessSegmentedArchive(build());
    expect(result).toMatchObject({ status: 'VERIFIED', segmentCount: 1, generation: 1, acceptedEventCount: 1,
      automaticMutationAllowed: false, replayAllowed: false, deletionAllowed: false, releaseAllowed: false });
    expect(result.reconstructedRegistry?.entries[0]).toMatchObject({ status: 'ACTIVE', witness: { witnessId: 'witness-a' } });
    expect(result.auditEventId).toHaveLength(64); expect(result.auditRecordHash).toHaveLength(64);
  });
  it('detects an anchor chain that is behind the archive', () => {
    const input = build(); input.anchors = [];
    expect(reconcileRecoveryWitnessSegmentedArchive(input).status).toBe('ANCHOR_MISSING');
  });
  it('rejects a tampered anchor signature and does not trust the database head projection', () => {
    const input = build(); input.anchors[0] = { ...input.anchors[0], headEventHash: 'a'.repeat(64) };
    expect(reconcileRecoveryWitnessSegmentedArchive(input).status).toBe('ANCHOR_CHAIN_INVALID');
  });
  it('detects lifecycle events beyond the archived segment boundary', () => {
    const input = build(); const extra = { ...input.ledgerEvents[0], generation: 2, eventId: randomUUID() };
    input.ledgerEvents = [...input.ledgerEvents, extra]; input.ledgerHead = { generation: 2, eventId: extra.eventId, eventHash: extra.eventHash };
    expect(reconcileRecoveryWitnessSegmentedArchive(input).status).toBe('ARCHIVE_BEHIND_LEDGER');
  });
  it('detects archive generations missing from the lifecycle ledger', () => {
    const input = build(); input.ledgerEvents = []; 
    expect(reconcileRecoveryWitnessSegmentedArchive(input).status).toBe('LEDGER_MISSING');
  });
  it('detects altered lifecycle event rows even when the head projection looks current', () => {
    const input = build(); input.ledgerEvents[0] = { ...input.ledgerEvents[0], eventHash: 'f'.repeat(64) };
    expect(reconcileRecoveryWitnessSegmentedArchive(input).status).toBe('LEDGER_PROJECTION_MISMATCH');
  });
  it('rejects an anchor signer that reuses a checkpoint signer key', () => {
    const input = build(); input.anchorSigners = [{ keyId: 'anchor-key',
      publicKeyPem: checkpointPair.publicKey.export({ type: 'spki', format: 'pem' }).toString(), active: true }];
    expect(reconcileRecoveryWitnessSegmentedArchive(input).status).toBe('ANCHOR_CHAIN_INVALID');
  });
  it('detects a stale archive head projection', () => {
    const input = build(); input.archiveHead = { ...input.archiveHead!, generation: 0 };
    expect(reconcileRecoveryWitnessSegmentedArchive(input).status).toBe('HEAD_PROJECTION_MISMATCH');
  });

  it('uses the quorum-verified durable anchor trust ledger instead of caller-supplied anchor keys', () => {
    const { anchorSigners: _untrusted, ...reconciliation } = build();
    const governancePairs = [generateKeyPairSync('ed25519'), generateKeyPairSync('ed25519')];
    const governanceSigners: RecoveryAnchorTrustGovernanceSigner[] = governancePairs.map((pair, index) => ({
      keyId: `approval-${index ? 'b' : 'a'}`, publicKeyPem: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString(), active: true }));
    const event: RecoveryAnchorTrustEvent = { version: 1, eventId: randomUUID(), authorityId, generation: 1,
      previousEventHash: zero, action: 'REGISTER', keyId: 'anchor-key', occurredAt: '2026-12-25T00:00:00.000Z',
      reasonCode: 'anchor.register', previousKeyFingerprint: null, nextKeyId: 'anchor-key',
      nextPublicKeyPem: anchorPair.publicKey.export({ type: 'spki', format: 'pem' }).toString(), approvals: [] };
    event.approvals = governancePairs.map((pair, index) => createRecoveryAnchorTrustApproval(event,
      `approval-${index ? 'b' : 'a'}`, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()));
    const trustEventHash = hashRecoveryAnchorTrustEvent(event);
    const result = reconcileRecoveryWitnessSegmentedArchiveWithTrustRegistry({ ...reconciliation,
      trustRegistry: { authority, events: [event], governanceSigners, minimumApprovals: 2,
        expectedGeneration: 1, expectedHeadHash: trustEventHash, now } });
    expect(result.status).toBe('VERIFIED');
  });
  it('rejects duplicate anchor signer identities', () => {
    const input = build(); input.anchorSigners = [...input.anchorSigners, ...input.anchorSigners];
    expect(reconcileRecoveryWitnessSegmentedArchive(input).status).toBe('ANCHOR_CHAIN_INVALID');
  });
  it('loads both stores using primary-only, read-only repeatable-read transactions', async () => {
    const makePool = (address: string) => {
      const queries: string[] = []; const release = vi.fn();
      const client = { query: vi.fn(async (sql: string) => {
        queries.push(sql);
        if (sql.includes('pg_is_in_recovery')) return { rows: [{ in_recovery: false }] };
        if (sql.includes('current_database')) return { rows: [{ database_name: 'recovery', server_address: address, server_port: 5432 }] };
        return { rows: [] };
      }), release };
      return { pool: { connect: vi.fn(async () => client) } as unknown as Pool, queries, release };
    };
    const archive = makePool('10.0.0.10'); const anchor = makePool('10.0.0.20');
    const loaded = await new RecoveryWitnessSegmentedArchiveReader({ archivePool: archive.pool,
      independentAnchorPool: anchor.pool, authorityId }).load();
    expect(loaded).toEqual({ segments: [], ledgerEvents: [], anchors: [], archiveHead: null, anchorHead: null, ledgerHead: null });
    expect(archive.queries).toContain('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    expect(anchor.queries).toContain('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    expect(archive.queries).toContain('COMMIT'); expect(anchor.queries).toContain('COMMIT');
    expect([...archive.queries, ...anchor.queries].some((sql) => /\b(INSERT|UPDATE|DELETE|TRUNCATE)\b/i.test(sql))).toBe(false);
    expect(archive.release).toHaveBeenCalledWith(false); expect(anchor.release).toHaveBeenCalledWith(false);
  });
  it('refuses to read the archive and independent anchor from the same PostgreSQL endpoint', async () => {
    const makePool = () => {
      const queries: string[] = []; const release = vi.fn();
      const client = { query: vi.fn(async (sql: string) => {
        queries.push(sql);
        if (sql.includes('pg_is_in_recovery')) return { rows: [{ in_recovery: false }] };
        if (sql.includes('current_database')) return { rows: [{ database_name: 'recovery', server_address: '10.0.0.10', server_port: 5432 }] };
        return { rows: [] };
      }), release };
      return { pool: { connect: vi.fn(async () => client) } as unknown as Pool, queries, release };
    };
    const archive = makePool(); const anchor = makePool();
    await expect(new RecoveryWitnessSegmentedArchiveReader({ archivePool: archive.pool,
      independentAnchorPool: anchor.pool, authorityId }).load()).rejects.toThrow('distinct_postgres_endpoints');
    expect(archive.queries).not.toContain('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    expect(archive.release).toHaveBeenCalledWith(false);
    expect(anchor.release).toHaveBeenCalledWith(false);
  });
});