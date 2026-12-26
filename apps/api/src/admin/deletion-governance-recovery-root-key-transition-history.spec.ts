import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  hashRecoveryGovernanceRootKeyTransition,
  recoveryGovernanceRootKeyFingerprint,
  signableRecoveryGovernanceRootKeyTransitionNewRootProof,
  signableRecoveryGovernanceRootKeyTransitionOldRoot,
  verifyRecoveryGovernanceRootKeyTransitionHistory,
  type SignedRecoveryGovernanceRootKeyTransition,
} from './deletion-governance-recovery-root-key-transition.js';

const ZERO = '0'.repeat(64);
const authorityId = 'karbanco-recovery-authority';
const now = '2026-12-26T12:00:00.000Z';
const roots = [generateKeyPairSync('ed25519'), generateKeyPairSync('ed25519'), generateKeyPairSync('ed25519')];
const pem = (pair: typeof roots[number]) => pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();

function makeTransition(index: number, previousTransitionHash: string): SignedRecoveryGovernanceRootKeyTransition {
  const oldPem = pem(roots[index]); const newPem = pem(roots[index + 1]);
  const transition: SignedRecoveryGovernanceRootKeyTransition = {
    version: 1, authorityId, generation: index + 1, previousTransitionHash,
    oldRootKeyId: `root-${index}`, oldRootFingerprint: recoveryGovernanceRootKeyFingerprint(oldPem),
    newRootKeyId: `root-${index + 1}`, newRootPublicKeyPem: newPem,
    newRootFingerprint: recoveryGovernanceRootKeyFingerprint(newPem),
    issuedAt: `2026-12-${25 + index}T00:00:00.000Z`,
    notBefore: `2026-12-${25 + index}T01:00:00.000Z`,
    expiresAt: `2026-12-${25 + index}T02:00:00.000Z`,
    oldRootSignatureBase64: '', newRootProofBase64: '',
  };
  transition.oldRootSignatureBase64 = sign(null,
    Buffer.from(signableRecoveryGovernanceRootKeyTransitionOldRoot(transition)), roots[index].privateKey).toString('base64');
  transition.newRootProofBase64 = sign(null,
    Buffer.from(signableRecoveryGovernanceRootKeyTransitionNewRootProof(transition)), roots[index + 1].privateKey).toString('base64');
  return transition;
}

function chain() {
  const first = makeTransition(0, ZERO);
  const second = makeTransition(1, hashRecoveryGovernanceRootKeyTransition(first));
  return [first, second];
}

