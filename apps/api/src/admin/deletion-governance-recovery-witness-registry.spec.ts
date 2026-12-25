import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { RecoveryAuthorityContract, RecoveryWitnessContract } from './deletion-governance-recovery-authority-contract.js';
import {
  evaluateRecoveryWitnessRegistry,
  recoveryWitnessPublicKeyFingerprint,
  type RecoveryWitnessRegistryEntry,
} from './deletion-governance-recovery-witness-registry.js';

const authority: RecoveryAuthorityContract = {
  authorityId: 'authority-a', contractVersion: 1, active: true, minimumWitnesses: 2,
  allowedWitnessIds: ['witness-a', 'witness-b', 'witness-c'], allowedSignerKeyIds: ['checkpoint-key-a'],
  createdAt: '2026-12-25T00:00:00.000Z',
};
const keyPairs = [generateKeyPairSync('ed25519'), generateKeyPairSync('ed25519'), generateKeyPairSync('ed25519')];
const publicKeys = keyPairs.map((pair) => pair.publicKey.export({ type: 'spki', format: 'pem' }).toString());
const witness = (index: number, keyIndex = index): RecoveryWitnessContract => ({
  witnessId: `witness-${String.fromCharCode(97 + index)}`, authorityId: 'authority-a',
  keyId: `witness-key-${index}`, publicKeyPem: publicKeys[keyIndex], active: true,
});
const entry = (index: number, status: RecoveryWitnessRegistryEntry['status'] = 'ACTIVE', keyIndex = index): RecoveryWitnessRegistryEntry => ({
  witness: witness(index, keyIndex), status, registeredAt: '2026-12-25T01:00:00.000Z',
  expiresAt: null, revokedAt: status === 'REVOKED' ? '2026-12-25T02:00:00.000Z' : null,
});
const evaluate = (entries: RecoveryWitnessRegistryEntry[]) => evaluateRecoveryWitnessRegistry(authority, {
  authorityId: 'authority-a', evaluatedAt: '2026-12-26T00:00:00.000Z', entries,
});

describe('independent recovery witness registry and trust policy — Stage 211', () => {
  it('makes a trusted quorum available for distinct active Ed25519 witnesses', () => {
    expect(evaluate([entry(0), entry(1)] )).toMatchObject({
      status: 'TRUSTED_QUORUM_AVAILABLE', eligibleWitnessIds: ['witness-a', 'witness-b'], errors: [],
    });
  });

  it('rejects duplicate witness identities and key identifiers', () => {
    expect(evaluate([entry(0), entry(0)]).errors).toContain('duplicate_witness_id');
    const duplicateKeyId = [entry(0), { ...entry(1), witness: { ...witness(1), keyId: 'witness-key-0' } }];
    expect(evaluate(duplicateKeyId).errors).toContain('duplicate_witness_key_id');
  });

  it('rejects one public key registered under multiple witness identities', () => {
    expect(evaluate([entry(0), entry(1, 'ACTIVE', 0)]).errors).toContain('duplicate_witness_public_key');
  });

  it('excludes suspended and revoked witnesses from the quorum', () => {
    const result = evaluate([entry(0, 'SUSPENDED'), entry(1, 'REVOKED'), entry(2)]);
    expect(result.status).toBe('TRUSTED_QUORUM_UNAVAILABLE');
    expect(result.eligibleWitnessIds).toEqual(['witness-c']);
    expect(result.revokedWitnessIds).toEqual(['witness-b']);
  });

  it('rejects authority mismatches and witnesses outside the allowlist', () => {
    expect(evaluate([{ ...entry(0), witness: { ...witness(0), authorityId: 'authority-b' } }]).errors)
      .toContain('witness_authority_mismatch');
    expect(evaluate([{ ...entry(0), witness: { ...witness(0), witnessId: 'witness-x' } }]).errors)
      .toContain('witness_not_allowlisted');
  });

  it('rejects expired, future-registered and malformed registry entries', () => {
    expect(evaluate([{ ...entry(0), expiresAt: '2026-12-25T23:59:59.000Z' }]).errors)
      .toContain('witness_expired_or_expiry_invalid');
    expect(evaluate([{ ...entry(0), registeredAt: '2026-12-27T00:00:00.000Z' }]).errors)
      .toContain('witness_registration_timestamp_invalid');
    expect(evaluate([{ ...entry(0), witness: { ...witness(0), publicKeyPem: 'invalid' } }]).errors)
      .toContain('witness_public_key_invalid');
  });

  it('requires a valid timestamp for revocation and rejects contradictory revocation state', () => {
    expect(evaluate([{ ...entry(0, 'REVOKED'), revokedAt: null }]).errors)
      .toContain('witness_revocation_timestamp_invalid');
    expect(evaluate([{ ...entry(0), revokedAt: '2026-12-25T02:00:00.000Z' }]).errors)
      .toContain('revocation_timestamp_without_revoked_status');
  });

  it('fingerprints Ed25519 SPKI public keys deterministically', () => {
    expect(recoveryWitnessPublicKeyFingerprint(publicKeys[0])).toBe(recoveryWitnessPublicKeyFingerprint(publicKeys[0]));
    expect(recoveryWitnessPublicKeyFingerprint(publicKeys[0])).not.toBe(recoveryWitnessPublicKeyFingerprint(publicKeys[1]));
  });

  it('fails closed on invalid authority, policy scope, registry size and quorum', () => {
    expect(evaluateRecoveryWitnessRegistry({ ...authority, active: false }, {
      authorityId: 'authority-a', evaluatedAt: '2026-12-26T00:00:00.000Z', entries: [entry(0)],
    }).errors).toContain('authority_inactive_or_invalid');
    expect(evaluateRecoveryWitnessRegistry(authority, {
      authorityId: 'authority-b', evaluatedAt: '2026-12-26T00:00:00.000Z', entries: [entry(0)],
    }).errors).toContain('registry_authority_mismatch');
    expect(evaluateRecoveryWitnessRegistry({ ...authority, minimumWitnesses: 17 }, {
      authorityId: 'authority-a', evaluatedAt: '2026-12-26T00:00:00.000Z', entries: [],
    }).errors).toContain('authority_quorum_invalid');
    expect(evaluateRecoveryWitnessRegistry(authority, {
      authorityId: 'authority-a', evaluatedAt: '2026-12-26T00:00:00.000Z', entries: Array(257).fill(entry(0)),
    }).errors).toContain('registry_size_invalid');
  });

  it('never enables mutation, replay, deletion or release', () => {
    expect(evaluate([entry(0), entry(1)])).toMatchObject({
      automaticMutationAllowed: false, replayAllowed: false, deletionAllowed: false, releaseAllowed: false,
    });
  });
});