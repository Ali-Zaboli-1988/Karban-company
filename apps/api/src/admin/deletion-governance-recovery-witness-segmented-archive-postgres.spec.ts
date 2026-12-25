import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { hashRecoveryWitnessLifecycleEvent, signableRecoveryWitnessLifecycleEvent,
  type TrustedRecoveryWitnessGovernanceSigner } from './deletion-governance-recovery-witness-lifecycle-governance.js';
import type { RecoveryAuthorityContract } from './deletion-governance-recovery-authority-contract.js';
import { evaluateRecoveryWitnessLifecycleGovernance } from './deletion-governance-recovery-witness-lifecycle-governance.js';
import { createRecoveryWitnessLedgerSegmentCheckpoint, hashRecoveryWitnessLedgerSegmentCheckpoint, type RecoveryWitnessLedgerSegment } from './deletion-governance-recovery-witness-ledger-segmented-checkpoints.js';
import { createSignedRecoveryWitnessSegmentAnchor } from './deletion-governance-recovery-witness-independent-anchor.js';
import { RecoveryWitnessIndependentAnchorCommitUnknownError, RecoveryWitnessSegmentedArchiveCommitUnknownError,
  RecoveryWitnessSegmentedArchiveNotReadyError, RecoveryWitnessSegmentedArchivePostgres,
  type RecoveryWitnessSegmentedArchiveOptions } from './deletion-governance-recovery-witness-segmented-archive-postgres.js';

const checkpointPair = generateKeyPairSync('ed25519'); const anchorPair = generateKeyPairSync('ed25519');
const governancePairs = [generateKeyPairSync('ed25519'), generateKeyPairSync('ed25519')];
const witnessPair = generateKeyPairSync('ed25519'); const zero = '0'.repeat(64);
const authorityId = 'archive-test-authority'; const now = '2026-12-26T00:00:00.000Z';
const authority: RecoveryAuthorityContract = { authorityId, contractVersion: 1, active: true, minimumWitnesses: 1,
  allowedWitnessIds: ['witness-a'], allowedSignerKeyIds: ['governance-a', 'governance-b', 'checkpoint-key'],
  createdAt: '2026-12-24T00:00:00.000Z' };
const governanceSigners: TrustedRecoveryWitnessGovernanceSigner[] = governancePairs.map((pair, index) => ({
  keyId: `governance-${index ? 'b' : 'a'}`, publicKeyPem: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString(), active: true }));
const checkpointPublicKey = checkpointPair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const checkpointPrivateKey = checkpointPair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const trustedSigners = [...governanceSigners, { keyId: 'checkpoint-key', publicKeyPem: checkpointPublicKey, active: true }];
const startRegistry = { authorityId, evaluatedAt: '2026-12-25T00:00:00.000Z', entries: [] };
const event = { version: 1 as const, eventId: randomUUID(), authorityId, generation: 1, previousEventHash: zero,
  witnessId: 'witness-a', action: 'REGISTER' as const, occurredAt: '2026-12-25T00:00:01.000Z',
  reasonCode: 'archive.test', previousKeyFingerprint: null,
  nextWitness: { witnessId: 'witness-a', authorityId, keyId: 'witness-key',
    publicKeyPem: witnessPair.publicKey.export({ type: 'spki', format: 'pem' }).toString(), active: true }, approvals: [] as { signerKeyId: string; signatureBase64: string }[] };
event.approvals = governancePairs.map((pair, index) => ({ signerKeyId: `governance-${index ? 'b' : 'a'}`,
  signatureBase64: sign(null, Buffer.from(signableRecoveryWitnessLifecycleEvent(event)), pair.privateKey).toString('base64') }));
const eventHash = hashRecoveryWitnessLifecycleEvent(event);
const governanceDecision = evaluateRecoveryWitnessLifecycleGovernance({ authority, registry: startRegistry, events: [event],
  trustedSigners, expectedGeneration: 0, expectedHeadHash: zero, minimumApprovals: 2, now: event.occurredAt });
if (governanceDecision.status !== 'ACCEPTED' || !governanceDecision.registry) throw new Error('test_governance_fixture_invalid');
const row = { eventId: event.eventId, authorityId, generation: 1, witnessId: event.witnessId, action: event.action,
  previousEventHash: zero, eventHash, occurredAt: event.occurredAt, eventPayload: event };
