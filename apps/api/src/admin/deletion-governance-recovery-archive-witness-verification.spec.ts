import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { hashRecoveryArchiveManifest, hashRecoveryArchiveProvenanceChain, signRecoveryArchiveManifest } from './deletion-governance-recovery-archive-integrity.js';
import { hashRecoveryCheckpoint, type RecoveryCheckpoint, type TrustedRecoverySigner, type IndependentRecoveryObservation } from './deletion-governance-recovery-checkpoint-verifier.js';
import { signRecoveryArchiveWitnessReceipt, verifyRecoveryArchiveWitnessReceipts, type RecoveryArchiveWitnessReceipt, type RecoveryArchiveWitnessVerificationInput } from './deletion-governance-recovery-archive-witness-verification.js';
import type { RecoveryArchiveInput } from './deletion-governance-recovery-archive-integrity.js';
import type { RecoveryAuthorityContract, RecoveryWitnessContract } from './deletion-governance-recovery-authority-contract.js';
import type { RecoveryWitnessRegistryPolicy } from './deletion-governance-recovery-witness-registry.js';

const authority: RecoveryAuthorityContract = { authorityId: 'authority-a', contractVersion: 1, active: true,
  minimumWitnesses: 2, allowedWitnessIds: ['witness-a', 'witness-b'], allowedSignerKeyIds: ['archive-key'], createdAt: '2026-12-01T00:00:00.000Z' };
