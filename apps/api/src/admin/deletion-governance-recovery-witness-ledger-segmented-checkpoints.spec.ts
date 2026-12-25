import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { RecoveryAuthorityContract } from './deletion-governance-recovery-authority-contract.js';
import { evaluateRecoveryWitnessLifecycleGovernance, hashRecoveryWitnessLifecycleEvent,
  signableRecoveryWitnessLifecycleEvent, type RecoveryWitnessLifecycleEvent,
  type TrustedRecoveryWitnessGovernanceSigner } from './deletion-governance-recovery-witness-lifecycle-governance.js';
import { recoveryWitnessPublicKeyFingerprint, type RecoveryWitnessRegistryPolicy } from './deletion-governance-recovery-witness-registry.js';
import type { RecoveryWitnessLedgerPersistedEvent } from './deletion-governance-recovery-witness-ledger-reconstruction.js';
import { createRecoveryWitnessLedgerSegmentCheckpoint, hashRecoveryWitnessLedgerRegistrySnapshot,
  verifyRecoveryWitnessLedgerSegmentedHistory, hashRecoveryWitnessLedgerSegmentCheckpoint, RECOVERY_WITNESS_LEDGER_SEGMENT_MAX_EVENTS,
  type RecoveryWitnessLedgerSegment } from './deletion-governance-recovery-witness-ledger-segmented-checkpoints.js';

const authority: RecoveryAuthorityContract = { authorityId: 'segmented-authority', contractVersion: 1, active: true,
  minimumWitnesses: 1, allowedWitnessIds: ['witness-a'], allowedSignerKeyIds: ['governance-a', 'governance-b', 'checkpoint-signer'],
  createdAt: '2026-12-20T00:00:00.000Z' };
const governancePairs = [generateKeyPairSync('ed25519'), generateKeyPairSync('ed25519')];
const trustedSigners: TrustedRecoveryWitnessGovernanceSigner[] = governancePairs.map((pair, index) => ({
  keyId: `governance-${index ? 'b' : 'a'}`, publicKeyPem: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString(), active: true }));
const checkpointPair = generateKeyPairSync('ed25519');
trustedSigners.push({ keyId: 'checkpoint-signer', publicKeyPem: checkpointPair.publicKey.export({ type: 'spki', format: 'pem' }).toString(), active: true });
const witnessPair = generateKeyPairSync('ed25519');
const witness = { witnessId: 'witness-a', authorityId: authority.authorityId, keyId: 'witness-key-a',
  publicKeyPem: witnessPair.publicKey.export({ type: 'spki', format: 'pem' }).toString(), active: true };
const genesisRegistry: RecoveryWitnessRegistryPolicy = { authorityId: authority.authorityId,
  evaluatedAt: '2026-12-24T00:00:00.000Z', entries: [] };
