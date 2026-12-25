import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  hashRecoveryCheckpoint,
  type IndependentRecoveryObservation,
  type RecoveryCheckpoint,
  type TrustedRecoverySigner,
} from './deletion-governance-recovery-checkpoint-verifier.js';
import {
  MAX_RECOVERY_CHECKPOINT_CHAIN_LENGTH,
  verifyRecoveryCheckpointChain,
  type RecoveryVerifiedCheckpointChainInput,
} from './deletion-governance-recovery-verified-checkpoint-chain.js';

const pair = generateKeyPairSync('ed25519');
const publicKeyPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const signers: Readonly<Record<string, TrustedRecoverySigner>> = {
  'recovery-key-a': { authorityId: 'authority-a', publicKeyPem, active: true },
};
const genesis = '0'.repeat(64);
const ids = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333'];
function makeCheckpoint(generation: number, parentHash: string, checkpointId = ids[generation - 1], overrides: Partial<RecoveryCheckpoint> = {}): RecoveryCheckpoint {
  const value: RecoveryCheckpoint = {
    checkpointId, authorityId: 'authority-a', generation, parentHash,
    ledgerHash: `${generation}`.repeat(64), createdAt: `2026-12-26T00:0${generation}:00.000Z`,
    keyId: 'recovery-key-a', signatureBase64: '', ...overrides,
  };
  const canonical = JSON.stringify({ authorityId: value.authorityId, checkpointId: value.checkpointId,
    createdAt: new Date(value.createdAt).toISOString(), generation: value.generation,
    keyId: value.keyId, ledgerHash: value.ledgerHash.toLowerCase(), parentHash: value.parentHash.toLowerCase(), version: 1 });
  value.signatureBase64 = sign(null, Buffer.from(`KARBANCO:RECOVERY-CHECKPOINT:V1\n${canonical}`), pair.privateKey).toString('base64');
  return value;
}
function buildChain(count = 2): RecoveryCheckpoint[] {
  const chain: RecoveryCheckpoint[] = [];
  let parent = genesis;
  for (let generation = 1; generation <= count; generation += 1) {
    const item = makeCheckpoint(generation, parent);
    chain.push(item);
    parent = hashRecoveryCheckpoint(item);
  }
  return chain;
}
function observations(chain: readonly RecoveryCheckpoint[]): Record<string, IndependentRecoveryObservation> {
  return Object.fromEntries(chain.map((item) => [item.checkpointId, {
    observationId: `aaaaaaaa-aaaa-4aaa-8aaa-${String(item.generation).padStart(12, '0')}`,
    sourceId: `independent-witness-${item.generation}`, authorityId: item.authorityId,
    generation: item.generation, checkpointHash: hashRecoveryCheckpoint(item), observedAt: '2026-12-26T00:10:00.000Z',
  }]));
}
function input(chain = buildChain()): RecoveryVerifiedCheckpointChainInput {
  const tail = chain[chain.length - 1];
  return { authorityId: 'authority-a', chain,
    anchor: tail ? { authorityId: 'authority-a', generation: tail.generation, checkpointId: tail.checkpointId, checkpointHash: hashRecoveryCheckpoint(tail) } : null,
    trustedSigners: signers, observations: observations(chain) };
}

