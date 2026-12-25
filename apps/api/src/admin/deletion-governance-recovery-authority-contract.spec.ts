import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { hashRecoveryCheckpoint } from './deletion-governance-recovery-checkpoint-verifier.js';
import {
  hashRecoveryAuthorityContract,
  signableRecoveryWitnessObservation,
  verifyRecoveryAuthorityWitnessQuorum,
  type RecoveryAuthorityContract,
  type RecoveryWitnessContract,
  type SignedRecoveryWitnessObservation,
} from './deletion-governance-recovery-authority-contract.js';

const checkpoint = {
  checkpointId: 'bdbacb9b-37b1-4c2d-a71c-00a60ccf8d21',
  authorityId: 'authority-a',
  generation: 8,
  parentHash: 'a'.repeat(64),
  ledgerHash: 'b'.repeat(64),
  createdAt: '2026-12-26T00:00:00.123Z',
  keyId: 'checkpoint-key-a',
  signatureBase64: 'AA==',
};
const authority: RecoveryAuthorityContract = {
  authorityId: 'authority-a',
  contractVersion: 1,
  active: true,
  minimumWitnesses: 2,
  allowedWitnessIds: ['witness-a', 'witness-b'],
  allowedSignerKeyIds: ['checkpoint-key-a'],
  createdAt: '2026-12-25T00:00:00.000Z',
};
const keys = [generateKeyPairSync('ed25519'), generateKeyPairSync('ed25519')];
const witnesses: Record<string, RecoveryWitnessContract> = Object.fromEntries(
  keys.map((pair, index) => {
    const id = index === 0 ? 'witness-a' : 'witness-b';
    return [id, {
      witnessId: id,
      authorityId: 'authority-a',
      keyId: `witness-key-${index}`,
      publicKeyPem: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
      active: true,
    }];
  }),
);

function observations(): SignedRecoveryWitnessObservation[] {
  const checkpointHash = hashRecoveryCheckpoint(checkpoint);
  return keys.map((pair, index) => {
    const unsigned = {
      observationId: index === 0 ? 'a6b7bca0-451b-4d2e-b9f9-b90c7c7c87a3' : 'b6b7bca0-451b-4d2e-b9f9-b90c7c7c87a4',
      witnessId: index === 0 ? 'witness-a' : 'witness-b',
      authorityId: 'authority-a',
      generation: 8,
      checkpointHash,
      observedAt: '2026-12-26T00:01:00.000Z',
    };
    return {
      ...unsigned,
      signatureBase64: sign(null, Buffer.from(signableRecoveryWitnessObservation(unsigned)), pair.privateKey).toString('base64'),
    };
  });
}

describe('independent recovery authority and witness contract — Stage 210', () => {
  it('accepts a valid quorum of two distinct, authorized witness signatures', () => {
    const decision = verifyRecoveryAuthorityWitnessQuorum(checkpoint, authority, witnesses, observations());
    expect(decision.status).toBe('ACCEPTED');
    expect(decision.acceptedWitnessIds).toEqual(['witness-a', 'witness-b']);
    expect(decision.checkpointHash).toBe(hashRecoveryCheckpoint(checkpoint));
  });

  it('rejects a quorum below the authority threshold', () => {
    const decision = verifyRecoveryAuthorityWitnessQuorum(checkpoint, authority, witnesses, observations().slice(0, 1));
    expect(decision.errors).toContain('independent_witness_quorum_not_met');
  });

  it('rejects duplicate witness identities even when observations are signed', () => {
    const [first] = observations();
    const duplicate = { ...first, observationId: 'c6b7bca0-451b-4d2e-b9f9-b90c7c7c87a5' };
    const decision = verifyRecoveryAuthorityWitnessQuorum(checkpoint, authority, witnesses, [first, duplicate]);
    expect(decision.errors).toContain('duplicate_witness_observation');
    expect(decision.status).toBe('REJECTED');
  });

  it('rejects unauthorized witnesses and inactive authorities', () => {
    const unauthorized = { ...observations()[0], witnessId: 'witness-x' };
    const decision = verifyRecoveryAuthorityWitnessQuorum(checkpoint, authority, witnesses, [unauthorized]);
    expect(decision.errors).toContain('witness_untrusted_or_inactive');
    expect(verifyRecoveryAuthorityWitnessQuorum(checkpoint, { ...authority, active: false }, witnesses, observations()).errors)
      .toContain('authority_inactive_or_contract_invalid');
  });

  it('rejects mismatched authority, generation and checkpoint hash', () => {
    const changed = { ...observations()[0], generation: 9 };
    expect(verifyRecoveryAuthorityWitnessQuorum(checkpoint, authority, witnesses, [changed]).errors)
      .toContain('witness_checkpoint_mismatch');
    const changedAuthority = { ...observations()[0], authorityId: 'authority-b' };
    expect(verifyRecoveryAuthorityWitnessQuorum(checkpoint, authority, witnesses, [changedAuthority]).errors)
      .toContain('witness_authority_mismatch');
  });

  it('rejects altered signatures', () => {
    const changed = { ...observations()[0], signatureBase64: Buffer.alloc(64, 1).toString('base64') };
    expect(verifyRecoveryAuthorityWitnessQuorum(checkpoint, authority, witnesses, [changed]).errors)
      .toContain('witness_signature_invalid');
  });

  it('hashes authority contracts deterministically regardless of allowlist order', () => {
    expect(hashRecoveryAuthorityContract(authority)).toBe(hashRecoveryAuthorityContract({
      ...authority,
      allowedWitnessIds: [...authority.allowedWitnessIds].reverse(),
      allowedSignerKeyIds: [...authority.allowedSignerKeyIds].reverse(),
    }));
  });

  it('never enables mutation, replay, deletion or release', () => {
    expect(verifyRecoveryAuthorityWitnessQuorum(checkpoint, authority, witnesses, observations())).toMatchObject({
      automaticMutationAllowed: false,
      replayAllowed: false,
      deletionAllowed: false,
      releaseAllowed: false,
    });
  });
});