const now = '2026-12-26T00:00:00.000Z'; const zero = '0'.repeat(64);
function makeEvent(generation: number, parentHash: string): RecoveryWitnessLifecycleEvent {
  const action = generation === 1 ? 'REGISTER' : generation % 2 === 0 ? 'SUSPEND' : 'REINSTATE';
  const event: RecoveryWitnessLifecycleEvent = { version: 1, eventId: randomUUID(), authorityId: authority.authorityId,
    generation, previousEventHash: parentHash, witnessId: witness.witnessId, action,
    occurredAt: new Date(Date.parse('2026-12-25T00:00:00.000Z') + generation * 1000).toISOString(),
    reasonCode: 'registry.segmented_test', previousKeyFingerprint: action === 'REGISTER' ? null
      : createFingerprintForCurrentKey(), nextWitness: action === 'REGISTER' ? witness : null, approvals: [] };
  event.approvals = governancePairs.map((pair, index) => ({ signerKeyId: `governance-${index ? 'b' : 'a'}`,
    signatureBase64: sign(null, Buffer.from(signableRecoveryWitnessLifecycleEvent(event)), pair.privateKey).toString('base64') }));
  return event;
}
function createFingerprintForCurrentKey(): string {
  return recoveryWitnessPublicKeyFingerprint(witness.publicKeyPem);
}
function row(event: RecoveryWitnessLifecycleEvent): RecoveryWitnessLedgerPersistedEvent {
  return { eventId: event.eventId, authorityId: event.authorityId, generation: event.generation,
    witnessId: event.witnessId, action: event.action, previousEventHash: event.previousEventHash,
    eventHash: hashRecoveryWitnessLifecycleEvent(event), occurredAt: event.occurredAt, eventPayload: event };
}
function makeSegment(index: number, events: RecoveryWitnessLedgerPersistedEvent[], startRegistry: RecoveryWitnessRegistryPolicy,
  parentEventHash: string, previousCheckpointHash: string, startGeneration: number): RecoveryWitnessLedgerSegment {
  const decision = evaluateRecoveryWitnessLifecycleGovernance({ authority, registry: startRegistry,
    events: events.map((item) => item.eventPayload), trustedSigners, expectedGeneration: startGeneration - 1,
    expectedHeadHash: parentEventHash, minimumApprovals: 2, now: events[events.length - 1].occurredAt });
  if (decision.status !== 'ACCEPTED' || !decision.registry) throw new Error(`fixture_governance_failed:${decision.errors.join(',')}`);
  const checkpoint = createRecoveryWitnessLedgerSegmentCheckpoint({ checkpointId: randomUUID(), authorityId: authority.authorityId,
    segmentIndex: index, startGeneration, parentEventHash, previousCheckpointHash, startRegistry,
    endRegistry: decision.registry, events, createdAt: now, keyId: 'checkpoint-signer',
    privateKeyPem: checkpointPair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() });
  return { checkpoint, startRegistry, events };
}
function buildHistory(count: number): RecoveryWitnessLedgerSegment[] {
  const all: RecoveryWitnessLedgerPersistedEvent[] = []; let parent = zero;
  for (let i = 1; i <= count; i += 1) { const item = row(makeEvent(i, parent)); all.push(item); parent = item.eventHash; }
  const segments: RecoveryWitnessLedgerSegment[] = []; let registry = genesisRegistry;
  let checkpointHash = zero; let eventHash = zero;
  for (let offset = 0; offset < all.length; offset += RECOVERY_WITNESS_LEDGER_SEGMENT_MAX_EVENTS) {
    const chunk = all.slice(offset, offset + RECOVERY_WITNESS_LEDGER_SEGMENT_MAX_EVENTS);
    const segment = makeSegment(segments.length, chunk, registry, eventHash, checkpointHash, offset + 1);
    segments.push(segment);
    const decision = evaluateRecoveryWitnessLifecycleGovernance({ authority, registry, events: chunk.map((item) => item.eventPayload),
      trustedSigners, expectedGeneration: offset, expectedHeadHash: eventHash, minimumApprovals: 2, now: chunk[chunk.length - 1].occurredAt });
    registry = decision.registry!; eventHash = chunk[chunk.length - 1].eventHash;
    checkpointHash = hashRecoveryWitnessLedgerSegmentCheckpoint(segment.checkpoint);
  }
  return segments;
}
function anchorFor(segments: RecoveryWitnessLedgerSegment[]) {
  const last = segments[segments.length - 1];
  return { authorityId: authority.authorityId, segmentCount: segments.length,
    generation: last.checkpoint.endGeneration, headEventHash: last.events[last.events.length - 1].eventHash,
    headCheckpointHash: hashRecoveryWitnessLedgerSegmentCheckpoint(last.checkpoint), checkpointId: last.checkpoint.checkpointId };
}
function verify(segments: RecoveryWitnessLedgerSegment[]) {
  return verifyRecoveryWitnessLedgerSegmentedHistory({ authority, genesisRegistry,
    expectedGenesisRegistryHash: hashRecoveryWitnessLedgerRegistrySnapshot(genesisRegistry), segments,
    trustedSigners, minimumApprovals: 2, now, anchor: segments.length ? anchorFor(segments) : null });
}