describe('verified recovery checkpoint chain — Stage 216', () => {
  it('verifies a signed contiguous genesis-to-anchor chain', () => {
    const result = verifyRecoveryCheckpointChain(input());
    expect(result).toMatchObject({ status: 'VERIFIED', verifiedCheckpointCount: 2, firstGeneration: 1, lastGeneration: 2,
      automaticMutationAllowed: false, replayAllowed: false, deletionAllowed: false, releaseAllowed: false });
  });
  it('rejects a missing anchor and an empty chain', () => {
    expect(verifyRecoveryCheckpointChain({ ...input(), anchor: null }).status).toBe('ANCHOR_MISSING');
    expect(verifyRecoveryCheckpointChain({ ...input(), chain: [] }).status).toBe('CHAIN_EMPTY');
  });
  it('enforces the maximum chain length', () => {
    const base = input();
    expect(verifyRecoveryCheckpointChain({ ...base, chain: Array.from({ length: MAX_RECOVERY_CHECKPOINT_CHAIN_LENGTH + 1 }, () => base.chain[0]) }).status).toBe('CHAIN_TOO_LARGE');
  });
  it('rejects cross-authority anchors and checkpoints', () => {
    const base = input();
    expect(verifyRecoveryCheckpointChain({ ...base, anchor: { ...base.anchor!, authorityId: 'authority-b' } }).status).toBe('AUTHORITY_MISMATCH');
    const chain = buildChain(); chain[1] = makeCheckpoint(2, hashRecoveryCheckpoint(chain[0]), ids[1], { authorityId: 'authority-b' });
    expect(verifyRecoveryCheckpointChain({ ...input(chain), observations: observations(chain) }).status).toBe('AUTHORITY_MISMATCH');
  });
  it('rejects a generation gap', () => {
    const first = buildChain(1)[0];
    const second = makeCheckpoint(3, hashRecoveryCheckpoint(first));
    expect(verifyRecoveryCheckpointChain(input([first, second])).status).toBe('GENERATION_GAP');
  });
  it('rejects a parent hash fork', () => {
    const chain = buildChain();
    chain[1] = makeCheckpoint(2, 'f'.repeat(64));
    expect(verifyRecoveryCheckpointChain(input(chain)).status).toBe('PARENT_HASH_MISMATCH');
  });
  it('rejects duplicate checkpoint IDs and duplicate content hashes', () => {
    const chain = buildChain(); chain[1] = makeCheckpoint(2, hashRecoveryCheckpoint(chain[0]), ids[0]);
    expect(verifyRecoveryCheckpointChain(input(chain)).status).toBe('DUPLICATE_CHECKPOINT');
    const duplicate = buildChain(); duplicate[1] = { ...duplicate[0] };
    expect(verifyRecoveryCheckpointChain(input(duplicate)).status).toBe('DUPLICATE_CHECKPOINT');
  });
  it('rejects invalid signatures and missing independent observations', () => {
    const chain = buildChain(); chain[0] = { ...chain[0], signatureBase64: Buffer.alloc(64).toString('base64') };
    expect(verifyRecoveryCheckpointChain(input(chain)).status).toBe('SIGNATURE_INVALID');
    const base = input();
    expect(verifyRecoveryCheckpointChain({ ...base, observations: {} }).status).toBe('CHECKPOINT_INVALID');
  });
  it('rejects malformed checkpoints and regressing timestamps', () => {
    const chain = buildChain(); chain[0] = { ...chain[0], ledgerHash: 'bad' };
    expect(verifyRecoveryCheckpointChain(input(chain)).status).toBe('CHECKPOINT_INVALID');
    const regressed = buildChain(); regressed[1] = makeCheckpoint(2, hashRecoveryCheckpoint(regressed[0]), ids[1], { createdAt: '2026-12-25T00:00:00.000Z' });
    expect(verifyRecoveryCheckpointChain(input(regressed)).status).toBe('CHECKPOINT_INVALID');
  });
  it('distinguishes chains behind and ahead of the high-water anchor', () => {
    const chain = buildChain(2); const short = [chain[0]];
    const shortInput = input(short);
    expect(verifyRecoveryCheckpointChain({ ...shortInput, anchor: { ...shortInput.anchor!, generation: 2, checkpointId: chain[1].checkpointId, checkpointHash: hashRecoveryCheckpoint(chain[1]) } }).status).toBe('CHAIN_BEHIND_ANCHOR');
    const one = buildChain(1); const ahead = buildChain(2);
    expect(verifyRecoveryCheckpointChain({ ...input(ahead), anchor: { authorityId: 'authority-a', generation: 1, checkpointId: one[0].checkpointId, checkpointHash: hashRecoveryCheckpoint(one[0]) } }).status).toBe('CHAIN_AHEAD_OF_ANCHOR');
  });
  it('requires the final checkpoint ID and hash to equal the anchor', () => {
    const base = input();
    expect(verifyRecoveryCheckpointChain({ ...base, anchor: { ...base.anchor!, checkpointHash: 'f'.repeat(64) } }).status).toBe('ANCHOR_HASH_MISMATCH');
    expect(verifyRecoveryCheckpointChain({ ...base, anchor: { ...base.anchor!, checkpointId: ids[2] } }).status).toBe('ANCHOR_HASH_MISMATCH');
  });
});