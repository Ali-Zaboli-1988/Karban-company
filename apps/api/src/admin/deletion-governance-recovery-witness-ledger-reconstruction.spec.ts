import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { RecoveryAuthorityContract } from './deletion-governance-recovery-authority-contract.js';
import { type RecoveryWitnessRegistryPolicy } from './deletion-governance-recovery-witness-registry.js';
import { hashRecoveryWitnessLifecycleEvent, signableRecoveryWitnessLifecycleEvent,
  type RecoveryWitnessLifecycleEvent, type TrustedRecoveryWitnessGovernanceSigner } from './deletion-governance-recovery-witness-lifecycle-governance.js';
import { hashRecoveryWitnessLedgerGenesisRegistry, reconstructRecoveryWitnessRegistryFromLedger,
  type RecoveryWitnessLedgerPersistedEvent, type RecoveryWitnessLedgerReconstructionInput } from './deletion-governance-recovery-witness-ledger-reconstruction.js';

const authority: RecoveryAuthorityContract = { authorityId: 'reconstruction-authority', contractVersion: 1, active: true,
  minimumWitnesses: 1, allowedWitnessIds: ['witness-a'], allowedSignerKeyIds: ['governance-a', 'governance-b'],
  createdAt: '2026-12-20T00:00:00.000Z' };
const governancePairs = [generateKeyPairSync('ed25519'), generateKeyPairSync('ed25519')];
const trustedSigners: TrustedRecoveryWitnessGovernanceSigner[] = governancePairs.map((pair, index) => ({
  keyId: `governance-${index ? 'b' : 'a'}`, publicKeyPem: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString(), active: true }));
const witnessPair = generateKeyPairSync('ed25519');
const witness = { witnessId: 'witness-a', authorityId: authority.authorityId, keyId: 'witness-key-a',
  publicKeyPem: witnessPair.publicKey.export({ type: 'spki', format: 'pem' }).toString(), active: true };
const genesisRegistry: RecoveryWitnessRegistryPolicy = { authorityId: authority.authorityId,
  evaluatedAt: '2026-12-24T00:00:00.000Z', entries: [] };
const now = '2026-12-26T00:00:00.000Z'; const genesis = '0'.repeat(64);
function makeEvent(): RecoveryWitnessLifecycleEvent {
  const event: RecoveryWitnessLifecycleEvent = { version: 1, eventId: '00000000-0000-4000-8000-000000000221',
    authorityId: authority.authorityId, generation: 1, previousEventHash: genesis, witnessId: witness.witnessId,
    action: 'REGISTER', occurredAt: '2026-12-25T01:00:00.000Z', reasonCode: 'registry.bootstrap',
    previousKeyFingerprint: null, nextWitness: witness, approvals: [] };
  event.approvals = governancePairs.map((pair, index) => ({ signerKeyId: `governance-${index ? 'b' : 'a'}`,
    signatureBase64: sign(null, Buffer.from(signableRecoveryWitnessLifecycleEvent(event)), pair.privateKey).toString('base64') }));
  return event;
}
const event = makeEvent(); const eventHash = hashRecoveryWitnessLifecycleEvent(event);
const row: RecoveryWitnessLedgerPersistedEvent = { eventId: event.eventId, authorityId: event.authorityId,
  generation: 1, witnessId: event.witnessId, action: event.action, previousEventHash: event.previousEventHash,
  eventHash, occurredAt: event.occurredAt, eventPayload: event };
function input(overrides: Partial<RecoveryWitnessLedgerReconstructionInput> = {}): RecoveryWitnessLedgerReconstructionInput {
  return { authority, genesisRegistry, expectedGenesisRegistryHash: hashRecoveryWitnessLedgerGenesisRegistry(genesisRegistry),
    events: [row], trustedSigners, minimumApprovals: 2, now,
    anchor: { authorityId: authority.authorityId, generation: 1, eventId: event.eventId, eventHash }, ...overrides };
}