describe('segmented recovery witness ledger checkpoints — Stage 223', () => {
  it('verifies a history spanning multiple bounded segments and reconstructs the final Registry', () => {
    const result = verify(buildHistory(RECOVERY_WITNESS_LEDGER_SEGMENT_MAX_EVENTS + 1));
    expect(result).toMatchObject({ status: 'VERIFIED', segmentCount: 2, generation: 257, acceptedEventCount: 257,
      automaticMutationAllowed: false, replayAllowed: false, deletionAllowed: false, releaseAllowed: false });
    expect(result.registry?.entries[0]).toMatchObject({ status: 'ACTIVE', witness: { witnessId: 'witness-a', active: true } });
  });
  it('rejects a missing segment', () => expect(verify([]).status).toBe('SEGMENT_EMPTY'));
  it('detects omitted trailing segments using an independent terminal anchor', () => {
    const complete = buildHistory(257);
    const anchor = anchorFor(complete);
    expect(verifyRecoveryWitnessLedgerSegmentedHistory({ authority, genesisRegistry,
      expectedGenesisRegistryHash: hashRecoveryWitnessLedgerRegistrySnapshot(genesisRegistry),
      segments: complete.slice(0, 1), trustedSigners, minimumApprovals: 2, now, anchor }).status)
      .toBe('CHAIN_BEHIND_ANCHOR');
  });
  it('requires an independent terminal anchor and rejects a forked anchor', () => {
    const segments = buildHistory(1);
    const base = { authority, genesisRegistry, expectedGenesisRegistryHash: hashRecoveryWitnessLedgerRegistrySnapshot(genesisRegistry),
      segments, trustedSigners, minimumApprovals: 2, now };
    expect(verifyRecoveryWitnessLedgerSegmentedHistory({ ...base, anchor: null }).status).toBe('ANCHOR_MISSING');
    expect(verifyRecoveryWitnessLedgerSegmentedHistory({ ...base, anchor: { ...anchorFor(segments), headCheckpointHash: 'f'.repeat(64) } }).status)
      .toBe('ANCHOR_MISMATCH');
  });

  it('rejects an altered segment payload', () => {
    const segments = buildHistory(257); segments[0].events = [{ ...segments[0].events[0], eventHash: 'a'.repeat(64) }, ...segments[0].events.slice(1)];
    expect(verify(segments).status).toBe('SEGMENT_HASH_MISMATCH');
  });
  it('rejects a broken checkpoint parent link', () => {
    const segments = buildHistory(257); segments[1].checkpoint = { ...segments[1].checkpoint, previousCheckpointHash: 'b'.repeat(64) };
    expect(verify(segments).status).toBe('CHECKPOINT_CHAIN_MISMATCH');
  });
  it('rejects a mismatched inter-segment Registry snapshot', () => {
    const segments = buildHistory(257); segments[1].checkpoint = { ...segments[1].checkpoint, endRegistryHash: 'c'.repeat(64) };
    expect(verify(segments).status).toBe('SEGMENT_BOUNDARY_MISMATCH');
  });
  it('rejects an invalid checkpoint signature', () => {
    const segments = buildHistory(1); segments[0].checkpoint = { ...segments[0].checkpoint, signatureBase64: Buffer.alloc(64).toString('base64') };
    expect(verify(segments).status).toBe('CHECKPOINT_SIGNATURE_INVALID');
  });
  it('rejects an untrusted checkpoint signer', () => {
    const segments = buildHistory(1);
    expect(verifyRecoveryWitnessLedgerSegmentedHistory({ authority, genesisRegistry,
      expectedGenesisRegistryHash: hashRecoveryWitnessLedgerRegistrySnapshot(genesisRegistry), segments,
      trustedSigners: trustedSigners.filter((item) => item.keyId !== 'checkpoint-signer'), minimumApprovals: 2, now, anchor: anchorFor(segments) }).status)
      .toBe('CHECKPOINT_SIGNATURE_INVALID');
  });
  it('rejects a Registry boundary substitution', () => {
    const segments = buildHistory(257); segments[1].startRegistry = genesisRegistry;
    expect(verify(segments).status).toBe('REGISTRY_SNAPSHOT_MISMATCH');
  });
  it('rejects a non-contiguous segment index', () => {
    const segments = buildHistory(257); segments[1].checkpoint = { ...segments[1].checkpoint, segmentIndex: 4 };
    expect(verify(segments).status).toBe('CHECKPOINT_METADATA_INVALID');
  });
  it('rejects an oversized segment', () => {
    const segments = buildHistory(1); segments[0].events = Array.from({ length: 257 }, () => segments[0].events[0]);
    expect(verify(segments).status).toBe('SEGMENT_TOO_MANY');
  });
  it('rejects a genesis digest mismatch', () => {
    const segments = buildHistory(1);
    expect(verifyRecoveryWitnessLedgerSegmentedHistory({ authority, genesisRegistry, expectedGenesisRegistryHash: 'f'.repeat(64),
      segments, trustedSigners, minimumApprovals: 2, now, anchor: anchorFor(segments) }).status).toBe('GENESIS_SNAPSHOT_MISMATCH');
  });
  it('rejects duplicate checkpoint IDs', () => {
    const segments = buildHistory(257); segments[1].checkpoint = { ...segments[1].checkpoint, checkpointId: segments[0].checkpoint.checkpointId };
    expect(verify(segments).status).toBe('CHECKPOINT_ID_DUPLICATE');
  });
  it('rejects a forked event predecessor at a segment boundary', () => {
    const segments = buildHistory(257); segments[1].checkpoint = { ...segments[1].checkpoint, parentEventHash: 'c'.repeat(64) };
    expect(verify(segments).status).toBe('CHECKPOINT_CHAIN_MISMATCH');
  });
});