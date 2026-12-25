import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  hashRecoveryCheckpoint,
  type IndependentRecoveryObservation,
  type RecoveryCheckpoint,
  type TrustedRecoverySigner,
} from './deletion-governance-recovery-checkpoint-verifier.js';
import {
  evaluateRecoveryHighWaterAdvance,
  type RecoveryHighWaterHead,
  type RecoveryHighWaterHistoryEntry,
} from './deletion-governance-recovery-high-water-authority.js';

const pair = generateKeyPairSync('ed25519');
const publicKeyPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const signers: Readonly<Record<string, TrustedRecoverySigner>> = {
  'recovery-key-a': { authorityId: 'authority-a', publicKeyPem, active: true },
};
const genesis = '0'.repeat(64);
function checkpoint(generation = 1, parentHash = genesis, checkpointId = '11111111-1111-4111-8111-111111111111'): RecoveryCheckpoint {
  const value: RecoveryCheckpoint = {
    checkpointId, authorityId: 'authority-a', generation, parentHash,
    ledgerHash: 'a'.repeat(64), createdAt: `2026-12-26T00:0${generation}:00.000Z`,
    keyId: 'recovery-key-a', signatureBase64: '',
  };
  const canonical = JSON.stringify({
    authorityId: value.authorityId, checkpointId: value.checkpointId,
    createdAt: new Date(value.createdAt).toISOString(), generation: value.generation,
    keyId: value.keyId, ledgerHash: value.ledgerHash, parentHash: value.parentHash, version: 1,
  });
  value.signatureBase64 = sign(null, Buffer.from(`KARBANCO:RECOVERY-CHECKPOINT:V1\n${canonical}`), pair.privateKey).toString('base64');
  return value;
}
function observation(value: RecoveryCheckpoint): IndependentRecoveryObservation {
  return {
    observationId: '22222222-2222-4222-8222-222222222222', sourceId: 'independent-witness-a',
    authorityId: value.authorityId, generation: value.generation,
    checkpointHash: hashRecoveryCheckpoint(value), observedAt: '2026-12-26T00:10:00.000Z',
  };
}
function input(value: RecoveryCheckpoint, overrides: Partial<Parameters<typeof evaluateRecoveryHighWaterAdvance>[0]> = {}) {
  const currentHead: RecoveryHighWaterHead | null = value.generation === 1 ? null : {
    authorityId: 'authority-a', generation: value.generation - 1,
    checkpointId: '33333333-3333-4333-8333-333333333333', checkpointHash: value.parentHash,
  };
  const history: RecoveryHighWaterHistoryEntry[] = currentHead ? [{ ...currentHead }] : [];
  return {
    checkpoint: value, trustedSigners: signers, observation: observation(value), currentHead,
    expectedHead: { generation: currentHead?.generation ?? 0, checkpointHash: currentHead?.checkpointHash ?? genesis },
    history, ...overrides,
  };
}

