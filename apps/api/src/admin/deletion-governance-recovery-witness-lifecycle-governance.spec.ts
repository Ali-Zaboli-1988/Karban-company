import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { RecoveryAuthorityContract, RecoveryWitnessContract } from './deletion-governance-recovery-authority-contract.js';
import { recoveryWitnessPublicKeyFingerprint, type RecoveryWitnessRegistryPolicy } from './deletion-governance-recovery-witness-registry.js';
import { evaluateRecoveryWitnessLifecycleGovernance, hashRecoveryWitnessLifecycleEvent, signableRecoveryWitnessLifecycleEvent,
  type RecoveryWitnessLifecycleEvent, type TrustedRecoveryWitnessGovernanceSigner } from './deletion-governance-recovery-witness-lifecycle-governance.js';

const authority: RecoveryAuthorityContract = { authorityId: 'authority-lifecycle', contractVersion: 1, active: true,
  minimumWitnesses: 2, allowedWitnessIds: ['witness-a', 'witness-b'], allowedSignerKeyIds: ['governance-a', 'governance-b'],
  createdAt: '2026-12-20T00:00:00.000Z' };
const governancePairs = [generateKeyPairSync('ed25519'), generateKeyPairSync('ed25519')];
const governanceSigners: TrustedRecoveryWitnessGovernanceSigner[] = governancePairs.map((pair, index) => ({
  keyId: `governance-${index === 0 ? 'a' : 'b'}`, publicKeyPem: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString(), active: true,
}));
const witnessPairs = [generateKeyPairSync('ed25519'), generateKeyPairSync('ed25519'), generateKeyPairSync('ed25519')];
const witness = (keyIndex = 0, keyId = 'witness-key-1'): RecoveryWitnessContract => ({ witnessId: 'witness-a',
  authorityId: authority.authorityId, keyId, publicKeyPem: witnessPairs[keyIndex].publicKey.export({ type: 'spki', format: 'pem' }).toString(), active: true });
const initialWitness = witness();
const initialRegistry: RecoveryWitnessRegistryPolicy = { authorityId: authority.authorityId, evaluatedAt: '2026-12-25T00:00:00.000Z',
  entries: [{ witness: initialWitness, status: 'ACTIVE', registeredAt: '2026-12-24T00:00:00.000Z', expiresAt: null, revokedAt: null }] };
const NOW = '2026-12-26T00:00:00.000Z';
const GENESIS = '0'.repeat(64);

function makeEvent(overrides: Partial<RecoveryWitnessLifecycleEvent> = {}, generation = 1, previousEventHash = GENESIS): RecoveryWitnessLifecycleEvent {
  const base: RecoveryWitnessLifecycleEvent = { version: 1, eventId: `00000000-0000-4000-8000-${String(generation).padStart(12, '0')}`,
    authorityId: authority.authorityId, generation, previousEventHash, witnessId: 'witness-a', action: 'SUSPEND',
    occurredAt: `2026-12-25T0${generation}:00:00.000Z`, reasonCode: 'security.review', previousKeyFingerprint: recoveryWitnessPublicKeyFingerprint(initialWitness.publicKeyPem),
    nextWitness: null, approvals: [], ...overrides };
  base.approvals = governancePairs.map((pair, index) => ({ signerKeyId: `governance-${index === 0 ? 'a' : 'b'}`,
    signatureBase64: sign(null, Buffer.from(signableRecoveryWitnessLifecycleEvent(base)), pair.privateKey).toString('base64') }));
  return base;
}
function evaluate(events: RecoveryWitnessLifecycleEvent[], registry = initialRegistry) {
  return evaluateRecoveryWitnessLifecycleGovernance({ authority, registry, events, trustedSigners: governanceSigners,
    expectedGeneration: 0, expectedHeadHash: GENESIS, minimumApprovals: 2, now: NOW });
}

