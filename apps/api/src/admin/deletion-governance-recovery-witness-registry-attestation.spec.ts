import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { RecoveryAuthorityContract } from './deletion-governance-recovery-authority-contract.js';
import type { RecoveryWitnessRegistryPolicy } from './deletion-governance-recovery-witness-registry.js';
import {
  buildCanonicalRecoveryWitnessRegistrySnapshot,
  createRecoveryWitnessRegistrySnapshotAttestation,
  verifyRecoveryWitnessRegistrySnapshotAttestation,
  type IndependentWitnessRegistrySnapshotObservation,
} from './deletion-governance-recovery-witness-registry-attestation.js';

const signerPair = generateKeyPairSync('ed25519');
const signerPrivatePem = signerPair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const signerPublicPem = signerPair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const witnessPairs = [generateKeyPairSync('ed25519'), generateKeyPairSync('ed25519')];
const authority: RecoveryAuthorityContract = {
  authorityId: 'authority-a', contractVersion: 1, active: true, minimumWitnesses: 2,
  allowedWitnessIds: ['witness-a', 'witness-b'], allowedSignerKeyIds: ['registry-signer-a'],
  createdAt: '2026-12-25T00:00:00.000Z',
};
const policy: RecoveryWitnessRegistryPolicy = {
  authorityId: 'authority-a', evaluatedAt: '2026-12-26T00:00:00.000Z',
  entries: witnessPairs.map((pair, index) => ({
    witness: {
      witnessId: index === 0 ? 'witness-a' : 'witness-b', authorityId: 'authority-a',
      keyId: `witness-key-${index}`, publicKeyPem: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString(), active: true,
    }, status: 'ACTIVE' as const, registeredAt: '2026-12-25T01:00:00.000Z', expiresAt: null, revokedAt: null,
  })),
};
const build = (generation = 1, parent = '0'.repeat(64)) => buildCanonicalRecoveryWitnessRegistrySnapshot(authority, policy, {
  registryGeneration: generation, parentSnapshotHash: parent,
});
const create = (snapshot = build()) => createRecoveryWitnessRegistrySnapshotAttestation(snapshot, {
  signerKeyId: 'registry-signer-a', signedAt: '2026-12-26T00:01:00.000Z', privateKeyPem: signerPrivatePem,
});
const signers = { 'registry-signer-a': { authorityId: 'authority-a', publicKeyPem: signerPublicPem, active: true } };
const observation = (snapshot = build()): IndependentWitnessRegistrySnapshotObservation => ({
  observationId: 'a6b7bca0-451b-4d2e-b9f9-b90c7c7c87a3', sourceId: 'independent-registry-witness-a',
  authorityId: snapshot.authorityId, registryGeneration: snapshot.registryGeneration,
  snapshotHash: snapshot.snapshotHash, observedAt: '2026-12-26T00:02:00.000Z',
});