describe('independent recovery high-water authority — Stage 213', () => {
  it('advances exactly one generation from the genesis anchor', () => {
    const proposed = checkpoint();
    expect(evaluateRecoveryHighWaterAdvance(input(proposed))).toMatchObject({
      status: 'ADVANCED', generation: 1, nextHead: { authorityId: 'authority-a', generation: 1, checkpointHash: hashRecoveryCheckpoint(proposed) },
    });
  });

  it('requires the next contiguous generation and exact current parent hash', () => {
    const previous = checkpoint();
    const head = { authorityId: 'authority-a', generation: 1, checkpointId: previous.checkpointId, checkpointHash: hashRecoveryCheckpoint(previous) };
    const proposed = checkpoint(3, head.checkpointHash, '44444444-4444-4444-8444-444444444444');
    const result = evaluateRecoveryHighWaterAdvance(input(proposed, {
      currentHead: head, expectedHead: { generation: 1, checkpointHash: head.checkpointHash }, history: [head],
    }));
    expect(result.errors).toContain('generation_not_next');
    const fork = checkpoint(2, 'f'.repeat(64), '55555555-5555-4555-8555-555555555555');
    expect(evaluateRecoveryHighWaterAdvance(input(fork, {
      currentHead: head, expectedHead: { generation: 1, checkpointHash: head.checkpointHash }, history: [head],
    })).errors).toContain('parent_hash_not_current_head');
  });

  it('rejects stale compare-and-swap expectations', () => {
    const proposed = checkpoint();
    expect(evaluateRecoveryHighWaterAdvance(input(proposed, {
      expectedHead: { generation: 4, checkpointHash: 'f'.repeat(64) },
    })).errors).toContain('compare_and_swap_conflict');
  });

  it('allows exact idempotent replay of the current head only', () => {
    const proposed = checkpoint();
    const hash = hashRecoveryCheckpoint(proposed);
    const head = { authorityId: 'authority-a', generation: 1, checkpointId: proposed.checkpointId, checkpointHash: hash };
    const result = evaluateRecoveryHighWaterAdvance(input(proposed, {
      currentHead: head, expectedHead: { generation: 0, checkpointHash: '0'.repeat(64) }, history: [head],
    }));
    expect(result).toMatchObject({ status: 'IDEMPOTENT_REPLAY', nextHead: head, errors: [] });
    const changed = checkpoint(1, genesis, '66666666-6666-4666-8666-666666666666');
    expect(evaluateRecoveryHighWaterAdvance(input(changed, {
      currentHead: head, expectedHead: { generation: 0, checkpointHash: genesis }, history: [head],
    })).status).toBe('REJECTED');
  });

  it('rejects checkpoint ID reuse, duplicate generations and duplicate hashes', () => {
    const proposed = checkpoint();
    const collision: RecoveryHighWaterHistoryEntry = {
      authorityId: 'authority-a', generation: 1, checkpointId: proposed.checkpointId,
      checkpointHash: 'b'.repeat(64),
    };
    expect(evaluateRecoveryHighWaterAdvance(input(proposed, { history: [collision, { ...collision, checkpointId: '88888888-8888-4888-8888-888888888888' }] })).errors)
      .toContain('history_duplicate_generation');
    const sameHash = { ...collision, generation: 9, checkpointId: '77777777-7777-4777-8777-777777777777', checkpointHash: hashRecoveryCheckpoint(proposed) };
    expect(evaluateRecoveryHighWaterAdvance(input(proposed, { history: [sameHash] })).errors)
      .toContain('checkpoint_hash_reuse');
  });

  it('rejects invalid signature and independent observation before advancing', () => {
    const proposed = { ...checkpoint(), signatureBase64: Buffer.alloc(64, 0).toString('base64') };
    expect(evaluateRecoveryHighWaterAdvance(input(proposed)).errors.some((error) => error.startsWith('checkpoint_'))).toBe(true);
    const good = checkpoint();
    expect(evaluateRecoveryHighWaterAdvance(input(good, { observation: null })).errors)
      .toContain('checkpoint_independent_observation_missing');
  });

  it('rejects malformed or cross-authority head/history data', () => {
    const proposed = checkpoint();
    expect(evaluateRecoveryHighWaterAdvance(input(proposed, {
      currentHead: { authorityId: 'authority-b', generation: 1, checkpointId: 'x', checkpointHash: 'a'.repeat(64) },
    })).errors).toContain('current_head_invalid');
    expect(evaluateRecoveryHighWaterAdvance(input(proposed, {
      history: [{ authorityId: 'authority-b', generation: 1, checkpointId: 'x', checkpointHash: 'a'.repeat(64) }],
    })).errors).toContain('history_entry_invalid');
  });

  it('keeps the authority append-only and all destructive capabilities disabled', () => {
    expect(evaluateRecoveryHighWaterAdvance(input(checkpoint()))).toMatchObject({
      appendOnly: true, automaticMutationAllowed: false, replayAllowed: false,
      deletionAllowed: false, releaseAllowed: false,
    });
  });
});