function segment(): RecoveryWitnessLedgerSegment {
  const checkpoint = createRecoveryWitnessLedgerSegmentCheckpoint({ checkpointId: randomUUID(), authorityId,
    segmentIndex: 0, startGeneration: 1, parentEventHash: zero, previousCheckpointHash: zero,
    startRegistry, endRegistry: governanceDecision.registry!, events: [row], createdAt: now, keyId: 'checkpoint-key',
    privateKeyPem: checkpointPrivateKey });
  return { checkpoint, startRegistry, events: [row] };
}
const ready = { in_recovery: false, wal_level: 'replica', archive_mode: 'on', archive_command_configured: true,
  synchronous_commit: 'remote_apply', synchronous_standby_names: 'FIRST 1 (standby)', synchronous_streaming_standby_count: '1' };
function fakePool(server: string, failCommit = false) {
  const queries: string[] = [];
  const release = vi.fn();
  const connect = vi.fn(async () => client);
  const client = { query: vi.fn(async (sql: string) => {
    queries.push(sql);
    if (sql === 'COMMIT' && failCommit) throw new Error('connection reset during commit');
    if (sql.startsWith('SELECT current_database')) return { rows: [{ database_name: 'recovery', server_address: server, server_port: 5432 }] };
    if (sql.includes('pg_is_in_recovery')) return { rows: [ready] };
    if (sql.includes('recovery_witness_segment_checkpoint_heads')) return { rows: [] };
    if (sql.includes('recovery_witness_segment_independent_anchor_heads')) return { rows: [] };
    if (sql.includes('append_recovery_witness_segment_checkpoint')
      || sql.includes('append_recovery_witness_segment_independent_anchor')) return { rows: [{ append_status: 'ADVANCED' }] };
    return { rows: [] };
  }), release };
  return { pool: { connect } as unknown as Pool,
    client: client as unknown as PoolClient, queries, release, connect };
}
function options(archive: ReturnType<typeof fakePool>, anchor: ReturnType<typeof fakePool>): RecoveryWitnessSegmentedArchiveOptions {
  return { archivePool: archive.pool, independentAnchorPool: anchor.pool, authority, minimumApprovals: 2,
    checkpointSigners: trustedSigners,
    anchorSigner: { keyId: 'anchor-key', publicKeyPem: anchorPair.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
      privateKeyPem: anchorPair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), active: true }, now: () => now };
}