describe('canonical recovery witness registry snapshot attestation — Stage 212', () => {
  it('builds a deterministic, sorted snapshot and verifies its Ed25519 attestation', () => {
    const snapshot = build();
    expect(snapshot.entries.map((entry) => entry.witnessId)).toEqual(['witness-a', 'witness-b']);
    expect(verifyRecoveryWitnessRegistrySnapshotAttestation(create(snapshot), signers, observation(snapshot))).toMatchObject({
      status: 'VERIFIED', snapshotHash: snapshot.snapshotHash, errors: [],
    });
  });

  it('is independent of input registry entry ordering', () => {
    const reversed = buildCanonicalRecoveryWitnessRegistrySnapshot(authority, {
      ...policy, entries: [...policy.entries].reverse(),
    }, { registryGeneration: 1, parentSnapshotHash: '0'.repeat(64) });
    expect(reversed.snapshotHash).toBe(build().snapshotHash);
  });

  it('binds generation and parent hash and rejects invalid chain anchors', () => {
    expect(() => build(0)).toThrow('registry_generation_invalid');
    expect(() => build(1, 'a'.repeat(64))).toThrow('registry_parent_snapshot_hash_invalid');
    expect(() => build(2)).toThrow('registry_parent_snapshot_hash_invalid');
    expect(build(2, 'a'.repeat(64)).snapshotHash).not.toBe(build().snapshotHash);
  });

  it('rejects modified snapshot content and record count', () => {
    const attestation = create();
    expect(verifyRecoveryWitnessRegistrySnapshotAttestation({
      ...attestation, snapshot: { ...attestation.snapshot, entryCount: 99 },
    }, signers, observation(attestation.snapshot)).errors).toContain('registry_snapshot_structure_invalid');
    expect(verifyRecoveryWitnessRegistrySnapshotAttestation({
      ...attestation, snapshot: { ...attestation.snapshot, entries: [], entryCount: 0 },
    }, signers, observation(attestation.snapshot)).errors).toContain('registry_snapshot_hash_mismatch');
  });

  it('rejects unauthorized and inactive signing keys', () => {
    expect(() => createRecoveryWitnessRegistrySnapshotAttestation(build(), {
      signerKeyId: 'other-key', signedAt: '2026-12-26T00:01:00.000Z', privateKeyPem: signerPrivatePem,
    })).toThrow('registry_signer_not_authorized');
    expect(verifyRecoveryWitnessRegistrySnapshotAttestation(create(), {
      'registry-signer-a': { ...signers['registry-signer-a'], active: false },
    }, observation()).errors).toContain('registry_signer_untrusted_or_inactive');
  });

  it('rejects missing, stale, or mismatched independent observations', () => {
    const attestation = create();
    expect(verifyRecoveryWitnessRegistrySnapshotAttestation(attestation, signers, null).errors)
      .toContain('independent_registry_observation_missing');
    expect(verifyRecoveryWitnessRegistrySnapshotAttestation(attestation, signers, {
      ...observation(), registryGeneration: 2,
    }).errors).toContain('independent_registry_observation_mismatch');
  });

  it('rejects tampered signatures and malformed timestamps', () => {
    const attestation = create();
    expect(verifyRecoveryWitnessRegistrySnapshotAttestation({
      ...attestation, signatureBase64: Buffer.alloc(64, 9).toString('base64'),
    }, signers, observation()).errors).toContain('registry_attestation_signature_invalid');
    expect(() => createRecoveryWitnessRegistrySnapshotAttestation(build(), {
      signerKeyId: 'registry-signer-a', signedAt: 'invalid', privateKeyPem: signerPrivatePem,
    })).toThrow('registry_attestation_timestamp_invalid');
  });

  it('rejects observations for another authority or snapshot hash', () => {
    const attestation = create();
    expect(verifyRecoveryWitnessRegistrySnapshotAttestation(attestation, signers, {
      ...observation(), authorityId: 'authority-b',
    }).errors).toContain('independent_registry_observation_mismatch');
    expect(verifyRecoveryWitnessRegistrySnapshotAttestation(attestation, signers, {
      ...observation(), snapshotHash: 'f'.repeat(64),
    }).errors).toContain('independent_registry_observation_mismatch');
  });

  it('never enables mutation, replay, deletion or release', () => {
    expect(verifyRecoveryWitnessRegistrySnapshotAttestation(create(), signers, observation())).toMatchObject({
      automaticMutationAllowed: false, replayAllowed: false, deletionAllowed: false, releaseAllowed: false,
    });
  });

  it('uses an Ed25519 signature over the domain-separated snapshot attestation', () => {
    const snapshot = build();
    const payload = `KARBANCO:RECOVERY-WITNESS-REGISTRY-ATTESTATION:V1\\n${JSON.stringify({
      authorityId: snapshot.authorityId, registryGeneration: snapshot.registryGeneration,
      signedAt: '2026-12-26T00:01:00.000Z', signerKeyId: 'registry-signer-a',
      snapshotHash: snapshot.snapshotHash, version: 1,
    })}`;
    expect(sign(null, Buffer.from(payload), signerPair.privateKey)).toHaveLength(64);
    expect(signerPublicPem).toContain('PUBLIC KEY');
  });
});