describe('recovery witness ledger reconstruction — Stage 222', () => {
  it('reconstructs registry from genesis and verifies the independent terminal anchor', () => {
    const result = reconstructRecoveryWitnessRegistryFromLedger(input());
    expect(result).toMatchObject({ status: 'VERIFIED', generation: 1, headHash: eventHash,
      headEventId: event.eventId, automaticMutationAllowed: false });
    expect(result.registry?.entries[0]).toMatchObject({ status: 'ACTIVE', witness: { witnessId: 'witness-a', active: true } });
    expect(result.auditEventId).toMatch(/^[a-f0-9]{64}$/);
  });
  it('rejects a tampered genesis snapshot', () => {
    expect(reconstructRecoveryWitnessRegistryFromLedger(input({ expectedGenesisRegistryHash: 'f'.repeat(64) })).status)
      .toBe('GENESIS_SNAPSHOT_MISMATCH');
  });
  it('detects event payload/hash tampering', () => {
    const tampered = { ...row, eventPayload: { ...event, reasonCode: 'tampered.reason' } };
    expect(reconstructRecoveryWitnessRegistryFromLedger(input({ events: [tampered] })).status).toBe('EVENT_HASH_MISMATCH');
  });
  it('detects row-to-payload column substitution', () => {
    expect(reconstructRecoveryWitnessRegistryFromLedger(input({ events: [{ ...row, action: 'REVOKE' }] })).status)
      .toBe('MALFORMED_EVENT');
  });
  it('detects generation gaps and reordered history', () => {
    expect(reconstructRecoveryWitnessRegistryFromLedger(input({ events: [{ ...row, generation: 2 }] })).status)
      .toBe('GENERATION_GAP');
  });
  it('detects a broken parent link', () => {
    const changed = { ...event, previousEventHash: 'a'.repeat(64) };
    expect(reconstructRecoveryWitnessRegistryFromLedger(input({ events: [{ ...row, previousEventHash: 'a'.repeat(64), eventPayload: changed }] })).status)
      .toBe('PARENT_HASH_MISMATCH');
  });
  it('requires a matching independent head anchor', () => {
    expect(reconstructRecoveryWitnessRegistryFromLedger(input({ anchor: null })).status).toBe('ANCHOR_MISSING');
    expect(reconstructRecoveryWitnessRegistryFromLedger(input({ anchor: { ...input().anchor!, eventHash: 'e'.repeat(64) } })).status)
      .toBe('ANCHOR_HASH_MISMATCH');
  });
  it('distinguishes a ledger behind or ahead of the independent anchor', () => {
    expect(reconstructRecoveryWitnessRegistryFromLedger(input({ anchor: { ...input().anchor!, generation: 2 } })).status)
      .toBe('CHAIN_BEHIND_ANCHOR');
    expect(reconstructRecoveryWitnessRegistryFromLedger(input({ anchor: { ...input().anchor!, generation: 0 } })).status)
      .toBe('CHAIN_AHEAD_OF_ANCHOR');
  });
  it('rejects an event signed by an untrusted governance set', () => {
    expect(reconstructRecoveryWitnessRegistryFromLedger(input({ trustedSigners: [] })).status).toBe('GOVERNANCE_INVALID');
  });
  it('keeps privileged actions disabled for every outcome', () => {
    expect(reconstructRecoveryWitnessRegistryFromLedger(input({ anchor: null }))).toMatchObject({
      automaticMutationAllowed: false, replayAllowed: false, deletionAllowed: false, releaseAllowed: false });
  });
  it('rejects an empty or oversized history instead of inferring a state', () => {
    expect(reconstructRecoveryWitnessRegistryFromLedger(input({ events: [] })).status).toBe('CHAIN_EMPTY');
    expect(reconstructRecoveryWitnessRegistryFromLedger(input({ events: Array.from({ length: 257 }, () => row) })).status)
      .toBe('CHAIN_TOO_LARGE');
  });
  it('rejects a head anchor bound to another authority or event identity', () => {
    expect(reconstructRecoveryWitnessRegistryFromLedger(input({ anchor: { ...input().anchor!, authorityId: 'other' } })).status)
      .toBe('AUTHORITY_MISMATCH');
    expect(reconstructRecoveryWitnessRegistryFromLedger(input({ anchor: { ...input().anchor!, eventId: '00000000-0000-4000-8000-000000000222' } })).status)
      .toBe('ANCHOR_EVENT_MISMATCH');
  });
  it('rejects duplicate event identities', () => {
    expect(reconstructRecoveryWitnessRegistryFromLedger(input({ events: [row, row] })).status).toBe('DUPLICATE_EVENT');
  });
  it('rejects an authority mismatch in a ledger row', () => {
    expect(reconstructRecoveryWitnessRegistryFromLedger(input({ events: [{ ...row, authorityId: 'other' }] })).status)
      .toBe('AUTHORITY_MISMATCH');
  });
});