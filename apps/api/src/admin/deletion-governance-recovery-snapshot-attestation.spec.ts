import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildCanonicalDeletionLedgerSnapshot } from './deletion-governance-canonical-ledger-snapshot.js';
import {
  createRecoverySnapshotAttestation,
  recoverySnapshotAttestationCheckpointHash,
  verifyRecoverySnapshotAttestation,
} from './deletion-governance-recovery-snapshot-attestation.js';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
const signer = { authorityId: 'authority-a', publicKeyPem, active: true };
const signers = { 'key-a': signer };
const snapshot = () => buildCanonicalDeletionLedgerSnapshot([]);
const input = () => ({
  checkpointId: 'bdbacb9b-37b1-4c2d-a71c-00a60ccf8d21',
  authorityId: 'authority-a',
  generation: 8,
  parentHash: 'a'.repeat(64),
  createdAt: '2026-12-26T00:00:00.123Z',
  keyId: 'key-a',
  privateKeyPem,
});

function observation(checkpointHash: string) {
  return {
    observationId: 'a6b7bca0-451b-4d2e-b9f9-b90c7c7c87a3',
    sourceId: 'independent-witness-a',
    authorityId: 'authority-a',
    generation: 8,
    checkpointHash,
    observedAt: '2026-12-26T00:01:00.000Z',
  };
}

describe('recovery snapshot attestation bridge — Stage 209', () => {
  it('signs the canonical ledger hash into a checkpoint and verifies an independent observation', () => {
    const attestation = createRecoverySnapshotAttestation(snapshot(), input());
    expect(attestation.checkpoint.ledgerHash).toBe(snapshot().snapshotHash);
    const verified = verifyRecoverySnapshotAttestation(attestation, signers, observation(recoverySnapshotAttestationCheckpointHash(attestation)));
    expect(verified.decision.status).toBe('VERIFIED');
    expect(verified.attestation).toEqual(attestation);
  });

  it('rejects snapshot hash or count tampering before signature verification', () => {
    const attestation = createRecoverySnapshotAttestation(snapshot(), input());
    const changed = { ...attestation, snapshotRecordCount: 1 };
    expect(verifyRecoverySnapshotAttestation(changed, signers, observation(recoverySnapshotAttestationCheckpointHash(attestation))).decision.errors)
      .toContain('snapshot_attestation_signature_invalid');
    const hashChanged = { ...attestation, snapshotHash: 'f'.repeat(64) };
    expect(verifyRecoverySnapshotAttestation(hashChanged, signers, observation(recoverySnapshotAttestationCheckpointHash(attestation))).decision.errors)
      .toContain('snapshot_checkpoint_hash_mismatch');
  });

  it('rejects missing or mismatched independent observations', () => {
    const attestation = createRecoverySnapshotAttestation(snapshot(), input());
    expect(verifyRecoverySnapshotAttestation(attestation, signers, null).decision.errors)
      .toContain('independent_observation_missing');
    expect(verifyRecoverySnapshotAttestation(attestation, signers, observation('f'.repeat(64))).decision.errors)
      .toContain('observation_checkpoint_hash_mismatch');
  });

  it('rejects untrusted signers and invalid private keys', () => {
    const attestation = createRecoverySnapshotAttestation(snapshot(), input());
    expect(verifyRecoverySnapshotAttestation(attestation, { 'key-a': { ...signer, active: false } }, observation(recoverySnapshotAttestationCheckpointHash(attestation))).decision.errors)
      .toContain('signer_untrusted_or_inactive');
    expect(() => createRecoverySnapshotAttestation(snapshot(), { ...input(), privateKeyPem: 'not-a-key' }))
      .toThrow();
  });

  it('rejects snapshots that claim unsafe capabilities', () => {
    expect(() => createRecoverySnapshotAttestation({ ...snapshot(), replayAllowed: true } as never, input()))
      .toThrow('invalid or has unsafe capabilities');
  });

  it('never enables mutation, replay, deletion or release', () => {
    const attestation = createRecoverySnapshotAttestation(snapshot(), input());
    expect(verifyRecoverySnapshotAttestation(attestation, signers, observation(recoverySnapshotAttestationCheckpointHash(attestation))).decision)
      .toMatchObject({ automaticMutationAllowed: false, replayAllowed: false, deletionAllowed: false, releaseAllowed: false });
  });
});