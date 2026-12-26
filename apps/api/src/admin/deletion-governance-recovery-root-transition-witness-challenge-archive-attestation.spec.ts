import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  hashRecoveryRootTransitionWitnessChallengeArchiveAttestation,
  signRecoveryRootTransitionWitnessChallengeArchiveAttestation,
  verifyRecoveryRootTransitionWitnessChallengeArchiveAttestation,
  type RecoveryRootTransitionWitnessChallengeArchiveAttestationStatement,
  type SignedRecoveryRootTransitionWitnessChallengeArchiveAttestation,
  type TrustedRecoveryRootTransitionWitnessArchiveAttestor,
} from './deletion-governance-recovery-root-transition-witness-challenge-archive-attestation.js';

const ZERO = '0'.repeat(64);

function fixture() {
  const witnesses = Array.from({ length: 3 }, (_, index) => {
    const pair = generateKeyPairSync('ed25519');
    const witnessId = `archive-witness-${index + 1}`;
    const keyId = `archive-witness-key-${index + 1}`;
    return {
      trusted: {
        witnessId,
        authorityId: 'karban-recovery',
        keyId,
        publicKeyPem: pair.publicKey
          .export({ type: 'spki', format: 'pem' })
          .toString(),
        active: true,
        validFrom: '2026-01-01T00:00:00.000Z',
        validUntil: null,
      } satisfies TrustedRecoveryRootTransitionWitnessArchiveAttestor,
      privateKeyPem: pair.privateKey
        .export({ type: 'pkcs8', format: 'pem' })
        .toString(),
    };
  });
  const statement: RecoveryRootTransitionWitnessChallengeArchiveAttestationStatement =
    {
      version: 1,
      authorityId: 'karban-recovery',
      archiveGeneration: 8,
      previousArchiveHash: 'a'.repeat(64),
      archiveHash: 'b'.repeat(64),
      witnessGeneration: 12,
      witnessHash: 'c'.repeat(64),
      rootTransitionGeneration: 4,
      rootTransitionHash: 'd'.repeat(64),
      challengeNonce: 'e'.repeat(64),
      issuedAt: '2026-12-26T12:00:00.000Z',
      expiresAt: '2026-12-26T12:04:00.000Z',
    };
  function attestation(
    overrides: Partial<RecoveryRootTransitionWitnessChallengeArchiveAttestationStatement> = {},
    count = 3,
  ): SignedRecoveryRootTransitionWitnessChallengeArchiveAttestation {
    const body = { ...statement, ...overrides };
    const attestations = witnesses.slice(0, count).map((witness) =>
      signRecoveryRootTransitionWitnessChallengeArchiveAttestation({
        statement: body,
        witnessId: witness.trusted.witnessId,
        keyId: witness.trusted.keyId,
        privateKeyPem: witness.privateKeyPem,
      }),
    );
    const result = { ...body, attestations, attestationHash: '' };
    result.attestationHash =
      hashRecoveryRootTransitionWitnessChallengeArchiveAttestation(result);
    return result;
  }
  function verifyInput(value = attestation()) {
    return {
      attestation: value,
      authorityId: 'karban-recovery',
      trustedWitnesses: witnesses.map((witness) => ({ ...witness.trusted })),
      minimumApprovals: 2,
      expectedArchiveGeneration: 7,
      expectedPreviousArchiveHash: 'a'.repeat(64),
      expectedArchiveHash: 'b'.repeat(64),
      expectedWitnessGeneration: 12,
      expectedWitnessHash: 'c'.repeat(64),
      expectedRootTransitionGeneration: 4,
      expectedRootTransitionHash: 'd'.repeat(64),
      expectedChallengeNonce: 'e'.repeat(64),
      now: '2026-12-26T12:02:00.000Z',
    };
  }
  return { witnesses, attestation, verifyInput };
}