describe('recovery governance root-key transition history — Stage 235', () => {
  it('verifies a complete historical chain and returns non-overlapping root validity intervals', () => {
    const transitions = chain();
    const result = verifyRecoveryGovernanceRootKeyTransitionHistory({
      authorityId, initialRootKeyId: 'root-0', initialRootPublicKeyPem: pem(roots[0]),
      initialGeneration: 0, initialTransitionHash: ZERO, transitions,
      expectedTerminalGeneration: 2, expectedTerminalTransitionHash: hashRecoveryGovernanceRootKeyTransition(transitions[1]), now,
    });
    expect(result.status).toBe('VERIFIED');
    expect(result.verifiedTransitions).toBe(2);
    expect(result.terminalRoot?.keyId).toBe('root-2');
    expect(result.historicalRootIntervals.map((item) => [item.keyId, item.validFrom, item.validUntil])).toEqual([
      ['root-0', null, transitions[0].notBefore],
      ['root-1', transitions[0].notBefore, transitions[1].notBefore],
      ['root-2', transitions[1].notBefore, null],
    ]);
  });

  it('verifies expired certificates as historical evidence at their cut-over time', () => {
    const transitions = chain();
    const result = verifyRecoveryGovernanceRootKeyTransitionHistory({
      authorityId, initialRootKeyId: 'root-0', initialRootPublicKeyPem: pem(roots[0]),
      initialGeneration: 0, initialTransitionHash: ZERO, transitions,
      expectedTerminalGeneration: 2, expectedTerminalTransitionHash: hashRecoveryGovernanceRootKeyTransition(transitions[1]),
      now: '2027-01-10T00:00:00.000Z',
    });
    expect(result.status).toBe('VERIFIED');
  });

  it('rejects missing transitions, terminal rollback and a wrong terminal hash', () => {
    const transitions = chain();
    const base = { authorityId, initialRootKeyId: 'root-0', initialRootPublicKeyPem: pem(roots[0]),
      initialGeneration: 0, initialTransitionHash: ZERO, transitions,
      expectedTerminalGeneration: 2, expectedTerminalTransitionHash: hashRecoveryGovernanceRootKeyTransition(transitions[1]), now };
    expect(verifyRecoveryGovernanceRootKeyTransitionHistory({ ...base, transitions: [transitions[0]] }).status).toBe('REJECTED');
    expect(verifyRecoveryGovernanceRootKeyTransitionHistory({ ...base, expectedTerminalGeneration: 1 }).status).toBe('REJECTED');
    expect(verifyRecoveryGovernanceRootKeyTransitionHistory({ ...base, expectedTerminalTransitionHash: 'f'.repeat(64) }).errors)
      .toContain('root_transition_history_terminal_anchor_mismatch');
  });

  it('rejects a fork, gap, reordered chain and tampered signature', () => {
    const transitions = chain();
    const base = { authorityId, initialRootKeyId: 'root-0', initialRootPublicKeyPem: pem(roots[0]),
      initialGeneration: 0, initialTransitionHash: ZERO, expectedTerminalGeneration: 2,
      expectedTerminalTransitionHash: hashRecoveryGovernanceRootKeyTransition(transitions[1]), now };
    expect(verifyRecoveryGovernanceRootKeyTransitionHistory({ ...base, transitions: [transitions[1], transitions[0]] }).status).toBe('REJECTED');
    const fork = chain(); fork[1].previousTransitionHash = 'f'.repeat(64);
    expect(verifyRecoveryGovernanceRootKeyTransitionHistory({ ...base, transitions: fork }).status).toBe('REJECTED');
    const forged = chain(); forged[0].oldRootSignatureBase64 = Buffer.alloc(64).toString('base64');
    expect(verifyRecoveryGovernanceRootKeyTransitionHistory({ ...base, transitions: forged }).status).toBe('REJECTED');
  });

  it('rejects a future cut-over and a history larger than the bound', () => {
    const transitions = chain();
    const base = { authorityId, initialRootKeyId: 'root-0', initialRootPublicKeyPem: pem(roots[0]),
      initialGeneration: 0, initialTransitionHash: ZERO, expectedTerminalGeneration: 2,
      expectedTerminalTransitionHash: hashRecoveryGovernanceRootKeyTransition(transitions[1]), now };
    expect(verifyRecoveryGovernanceRootKeyTransitionHistory({ ...base, transitions,
      now: '2026-12-25T00:30:00.000Z' }).errors).toContain('root_transition_history_future_or_invalid_cutover');
    expect(verifyRecoveryGovernanceRootKeyTransitionHistory({ ...base,
      transitions: Array.from({ length: 257 }, () => transitions[0]) }).errors).toContain('root_transition_history_size_invalid');
  });

  it('rejects a mismatched initial root pin and malformed initial anchor', () => {
    const transitions = chain();
    const result = verifyRecoveryGovernanceRootKeyTransitionHistory({
      authorityId, initialRootKeyId: 'wrong-root', initialRootPublicKeyPem: pem(roots[0]),
      initialGeneration: 0, initialTransitionHash: 'f'.repeat(64), transitions,
      expectedTerminalGeneration: 2, expectedTerminalTransitionHash: hashRecoveryGovernanceRootKeyTransition(transitions[1]), now,
    });
    expect(result.status).toBe('REJECTED');
    expect(result.terminalRoot).toBeNull();
    expect(result.historicalRootIntervals).toEqual([]);
  });
});