describe('recovery witness lifecycle governance — Stage 220', () => {
  it('accepts a two-person-governed suspension and returns a proposed registry projection', () => {
    const result = evaluate([makeEvent()]);
    expect(result).toMatchObject({ status: 'ACCEPTED', generation: 1, automaticMutationAllowed: false });
    expect(result.registry?.entries[0]).toMatchObject({ status: 'SUSPENDED', witness: { active: false } });
  });

  it('supports an ordered suspend then reinstate transition with a hash-linked event chain', () => {
    const first = makeEvent();
    const second = makeEvent({ action: 'REINSTATE', occurredAt: '2026-12-25T02:00:00.000Z',
      previousKeyFingerprint: recoveryWitnessPublicKeyFingerprint(initialWitness.publicKeyPem) }, 2, hashRecoveryWitnessLifecycleEvent(first));
    const result = evaluate([first, second]);
    expect(result.status).toBe('ACCEPTED');
    expect(result.generation).toBe(2);
    expect(result.registry?.entries[0]).toMatchObject({ status: 'ACTIVE', witness: { active: true } });
  });

  it('rotates an active witness key only when old fingerprint and new key identity are bound', () => {
    const next = witness(1, 'witness-key-2');
    const event = makeEvent({ action: 'ROTATE_KEY', nextWitness: next });
    const result = evaluate([event]);
    expect(result.status).toBe('ACCEPTED');
    expect(result.registry?.entries[0].witness.keyId).toBe('witness-key-2');
    expect(recoveryWitnessPublicKeyFingerprint(result.registry!.entries[0].witness.publicKeyPem))
      .toBe(recoveryWitnessPublicKeyFingerprint(next.publicKeyPem));
  });

  it('revokes permanently and refuses subsequent reinstatement', () => {
    const revoke = makeEvent({ action: 'REVOKE' });
    const after = { ...initialRegistry, entries: [{ ...initialRegistry.entries[0], status: 'REVOKED' as const,
      revokedAt: '2026-12-25T01:00:00.000Z', witness: { ...initialWitness, active: false } }] };
    const reinstate = makeEvent({ action: 'REINSTATE', occurredAt: '2026-12-25T02:00:00.000Z' });
    expect(evaluate([revoke]).registry?.entries[0].status).toBe('REVOKED');
    expect(evaluate([reinstate], after).status).toBe('REJECTED');
  });

  it('rejects a key rotation that would duplicate another registered witness key', () => {
    const other = { ...initialWitness, witnessId: 'witness-b', keyId: 'witness-key-b',
      publicKeyPem: witnessPairs[1].publicKey.export({ type: 'spki', format: 'pem' }).toString() };
    const registry = { ...initialRegistry, entries: [...initialRegistry.entries, { witness: other, status: 'ACTIVE' as const,
      registeredAt: '2026-12-24T00:00:00.000Z', expiresAt: null, revokedAt: null }] };
    const rotation = makeEvent({ action: 'ROTATE_KEY', nextWitness: { ...initialWitness, keyId: 'witness-key-rotated',
      publicKeyPem: other.publicKeyPem } });
    expect(evaluate([rotation], registry).errors).toContain('event_0_duplicate_registry_key_identity');
  });

  it('rejects insufficient approval quorum and duplicated signer approvals', () => {
    const event = makeEvent();
    expect(evaluate([{ ...event, approvals: event.approvals.slice(0, 1) }]).errors).toContain('event_0_approval_quorum_not_met');
    expect(evaluate([{ ...event, approvals: [event.approvals[0], event.approvals[0]] }]).status).toBe('REJECTED');
  });

  it('rejects a broken event parent hash and an event replay', () => {
    const event = makeEvent();
    expect(evaluate([{ ...event, previousEventHash: 'f'.repeat(64) }]).status).toBe('REJECTED');
    expect(evaluate([event, { ...event, generation: 2, eventId: '00000000-0000-4000-8000-000000000002' }]).status).toBe('REJECTED');
  });

  it('rejects an unauthorized governance signer even with a valid event signature', () => {
    const event = makeEvent();
    expect(evaluateRecoveryWitnessLifecycleGovernance({ authority, registry: initialRegistry, events: [event],
      trustedSigners: [{ ...governanceSigners[0], active: false }, governanceSigners[1]], expectedGeneration: 0,
      expectedHeadHash: GENESIS, minimumApprovals: 2, now: NOW }).status).toBe('REJECTED');
  });

  it('rejects stale or future-dated lifecycle events', () => {
    expect(evaluate([makeEvent({ occurredAt: '2026-12-27T00:00:00.000Z' })]).status).toBe('REJECTED');
  });

  it('requires registration to be allowlisted and carries the new Ed25519 key', () => {
    const registration = makeEvent({ action: 'REGISTER', witnessId: 'witness-b', previousKeyFingerprint: null,
      nextWitness: { ...witness(2, 'witness-key-b'), witnessId: 'witness-b' } });
    const emptyRegistry = { ...initialRegistry, entries: [] };
    const result = evaluate([registration], emptyRegistry);
    expect(result.status).toBe('ACCEPTED');
    expect(result.registry?.entries[0].witness.witnessId).toBe('witness-b');
  });

  it('keeps all privileged recovery actions disabled', () => {
    expect(evaluate([makeEvent()])).toMatchObject({ automaticMutationAllowed: false, replayAllowed: false,
      deletionAllowed: false, releaseAllowed: false });
  });
});