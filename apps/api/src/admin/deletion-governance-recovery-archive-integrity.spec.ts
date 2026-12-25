import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { hashRecoveryCheckpoint, type RecoveryCheckpoint, type IndependentRecoveryObservation, type TrustedRecoverySigner } from './deletion-governance-recovery-checkpoint-verifier.js';
import { hashRecoveryArchiveProvenanceChain, signRecoveryArchiveManifest, verifyRecoveryArchiveIntegrity, type RecoveryArchiveManifest, type RecoveryArchiveProvenance, type RecoveryArchiveSigner } from './deletion-governance-recovery-archive-integrity.js';
import type { RecoveryVerifiedCheckpointChainInput } from './deletion-governance-recovery-verified-checkpoint-chain.js';

const archivePair = generateKeyPairSync('ed25519');
const checkpointPair = generateKeyPairSync('ed25519');
const archivePublic = archivePair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const checkpointPublic = checkpointPair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const archiveSigners: Readonly<Record<string, RecoveryArchiveSigner>> = { 'archive-key': { authorityId: 'authority-a', publicKeyPem: archivePublic, active: true } };
const checkpointSigners: Readonly<Record<string, TrustedRecoverySigner>> = { 'checkpoint-key': { authorityId: 'authority-a', publicKeyPem: checkpointPublic, active: true } };
const archiveId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const checkpointId = '11111111-1111-4111-8111-111111111111';
const zero = '0'.repeat(64);
function checkpoint(): RecoveryCheckpoint {
  const value: RecoveryCheckpoint = { checkpointId, authorityId: 'authority-a', generation: 1, parentHash: zero,
    ledgerHash: 'a'.repeat(64), createdAt: '2026-12-26T00:01:00.000Z', keyId: 'checkpoint-key', signatureBase64: '' };
  const canonical = JSON.stringify({ authorityId: value.authorityId, checkpointId: value.checkpointId,
    createdAt: new Date(value.createdAt).toISOString(), generation: value.generation, keyId: value.keyId,
    ledgerHash: value.ledgerHash, parentHash: value.parentHash, version: 1 });
  value.signatureBase64 = sign(null, Buffer.from(`KARBANCO:RECOVERY-CHECKPOINT:V1\n${canonical}`), checkpointPair.privateKey).toString('base64');
  return value;
}
function setup() {
  const item = checkpoint(); const checkpointHash = hashRecoveryCheckpoint(item);
  const observation: IndependentRecoveryObservation = { observationId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    sourceId: 'external-witness-a', authorityId: 'authority-a', generation: 1, checkpointHash, observedAt: '2026-12-26T00:02:00.000Z' };
  const chain: RecoveryVerifiedCheckpointChainInput = { authorityId: 'authority-a', chain: [item],
    anchor: { authorityId: 'authority-a', generation: 1, checkpointId, checkpointHash },
    trustedSigners: checkpointSigners, observations: { [checkpointId]: observation } };
  const payload = Buffer.from(JSON.stringify({ format: 'KARBANCO_RECOVERY_CHECKPOINT_PAYLOAD_V1', checkpoints: [{
    authorityId: item.authorityId, checkpointId: item.checkpointId, createdAt: new Date(item.createdAt).toISOString(),
    generation: item.generation, keyId: item.keyId, ledgerHash: item.ledgerHash, parentHash: item.parentHash, signatureBase64: item.signatureBase64,
  }] }));
  const createdAt = '2026-12-26T00:03:00.000Z';
  const provenance: RecoveryArchiveProvenance[] = [{ archiveId, authorityId: 'authority-a', parentArchiveHash: zero,
    generation: 1, createdAt, producerId: 'backup-exporter-a', sourceType: 'CONTROLLED_BACKUP' }];
  const unsigned: Omit<RecoveryArchiveManifest, 'signatureBase64'> = { version: 1, archiveId, authorityId: 'authority-a',
    format: 'KARBANCO_RECOVERY_CHECKPOINT_ARCHIVE_V1', createdAt, producerId: 'backup-exporter-a',
    checkpointCount: 1, firstGeneration: 1, lastGeneration: 1, chainHeadHash: checkpointHash,
    payloadHash: createHash('sha256').update(payload).digest('hex'), payloadBytes: payload.length,
    provenance, provenanceChainHash: hashRecoveryArchiveProvenanceChain(provenance), signerKeyId: 'archive-key' };
  const manifest = signRecoveryArchiveManifest(unsigned, archivePair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString());
  return { input: { manifest, payload, chain, trustedArchiveSigners: archiveSigners, expectedArchiveId: archiveId }, payload };
}

