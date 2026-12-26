import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  RECOVERY_ROOT_TRANSITION_WITNESS_GENESIS_HASH,
  hashRecoveryRootTransitionWitnessCheckpoint,
  signRecoveryRootTransitionWitnessAttestation,
  verifyRecoveryRootTransitionWitnessCheckpoint,
  type RecoveryRootTransitionWitnessStatement,
  type SignedRecoveryRootTransitionWitnessCheckpoint,
  type TrustedRecoveryRootTransitionWitness,
} from './deletion-governance-recovery-root-transition-witness.js';

function fixture() {
  const witnesses = Array.from({ length: 3 }, (_, index) => {
    const pair = generateKeyPairSync('ed25519');
    const witnessId = `witness-${index + 1}`;
    const keyId = `witness-key-${index + 1}`;
    return {
      trusted: { witnessId, authorityId: 'karban-recovery', keyId,
        publicKeyPem: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
        active: true, validFrom: '2026-01-01T00:00:00.000Z', validUntil: null } satisfies TrustedRecoveryRootTransitionWitness,
      privateKeyPem: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    };
  });
  const statement: RecoveryRootTransitionWitnessStatement = {
    version: 1,
    authorityId: 'karban-recovery',
    witnessGeneration: 1,
    previousWitnessHash: RECOVERY_ROOT_TRANSITION_WITNESS_GENESIS_HASH,
    rootTransitionGeneration: 4,
    rootTransitionHash: 'a'.repeat(64),
    challengeNonce: 'b'.repeat(64),
    issuedAt: '2026-12-26T00:00:00.000Z',
    expiresAt: '2026-12-26T00:04:00.000Z',
  };
  function checkpoint(overrides: Partial<RecoveryRootTransitionWitnessStatement> = {}, count = 3): SignedRecoveryRootTransitionWitnessCheckpoint {
    const body = { ...statement, ...overrides };
    const attestations = witnesses.slice(0, count).map((witness) => signRecoveryRootTransitionWitnessAttestation({
      statement: body, witnessId: witness.trusted.witnessId, keyId: witness.trusted.keyId,
      privateKeyPem: witness.privateKeyPem,
    }));
    const result = { ...body, attestations, checkpointHash: '' };
    result.checkpointHash = hashRecoveryRootTransitionWitnessCheckpoint(result);
    return result;
  }
  function verifyInput(value = checkpoint()) {
    return {
      checkpoint: value,
      authorityId: 'karban-recovery',
      trustedWitnesses: witnesses.map((witness) => witness.trusted),
      minimumApprovals: 2,
      expectedWitnessGeneration: 0,
      expectedPreviousWitnessHash: RECOVERY_ROOT_TRANSITION_WITNESS_GENESIS_HASH,
      expectedRootTransitionGeneration: 4,
      expectedRootTransitionHash: 'a'.repeat(64),
      expectedChallengeNonce: 'b'.repeat(64),
      now: '2026-12-26T00:02:00.000Z',
    };
  }
  return { witnesses, checkpoint, verifyInput };
}