const pairA = generateKeyPairSync('ed25519'); const pairB = generateKeyPairSync('ed25519');
const pem = (pair: typeof pairA) => pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const privatePem = (pair: typeof pairA) => pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const witnesses: Readonly<Record<string, RecoveryWitnessContract>> = {
  'witness-a': { witnessId: 'witness-a', authorityId: 'authority-a', keyId: 'witness-key-a', publicKeyPem: pem(pairA), active: true },
  'witness-b': { witnessId: 'witness-b', authorityId: 'authority-a', keyId: 'witness-key-b', publicKeyPem: pem(pairB), active: true },
};
const registry: RecoveryWitnessRegistryPolicy = { authorityId: 'authority-a', evaluatedAt: '2026-12-26T00:00:00.000Z', entries: [
  { witness: witnesses['witness-a'], status: 'ACTIVE', registeredAt: '2026-12-01T00:00:00.000Z', expiresAt: '2028-01-01T00:00:00.000Z', revokedAt: null },
  { witness: witnesses['witness-b'], status: 'ACTIVE', registeredAt: '2026-12-01T00:00:00.000Z', expiresAt: '2028-01-01T00:00:00.000Z', revokedAt: null },
] };
const archivePair = generateKeyPairSync('ed25519');
const checkpointPair = generateKeyPairSync('ed25519');
const archiveId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const checkpointId = '33333333-3333-4333-8333-333333333333';
const zero = '0'.repeat(64);
function createArchiveInput(): RecoveryArchiveInput {
  const checkpoint: RecoveryCheckpoint = { checkpointId, authorityId: 'authority-a', generation: 1, parentHash: zero,
    ledgerHash: 'b'.repeat(64), createdAt: '2026-12-26T00:01:00.000Z', keyId: 'checkpoint-key', signatureBase64: '' };
  const checkpointCanonical = JSON.stringify({ authorityId: checkpoint.authorityId, checkpointId: checkpoint.checkpointId,
    createdAt: new Date(checkpoint.createdAt).toISOString(), generation: checkpoint.generation, keyId: checkpoint.keyId,
    ledgerHash: checkpoint.ledgerHash, parentHash: checkpoint.parentHash, version: 1 });
  checkpoint.signatureBase64 = sign(null, Buffer.from(`KARBANCO:RECOVERY-CHECKPOINT:V1\n${checkpointCanonical}`), checkpointPair.privateKey).toString('base64');
  const checkpointHash = hashRecoveryCheckpoint(checkpoint);
  const observation: IndependentRecoveryObservation = { observationId: '44444444-4444-4444-8444-444444444444',
    sourceId: 'witness-channel-a', authorityId: 'authority-a', generation: 1, checkpointHash, observedAt: '2026-12-26T00:02:00.000Z' };
  const chain = { authorityId: 'authority-a', chain: [checkpoint], anchor: { authorityId: 'authority-a', generation: 1, checkpointId, checkpointHash },
    trustedSigners: { 'checkpoint-key': { authorityId: 'authority-a', publicKeyPem: checkpointPair.publicKey.export({ type: 'spki', format: 'pem' }).toString(), active: true } satisfies TrustedRecoverySigner },
    observations: { [checkpointId]: observation } };
  const payload = Buffer.from(JSON.stringify({ format: 'KARBANCO_RECOVERY_CHECKPOINT_PAYLOAD_V1', checkpoints: [{
    authorityId: checkpoint.authorityId, checkpointId: checkpoint.checkpointId, createdAt: new Date(checkpoint.createdAt).toISOString(),
    generation: checkpoint.generation, keyId: checkpoint.keyId, ledgerHash: checkpoint.ledgerHash, parentHash: checkpoint.parentHash,
    signatureBase64: checkpoint.signatureBase64,
  }] }));
  const createdAt = '2026-12-26T00:01:00.000Z';
  const provenance = [{ archiveId, authorityId: 'authority-a', parentArchiveHash: zero, generation: 1,
    createdAt, producerId: 'exporter', sourceType: 'CONTROLLED_BACKUP' as const }];
  const manifest = signRecoveryArchiveManifest({ version: 1, archiveId, authorityId: 'authority-a',
    format: 'KARBANCO_RECOVERY_CHECKPOINT_ARCHIVE_V1', createdAt, producerId: 'exporter', checkpointCount: 1,
    firstGeneration: 1, lastGeneration: 1, chainHeadHash: checkpointHash, payloadHash: createHash('sha256').update(payload).digest('hex'),
    payloadBytes: payload.length, provenance, provenanceChainHash: hashRecoveryArchiveProvenanceChain(provenance), signerKeyId: 'archive-key' },
    archivePair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString());
  return { manifest, payload, chain, trustedArchiveSigners: { 'archive-key': { authorityId: 'authority-a',
    publicKeyPem: archivePair.publicKey.export({ type: 'spki', format: 'pem' }).toString(), active: true } }, expectedArchiveId: archiveId };
}
const uuidA = '11111111-1111-4111-8111-111111111111'; const uuidB = '22222222-2222-4222-8222-222222222222';
function setup(): RecoveryArchiveWitnessVerificationInput {
  const archiveInput = createArchiveInput();
  const manifest = archiveInput.manifest;
  const manifestHash = hashRecoveryArchiveManifest(manifest);
  const base = { version: 1 as const, authorityId: 'authority-a', archiveId: manifest.archiveId, archiveGeneration: 1,
    manifestHash, payloadHash: manifest.payloadHash, previousReceiptHash: 'd'.repeat(64), observedAt: '2026-12-26T00:02:00.000Z',
    retainUntil: '2027-12-26T00:00:00.000Z' };
  const a = signRecoveryArchiveWitnessReceipt({ ...base, receiptId: uuidA, witnessId: 'witness-a', keyId: 'witness-key-a', witnessGeneration: 11 }, privatePem(pairA));
  const b = signRecoveryArchiveWitnessReceipt({ ...base, receiptId: uuidB, witnessId: 'witness-b', keyId: 'witness-key-b', witnessGeneration: 12,
    previousReceiptHash: (awaitHash(a)) }, privatePem(pairB));
  return { archiveInput, receipts: [a, b], authority, registry, witnesses,
    now: '2026-12-26T00:03:00.000Z', minimumRetentionMs: 180 * 24 * 60 * 60 * 1000,
    maximumObservationAgeMs: 24 * 60 * 60 * 1000, expectedWitnessGeneration: 10, expectedReceiptHeadHash: 'd'.repeat(64) };
}
function awaitHash(receipt: RecoveryArchiveWitnessReceipt): string {
  // The predecessor hash is over the signed receipt's canonical body.
  return importHash(receipt);
}
import { hashRecoveryArchiveWitnessReceipt as importHash } from './deletion-governance-recovery-archive-witness-verification.js';