describe('recovery archive integrity and provenance — Stage 217', () => {
  it('verifies signed manifest, payload digest, provenance and checkpoint chain', () => {
    const { input } = setup();
    expect(verifyRecoveryArchiveIntegrity(input)).toMatchObject({ status: 'VERIFIED', verifiedCheckpointCount: 1,
      automaticMutationAllowed: false, replayAllowed: false, deletionAllowed: false, releaseAllowed: false });
  });
  it('rejects payload byte tampering and payload length mismatch', () => {
    const { input, payload } = setup();
    const changed = Buffer.from(payload); changed[0] ^= 1;
    expect(verifyRecoveryArchiveIntegrity({ ...input, payload: changed }).status).toBe('PAYLOAD_HASH_MISMATCH');
    expect(verifyRecoveryArchiveIntegrity({ ...input, payload: Buffer.concat([payload, Buffer.from('x')]) }).status).toBe('PAYLOAD_SIZE_MISMATCH');
  });
  it('rejects unexpected archive identity and malformed manifest', () => {
    const { input } = setup();
    expect(verifyRecoveryArchiveIntegrity({ ...input, expectedArchiveId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' }).status).toBe('MANIFEST_INVALID');
    expect(verifyRecoveryArchiveIntegrity({ ...input, manifest: { ...input.manifest, version: 2 } as RecoveryArchiveManifest }).status).toBe('MANIFEST_INVALID');
  });
  it('rejects invalid provenance link, provenance hash and archive generation', () => {
    const { input } = setup();
    const broken = { ...input.manifest, provenance: input.manifest.provenance.map((p) => ({ ...p, parentArchiveHash: 'f'.repeat(64) })) };
    const reSigned = signRecoveryArchiveManifest({ ...broken, signatureBase64: undefined } as never,
      archivePair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString());
    expect(verifyRecoveryArchiveIntegrity({ ...input, manifest: reSigned }).status).toBe('PROVENANCE_CHAIN_INVALID');
    expect(verifyRecoveryArchiveIntegrity({ ...input, manifest: { ...input.manifest, provenanceChainHash: 'f'.repeat(64) } }).status).toBe('PROVENANCE_CHAIN_INVALID');
    expect(verifyRecoveryArchiveIntegrity({ ...input, minimumProvenanceGeneration: 2 }).status).toBe('PROVENANCE_CHAIN_INVALID');
  });
  it('rejects an untrusted archive signer and invalid manifest signature', () => {
    const { input } = setup();
    expect(verifyRecoveryArchiveIntegrity({ ...input, trustedArchiveSigners: {} }).status).toBe('SIGNER_UNTRUSTED');
    expect(verifyRecoveryArchiveIntegrity({ ...input, manifest: { ...input.manifest, signatureBase64: Buffer.alloc(64).toString('base64') } }).status).toBe('SIGNATURE_INVALID');
  });
  it('rejects a checkpoint chain that does not match archive manifest metadata', () => {
    const { input } = setup();
    expect(verifyRecoveryArchiveIntegrity({ ...input, chain: { ...input.chain, chain: [] } }).status).toBe('PAYLOAD_HASH_MISMATCH');
  });
});