describe('durable segmented recovery archive and independent anchor — Stage 224', () => {
  it('persists a checkpoint then a separately signed anchor in distinct PostgreSQL endpoints', async () => {
    const archive = fakePool('10.0.0.1'); const anchor = fakePool('10.0.0.2');
    const result = await new RecoveryWitnessSegmentedArchivePostgres(options(archive, anchor)).persistSegment(segment());
    expect(result).toMatchObject({ archiveStatus: 'ADVANCED', anchorStatus: 'ADVANCED',
      archiveHead: { segmentIndex: 0, generation: 1 }, anchor: { segmentCount: 1, generation: 1, keyId: 'anchor-key' } });
    expect(archive.queries).toContain('COMMIT'); expect(anchor.queries).toContain('COMMIT');
    expect(archive.release).toHaveBeenCalledWith(false); expect(anchor.release).toHaveBeenCalledWith(false);
  });
  it('fails closed when archive and anchor point to the same PostgreSQL endpoint', async () => {
    const archive = fakePool('10.0.0.1'); const anchor = fakePool('10.0.0.1');
    await expect(new RecoveryWitnessSegmentedArchivePostgres(options(archive, anchor)).persistSegment(segment()))
      .rejects.toBeInstanceOf(RecoveryWitnessSegmentedArchiveNotReadyError);
    expect(archive.queries).not.toContain('BEGIN'); expect(anchor.queries).not.toContain('BEGIN');
  });
  it('destroys the archive connection and does not start anchor persistence after ambiguous archive COMMIT', async () => {
    const archive = fakePool('10.0.0.1', true); const anchor = fakePool('10.0.0.2');
    await expect(new RecoveryWitnessSegmentedArchivePostgres(options(archive, anchor)).persistSegment(segment()))
      .rejects.toBeInstanceOf(RecoveryWitnessSegmentedArchiveCommitUnknownError);
    expect(archive.release).toHaveBeenCalledWith(true); expect(anchor.queries).not.toContain('BEGIN');
    expect(archive.queries).not.toContain('ROLLBACK');
  });
  it('reports an unknown anchor commit separately after the archive has committed', async () => {
    const archive = fakePool('10.0.0.1'); const anchor = fakePool('10.0.0.2', true);
    await expect(new RecoveryWitnessSegmentedArchivePostgres(options(archive, anchor)).persistSegment(segment()))
      .rejects.toBeInstanceOf(RecoveryWitnessIndependentAnchorCommitUnknownError);
    expect(archive.queries).toContain('COMMIT'); expect(anchor.release).toHaveBeenCalledWith(true);
    expect(anchor.queries).not.toContain('ROLLBACK');
  });
  it('reconciles an ambiguous archive COMMIT by verifying the stored checkpoint hash', async () => {
    const archive = fakePool('10.0.0.1'); const anchor = fakePool('10.0.0.2'); const item = segment();
    const checkpointHash = hashRecoveryWitnessLedgerSegmentCheckpoint(item.checkpoint);
    archive.client.query.mockImplementation(async (sql: string) => {
      archive.queries.push(sql);
      if (sql.includes('pg_is_in_recovery')) return { rows: [{ in_recovery: false }] };
      if (sql.includes('FROM recovery_witness_segment_checkpoints')) return { rows: [{
        checkpoint_id: item.checkpoint.checkpointId, checkpoint_hash: checkpointHash, checkpoint_payload: item.checkpoint,
      }] };
      return { rows: [] };
    });
    const error = new RecoveryWitnessSegmentedArchiveCommitUnknownError(authorityId, item.checkpoint.checkpointId, checkpointHash);
    await expect(new RecoveryWitnessSegmentedArchivePostgres(options(archive, anchor)).reconcileArchiveCommit(error)).resolves.toBe('APPLIED');
    expect(archive.queries.some((sql) => sql === 'COMMIT')).toBe(false);
  });
  it('reconciles an ambiguous anchor COMMIT by validating the persisted signature and all anchor fields', async () => {
    const archive = fakePool('10.0.0.1'); const anchorDb = fakePool('10.0.0.2');
    const signed = createSignedRecoveryWitnessSegmentAnchor({ anchorId: randomUUID(), authorityId: authorityId,
      segmentCount: 1, generation: 1, headEventHash: eventHash, headCheckpointHash: 'b'.repeat(64),
      checkpointId: randomUUID(), previousAnchorHash: zero, issuedAt: now, keyId: 'anchor-key',
      privateKeyPem: anchorPair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() });
    anchorDb.client.query.mockImplementation(async (sql: string) => {
      anchorDb.queries.push(sql);
      if (sql.includes('pg_is_in_recovery')) return { rows: [{ in_recovery: false }] };
      if (sql.includes('FROM recovery_witness_segment_independent_anchors')) return { rows: [{
        anchor_hash: signed.anchorHash, anchor_id: signed.anchorId, generation: String(signed.generation), authority_id: signed.authorityId,
        segment_count: String(signed.segmentCount), head_event_hash: signed.headEventHash,
        head_checkpoint_hash: signed.headCheckpointHash, checkpoint_id: signed.checkpointId,
        previous_anchor_hash: signed.previousAnchorHash, key_id: signed.keyId, issued_at: signed.issuedAt,
        signature_base64: signed.signatureBase64,
      }] };
      return { rows: [] };
    });
    const error = new RecoveryWitnessIndependentAnchorCommitUnknownError(signed);
    await expect(new RecoveryWitnessSegmentedArchivePostgres(options(archive, anchorDb)).reconcileAnchorCommit(error)).resolves.toBe('APPLIED');
    expect(anchorDb.queries.some((sql) => sql === 'COMMIT')).toBe(false);
  });
  it('requires proven synchronous durability on both stores', async () => {
    const archive = fakePool('10.0.0.1'); const anchor = fakePool('10.0.0.2');
    archive.client.query.mockImplementation(async (sql: string) => {
      archive.queries.push(sql);
      if (sql.startsWith('SELECT current_database')) return { rows: [{ database_name: 'recovery', server_address: '10.0.0.1', server_port: 5432 }] };
      if (sql.includes('pg_is_in_recovery')) return { rows: [{ ...ready, synchronous_streaming_standby_count: '0' }] };
      return { rows: [] };
    });
    await expect(new RecoveryWitnessSegmentedArchivePostgres(options(archive, anchor)).persistSegment(segment()))
      .rejects.toBeInstanceOf(RecoveryWitnessSegmentedArchiveNotReadyError);
    expect(archive.queries).not.toContain('COMMIT'); expect(anchor.queries).not.toContain('BEGIN');
  });
  it('rejects an untrusted checkpoint before acquiring database connections', async () => {
    const archive = fakePool('10.0.0.1'); const anchor = fakePool('10.0.0.2');
    const config = options(archive, anchor); config.checkpointSigners = [];
    await expect(new RecoveryWitnessSegmentedArchivePostgres(config).persistSegment(segment()))
      .rejects.toThrow('checkpoint_signer_or_signature_invalid');
    expect(archive.connect).not.toHaveBeenCalled(); expect(anchor.connect).not.toHaveBeenCalled();
  });
});