describe('recovery root-transition independent witness quorum', () => {
  it('hashes attestations independently of JSON object property order', () => {
    const { checkpoint: makeCheckpoint } = fixture();
    const checkpoint = makeCheckpoint();
    const reordered = {
      ...checkpoint,
      attestations: checkpoint.attestations.map((attestation) => ({
        signatureBase64: attestation.signatureBase64,
        witnessId: attestation.witnessId,
        keyId: attestation.keyId,
      })),
    };
    expect(hashRecoveryRootTransitionWitnessCheckpoint(reordered)).toBe(checkpoint.checkpointHash);
  });

  it('verifies a fresh checkpoint with a distinct Ed25519 witness quorum', () => {
    const { verifyInput } = fixture();
    const result = verifyRecoveryRootTransitionWitnessCheckpoint(verifyInput());
    expect(result.status).toBe('VERIFIED');
    expect(result.verifiedWitnessIds).toEqual(['witness-1', 'witness-2', 'witness-3']);
    expect(result.checkpointHash).toMatch(/^[a-f0-9]{64}$/);
    expect(result.automaticMutationAllowed).toBe(false);
  });

  it('rejects a checkpoint that does not advance the externally pinned witness head', () => {
    const { checkpoint, verifyInput } = fixture();
    const value = checkpoint({ witnessGeneration: 3 });
    expect(verifyRecoveryRootTransitionWitnessCheckpoint(verifyInput(value)).errors)
      .toContain('witness_checkpoint_generation_or_parent_invalid');
  });

  it('rejects a root transition head that differs from the independently expected root head', () => {
    const { checkpoint, verifyInput } = fixture();
    const value = checkpoint({ rootTransitionHash: 'c'.repeat(64) });
    expect(verifyRecoveryRootTransitionWitnessCheckpoint(verifyInput(value)).errors)
      .toContain('witness_checkpoint_root_transition_pin_mismatch');
  });

  it('rejects a replayed or substituted challenge nonce', () => {
    const { checkpoint, verifyInput } = fixture();
    const value = checkpoint({ challengeNonce: 'd'.repeat(64) });
    expect(verifyRecoveryRootTransitionWitnessCheckpoint(verifyInput(value)).errors)
      .toContain('witness_checkpoint_challenge_mismatch');
  });

  it('rejects expired and overlong witness checkpoints', () => {
    const { checkpoint, verifyInput } = fixture();
    const expired = checkpoint({ expiresAt: '2026-12-26T00:01:00.000Z' });
    expect(verifyRecoveryRootTransitionWitnessCheckpoint(verifyInput(expired)).errors)
      .toContain('witness_checkpoint_time_window_invalid');
    const overlong = checkpoint({ expiresAt: '2026-12-26T00:10:00.000Z' });
    expect(verifyRecoveryRootTransitionWitnessCheckpoint(verifyInput(overlong)).errors)
      .toContain('witness_checkpoint_time_window_invalid');
  });

  it('rejects insufficient quorum', () => {
    const { checkpoint, verifyInput } = fixture();
    const value = checkpoint({}, 1);
    expect(verifyRecoveryRootTransitionWitnessCheckpoint(verifyInput(value)).errors)
      .toContain('witness_checkpoint_quorum_not_met');
  });

  it('rejects duplicate witness identities even when signatures are valid', () => {
    const { checkpoint, verifyInput } = fixture();
    const value = checkpoint();
    value.attestations[1] = { ...value.attestations[0] };
    value.checkpointHash = hashRecoveryRootTransitionWitnessCheckpoint(value);
    expect(verifyRecoveryRootTransitionWitnessCheckpoint(verifyInput(value)).errors)
      .toContain('witness_checkpoint_attestation_identity_invalid');
  });

  it('rejects a valid signature from an untrusted witness key', () => {
    const { checkpoint, verifyInput } = fixture();
    const value = checkpoint();
    value.attestations[0].keyId = 'substituted-key';
    value.checkpointHash = hashRecoveryRootTransitionWitnessCheckpoint(value);
    expect(verifyRecoveryRootTransitionWitnessCheckpoint(verifyInput(value)).errors)
      .toContain('witness_checkpoint_untrusted_witness:witness-1');
  });

  it('rejects a signature altered after checkpoint signing', () => {
    const { checkpoint, verifyInput } = fixture();
    const value = checkpoint();
    value.attestations[0].signatureBase64 = Buffer.alloc(64).toString('base64');
    value.checkpointHash = hashRecoveryRootTransitionWitnessCheckpoint(value);
    expect(verifyRecoveryRootTransitionWitnessCheckpoint(verifyInput(value)).errors)
      .toContain('witness_checkpoint_signature_invalid:witness-1');
  });

  it('rejects malformed base64 signatures instead of permissively decoding them', () => {
    const { checkpoint, verifyInput } = fixture();
    const value = checkpoint();
    value.attestations[0].signatureBase64 = `${value.attestations[0].signatureBase64}!`;
    value.checkpointHash = hashRecoveryRootTransitionWitnessCheckpoint(value);
    expect(verifyRecoveryRootTransitionWitnessCheckpoint(verifyInput(value)).errors)
      .toContain('witness_checkpoint_signature_invalid:witness-1');
  });

  it('rejects a modified checkpoint hash', () => {
    const { checkpoint, verifyInput } = fixture();
    const value = checkpoint();
    value.checkpointHash = 'f'.repeat(64);
    expect(verifyRecoveryRootTransitionWitnessCheckpoint(verifyInput(value)).errors)
      .toContain('witness_checkpoint_hash_mismatch');
  });

  it('rejects a witness whose trusted key validity interval has ended', () => {
    const { checkpoint, verifyInput } = fixture();
    const input = verifyInput(checkpoint());
    input.trustedWitnesses[0].validUntil = '2026-12-25T00:00:00.000Z';
    expect(verifyRecoveryRootTransitionWitnessCheckpoint(input).errors)
      .toContain('witness_checkpoint_witness_outside_validity:witness-1');
  });

  it('rejects a trusted witness roster larger than the protocol bound', () => {
    const { verifyInput } = fixture();
    const input = verifyInput();
    input.trustedWitnesses = Array.from({ length: 33 }, (_, index) => ({
      ...input.trustedWitnesses[0], witnessId: `witness-extra-${index}`,
    }));
    expect(verifyRecoveryRootTransitionWitnessCheckpoint(input).errors)
      .toContain('witness_checkpoint_trusted_roster_size_invalid');
  });

  it('rejects a quorum policy larger than the trusted roster', () => {
    const { verifyInput } = fixture();
    const input = verifyInput();
    input.minimumApprovals = 4;
    expect(verifyRecoveryRootTransitionWitnessCheckpoint(input).errors)
      .toContain('witness_checkpoint_quorum_policy_invalid');
  });

  it('rejects witness attestations bound to a different authority', () => {
    const { checkpoint, verifyInput } = fixture();
    const value = checkpoint({ authorityId: 'other-authority' });
    expect(verifyRecoveryRootTransitionWitnessCheckpoint(verifyInput(value)).errors)
      .toContain('witness_checkpoint_authority_or_version_invalid');
  });
});