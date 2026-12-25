import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  hashRecoveryCheckpoint,
  verifyRecoveryCheckpoint,
  type IndependentRecoveryObservation,
  type RecoveryCheckpoint,
} from './deletion-governance-recovery-checkpoint-verifier.js';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
const signerMap = {
  'recovery-key-1': {
    authorityId: 'recovery-authority-a',
    publicKeyPem: pem,
    active: true,
  },
};

function fixture(): {
  checkpoint: RecoveryCheckpoint;
  observation: IndependentRecoveryObservation;
} {
  const checkpoint: RecoveryCheckpoint = {
    checkpointId: 'bdbacb9b-37b1-4c2d-a71c-00a60ccf8d21',
    authorityId: 'recovery-authority-a',
    generation: 42,
    parentHash: 'a'.repeat(64),
    ledgerHash: 'b'.repeat(64),
    createdAt: '2026-12-26T00:00:00.000Z',
    keyId: 'recovery-key-1',
    signatureBase64: '',
  };
  const canonical = JSON.stringify({
    authorityId: checkpoint.authorityId,
    checkpointId: checkpoint.checkpointId,
    createdAt: new Date(checkpoint.createdAt).toISOString(),
    generation: checkpoint.generation,
    keyId: checkpoint.keyId,
    ledgerHash: checkpoint.ledgerHash,
    parentHash: checkpoint.parentHash,
    version: 1,
  });
  checkpoint.signatureBase64 = sign(
    null,
    Buffer.from('KARBANCO:RECOVERY-CHECKPOINT:V1\n' + canonical),
    privateKey,
  ).toString('base64');
  const observation: IndependentRecoveryObservation = {
    observationId: 'a6b7bca0-451b-4d2e-b9f9-b90c7c7c87a3',
    sourceId: 'external-witness-a',
    authorityId: checkpoint.authorityId,
    generation: checkpoint.generation,
    checkpointHash: hashRecoveryCheckpoint(checkpoint),
    observedAt: '2026-12-26T00:01:00.000Z',
  };
  return { checkpoint, observation };
}

describe('recovery checkpoint verifier — Stage 207', () => {
  it('verifies Ed25519 signature and matching independent observation', () => {
    const { checkpoint, observation } = fixture();
    expect(
      verifyRecoveryCheckpoint(checkpoint, signerMap, observation),
    ).toMatchObject({
      status: 'VERIFIED',
      checkpointHash: observation.checkpointHash,
    });
  });
  it('rejects a modified ledger hash', () => {
    const { checkpoint, observation } = fixture();
    checkpoint.ledgerHash = 'c'.repeat(64);
    expect(
      verifyRecoveryCheckpoint(checkpoint, signerMap, observation).errors,
    ).toContain('signature_invalid');
  });
  it('rejects missing independent observations', () => {
    const { checkpoint } = fixture();
    expect(
      verifyRecoveryCheckpoint(checkpoint, signerMap, null).errors,
    ).toContain('independent_observation_missing');
  });
  it('rejects observation from a different generation or authority', () => {
    const { checkpoint, observation } = fixture();
    expect(
      verifyRecoveryCheckpoint(checkpoint, signerMap, {
        ...observation,
        generation: 41,
      }).errors,
    ).toContain('observation_generation_mismatch');
    expect(
      verifyRecoveryCheckpoint(checkpoint, signerMap, {
        ...observation,
        authorityId: 'other',
      }).errors,
    ).toContain('observation_authority_mismatch');
  });
  it('rejects an inactive or unknown signer', () => {
    const { checkpoint, observation } = fixture();
    expect(
      verifyRecoveryCheckpoint(
        checkpoint,
        { 'recovery-key-1': { ...signerMap['recovery-key-1'], active: false } },
        observation,
      ).errors,
    ).toContain('signer_untrusted_or_inactive');
  });
  it('rejects a forged observation hash', () => {
    const { checkpoint, observation } = fixture();
    expect(
      verifyRecoveryCheckpoint(checkpoint, signerMap, {
        ...observation,
        checkpointHash: 'f'.repeat(64),
      }).errors,
    ).toContain('observation_checkpoint_hash_mismatch');
  });
  it('never authorizes mutation, replay, deletion or release', () => {
    const { checkpoint, observation } = fixture();
    expect(
      verifyRecoveryCheckpoint(checkpoint, signerMap, observation),
    ).toMatchObject({
      automaticMutationAllowed: false,
      replayAllowed: false,
      deletionAllowed: false,
      releaseAllowed: false,
    });
  });
});