describe('recovery archive independent witness & retention — Stage 218', () => {
  it('accepts signed receipts from distinct active witnesses and reports retained horizon', () => {
    const result = verifyRecoveryArchiveWitnessReceipts(setup());
    expect(result).toMatchObject({ status: 'VERIFIED', acceptedWitnessIds: ['witness-a', 'witness-b'],
      witnessGeneration: 12, automaticMutationAllowed: false, replayAllowed: false, deletionAllowed: false, releaseAllowed: false });
    expect(result.minimumRetainUntil).toBe('2027-12-26T00:00:00.000Z');
  });
  it('rejects a receipt whose archive identity or digest differs', () => {
    const input = setup();
    expect(verifyRecoveryArchiveWitnessReceipts({ ...input, receipts: input.receipts.map((r, i) => i ? r : { ...r, archiveId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' }) }).status).toBe('ARCHIVE_MISMATCH');
  });
  it('rejects a broken receipt hash link and non-contiguous witness generations', () => {
    const input = setup();
    expect(verifyRecoveryArchiveWitnessReceipts({ ...input, receipts: input.receipts.map((r, i) => i ? { ...r, previousReceiptHash: 'e'.repeat(64) } : r) }).status).toBe('RECEIPT_CHAIN_INVALID');
    expect(verifyRecoveryArchiveWitnessReceipts({ ...input, receipts: input.receipts.map((r, i) => i ? { ...r, witnessGeneration: 14 } : r) }).status).toBe('RECEIPT_INVALID');
  });
  it('rejects invalid signatures and duplicate witness identities', () => {
    const input = setup();
    expect(verifyRecoveryArchiveWitnessReceipts({ ...input, receipts: input.receipts.map((r, i) => i ? { ...r, signatureBase64: Buffer.alloc(64).toString('base64') } : r) }).status).toBe('RECEIPT_SIGNATURE_INVALID');
    expect(verifyRecoveryArchiveWitnessReceipts({ ...input, receipts: [input.receipts[0], { ...input.receipts[1], witnessId: 'witness-a', keyId: 'witness-key-a' }] }).status).toBe('RECEIPT_INVALID');
  });
  it('rejects retention below required horizon and witness registry expiry before retention', () => {
    const input = setup();
    expect(verifyRecoveryArchiveWitnessReceipts({ ...input, receipts: input.receipts.map((r) => ({ ...r, retainUntil: '2027-01-01T00:00:00.000Z' })) }).status).toBe('RETENTION_INSUFFICIENT');
    const shortRegistry = { ...input.registry, entries: input.registry.entries.map((entry) => ({ ...entry, expiresAt: '2027-06-01T00:00:00.000Z' })) };
    expect(verifyRecoveryArchiveWitnessReceipts({ ...input, registry: shortRegistry }).status).toBe('RETENTION_INSUFFICIENT');
  });
  it('rejects a caller-supplied witness key that differs from the active registry key', () => {
    const input = setup();
    const substitute = generateKeyPairSync('ed25519');
    const alteredWitnesses = { ...input.witnesses, 'witness-a': { ...input.witnesses['witness-a'],
      publicKeyPem: substitute.publicKey.export({ type: 'spki', format: 'pem' }).toString() } };
    expect(verifyRecoveryArchiveWitnessReceipts({ ...input, witnesses: alteredWitnesses }).status).toBe('REGISTRY_REJECTED');
  });
  it('rejects stale observations, missing quorum and unverified upstream archives', () => {
    const input = setup();
    expect(verifyRecoveryArchiveWitnessReceipts({ ...input, receipts: input.receipts.map((r) => ({ ...r, observedAt: '2026-12-20T00:00:00.000Z' })) }).status).toBe('OBSERVATION_STALE');
    expect(verifyRecoveryArchiveWitnessReceipts({ ...input, receipts: [input.receipts[0]] }).status).toBe('WITNESS_QUORUM_UNAVAILABLE');
    expect(verifyRecoveryArchiveWitnessReceipts({ ...input, archiveInput: { ...input.archiveInput, expectedArchiveId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' } }).status).toBe('ARCHIVE_NOT_VERIFIED');
  });
});