describe('recovery witness challenge archive quorum attestation — Stage 244', () => {
  it('verifies a fresh archive attestation bound to archive, witness and root high-water pins', () => {
    const { verifyInput } = fixture();
    expect(
      verifyRecoveryRootTransitionWitnessChallengeArchiveAttestation(
        verifyInput(),
      ),
    ).toMatchObject({
      status: 'VERIFIED',
      archiveGeneration: 8,
      archiveHash: 'b'.repeat(64),
      verifiedWitnessIds: [
        'archive-witness-1',
        'archive-witness-2',
        'archive-witness-3',
      ],
      automaticMutationAllowed: false,
      sourceDeletionAllowed: false,
      sourceCompactionAllowed: false,
    });
  });

  it('hashes signatures independently of object property order', () => {
    const { attestation } = fixture();
    const original = attestation();
    const reordered = {
      ...original,
      attestations: original.attestations.map((item) => ({
        signatureBase64: item.signatureBase64,
        keyId: item.keyId,
        witnessId: item.witnessId,
      })),
    };
    expect(
      hashRecoveryRootTransitionWitnessChallengeArchiveAttestation(reordered),
    ).toBe(original.attestationHash);
  });

  it('rejects archive generation, parent and terminal hash substitution', () => {
    const { attestation, verifyInput } = fixture();
    expect(
      verifyRecoveryRootTransitionWitnessChallengeArchiveAttestation(
        verifyInput(attestation({ archiveGeneration: 9 })),
      ).errors,
    ).toContain('archive_attestation_archive_pin_mismatch');
    expect(
      verifyRecoveryRootTransitionWitnessChallengeArchiveAttestation(
        verifyInput(attestation({ previousArchiveHash: 'f'.repeat(64) })),
      ).errors,
    ).toContain('archive_attestation_archive_pin_mismatch');
    expect(
      verifyRecoveryRootTransitionWitnessChallengeArchiveAttestation({
        ...verifyInput(),
        expectedArchiveHash: 'f'.repeat(64),
      }).errors,
    ).toContain('archive_attestation_archive_pin_mismatch');
  });

  it('rejects mismatched witness or root-transition high-water pins', () => {
    const { verifyInput } = fixture();
    expect(
      verifyRecoveryRootTransitionWitnessChallengeArchiveAttestation({
        ...verifyInput(),
        expectedWitnessHash: 'f'.repeat(64),
      }).errors,
    ).toContain('archive_attestation_witness_pin_mismatch');
    expect(
      verifyRecoveryRootTransitionWitnessChallengeArchiveAttestation({
        ...verifyInput(),
        expectedRootTransitionGeneration: 5,
      }).errors,
    ).toContain('archive_attestation_root_transition_pin_mismatch');
  });

  it('rejects substituted challenge nonces and authority identifiers', () => {
    const { attestation, verifyInput } = fixture();
    expect(
      verifyRecoveryRootTransitionWitnessChallengeArchiveAttestation(
        verifyInput(attestation({ challengeNonce: 'f'.repeat(64) })),
      ).errors,
    ).toContain('archive_attestation_challenge_mismatch');
    expect(
      verifyRecoveryRootTransitionWitnessChallengeArchiveAttestation({
        ...verifyInput(),
        authorityId: 'different-authority',
      }).errors,
    ).toContain('archive_attestation_authority_or_version_invalid');
  });

  it('rejects stale, future and overlong attestation windows', () => {
    const { attestation, verifyInput } = fixture();
    expect(
      verifyRecoveryRootTransitionWitnessChallengeArchiveAttestation(
        verifyInput(attestation({ expiresAt: '2026-12-26T12:01:00.000Z' })),
      ).errors,
    ).toContain('archive_attestation_time_window_invalid');
    expect(
      verifyRecoveryRootTransitionWitnessChallengeArchiveAttestation(
        verifyInput(attestation({ issuedAt: '2026-12-26T12:03:00.000Z' })),
      ).errors,
    ).toContain('archive_attestation_time_window_invalid');
    expect(
      verifyRecoveryRootTransitionWitnessChallengeArchiveAttestation(
        verifyInput(attestation({ expiresAt: '2026-12-26T12:10:00.000Z' })),
      ).errors,
    ).toContain('archive_attestation_time_window_invalid');
  });

  it('rejects insufficient quorum and duplicate witness identities', () => {
    const { attestation, verifyInput } = fixture();
    expect(
      verifyRecoveryRootTransitionWitnessChallengeArchiveAttestation(
        verifyInput(attestation({}, 1)),
      ).errors,
    ).toContain('archive_attestation_quorum_not_met');
    const duplicate = attestation();
    duplicate.attestations[1] = { ...duplicate.attestations[0] };
    duplicate.attestationHash =
      hashRecoveryRootTransitionWitnessChallengeArchiveAttestation(duplicate);
    expect(
      verifyRecoveryRootTransitionWitnessChallengeArchiveAttestation(
        verifyInput(duplicate),
      ).errors,
    ).toContain('archive_attestation_signature_identity_invalid');
  });

  it('rejects untrusted keys, altered signatures and malformed base64', () => {
    const { attestation, verifyInput } = fixture();
    const wrongKey = attestation();
    wrongKey.attestations[0].keyId = 'substituted-key';
    wrongKey.attestationHash =
      hashRecoveryRootTransitionWitnessChallengeArchiveAttestation(wrongKey);
    expect(
      verifyRecoveryRootTransitionWitnessChallengeArchiveAttestation(
        verifyInput(wrongKey),
      ).errors,
    ).toContain('archive_attestation_untrusted_witness:archive-witness-1');
    const badSignature = attestation();
    badSignature.attestations[0].signatureBase64 =
      Buffer.alloc(64).toString('base64');
    badSignature.attestationHash =
      hashRecoveryRootTransitionWitnessChallengeArchiveAttestation(
        badSignature,
      );
    expect(
      verifyRecoveryRootTransitionWitnessChallengeArchiveAttestation(
        verifyInput(badSignature),
      ).errors,
    ).toContain('archive_attestation_signature_invalid:archive-witness-1');
    const malformed = attestation();
    malformed.attestations[0].signatureBase64 += '!';
    malformed.attestationHash =
      hashRecoveryRootTransitionWitnessChallengeArchiveAttestation(malformed);
    expect(
      verifyRecoveryRootTransitionWitnessChallengeArchiveAttestation(
        verifyInput(malformed),
      ).errors,
    ).toContain('archive_attestation_signature_invalid:archive-witness-1');
  });

  it('rejects inactive or out-of-validity witness keys', () => {
    const { verifyInput } = fixture();
    const inactive = verifyInput();
    inactive.trustedWitnesses[0].active = false;
    expect(
      verifyRecoveryRootTransitionWitnessChallengeArchiveAttestation(inactive)
        .errors,
    ).toContain('archive_attestation_untrusted_witness:archive-witness-1');
    const expired = verifyInput();
    expired.trustedWitnesses[0].validUntil = '2026-12-25T00:00:00.000Z';
    expect(
      verifyRecoveryRootTransitionWitnessChallengeArchiveAttestation(expired)
        .errors,
    ).toContain(
      'archive_attestation_witness_outside_validity:archive-witness-1',
    );
  });

  it('rejects duplicate trusted key IDs and duplicate public keys across witness identities', () => {
    const { verifyInput } = fixture();
    const duplicateKeyId = verifyInput();
    duplicateKeyId.trustedWitnesses[1].keyId =
      duplicateKeyId.trustedWitnesses[0].keyId;
    expect(
      verifyRecoveryRootTransitionWitnessChallengeArchiveAttestation(
        duplicateKeyId,
      ).errors,
    ).toContain('archive_attestation_trust_roster_invalid');

    const duplicatePublicKey = verifyInput();
    duplicatePublicKey.trustedWitnesses[1].publicKeyPem =
      duplicatePublicKey.trustedWitnesses[0].publicKeyPem;
    expect(
      verifyRecoveryRootTransitionWitnessChallengeArchiveAttestation(
        duplicatePublicKey,
      ).errors,
    ).toContain('archive_attestation_trust_roster_invalid');
  });

  it('rejects malformed quorum policies and oversized rosters', () => {
    const { verifyInput } = fixture();
    expect(
      verifyRecoveryRootTransitionWitnessChallengeArchiveAttestation({
        ...verifyInput(),
        minimumApprovals: 4,
      }).errors,
    ).toContain('archive_attestation_quorum_policy_invalid');
    const oversized = verifyInput();
    oversized.trustedWitnesses = Array.from({ length: 33 }, (_, index) => ({
      ...oversized.trustedWitnesses[0],
      witnessId: `oversized-${index}`,
    }));
    expect(
      verifyRecoveryRootTransitionWitnessChallengeArchiveAttestation(oversized)
        .errors,
    ).toContain('archive_attestation_trusted_roster_size_invalid');
  });

  it('rejects altered attestation hashes and never authorizes mutation or source deletion', () => {
    const { attestation, verifyInput } = fixture();
    const altered = attestation();
    altered.attestationHash = 'f'.repeat(64);
    expect(
      verifyRecoveryRootTransitionWitnessChallengeArchiveAttestation(
        verifyInput(altered),
      ).errors,
    ).toContain('archive_attestation_hash_mismatch');
    expect(
      verifyRecoveryRootTransitionWitnessChallengeArchiveAttestation(
        verifyInput(),
      ),
    ).toMatchObject({
      automaticMutationAllowed: false,
      replayAllowed: false,
      sourceDeletionAllowed: false,
      sourceCompactionAllowed: false,
    });
  });

  it('rejects a non-genesis zero-generation archive parent mismatch', () => {
    const { attestation, verifyInput } = fixture();
    const value = attestation({
      archiveGeneration: 1,
      previousArchiveHash: ZERO,
    });
    expect(
      verifyRecoveryRootTransitionWitnessChallengeArchiveAttestation({
        ...verifyInput(value),
        expectedArchiveGeneration: 0,
        expectedPreviousArchiveHash: 'a'.repeat(64),
      }).errors,
    ).toContain('archive_attestation_archive_pin_mismatch');
  });
});
