import { createHash, createPrivateKey, createPublicKey, sign as signSignature, verify as verifySignature } from 'node:crypto';
import {
  verifyRecoveryCheckpointChain,
  type RecoveryVerifiedCheckpointChainDecision,
  type RecoveryVerifiedCheckpointChainInput,
} from './deletion-governance-recovery-verified-checkpoint-chain.js';

const HASH = /^[a-f0-9]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DOMAIN = 'KARBANCO:RECOVERY-ARCHIVE-MANIFEST:V1\n';
const MAX_ARCHIVE_BYTES = 512 * 1024 * 1024;
const MAX_PROVENANCE_DEPTH = 64;

export interface RecoveryArchiveProvenance {
  archiveId: string;
  authorityId: string;
  parentArchiveHash: string;
  generation: number;
  createdAt: string;
  producerId: string;
  sourceType: 'WITNESS_EXPORT' | 'HIGH_WATER_EXPORT' | 'CONTROLLED_BACKUP';
}

export interface RecoveryArchiveManifest {
  version: 1;
  archiveId: string;
  authorityId: string;
  format: 'KARBANCO_RECOVERY_CHECKPOINT_ARCHIVE_V1';
  createdAt: string;
  producerId: string;
  checkpointCount: number;
  firstGeneration: number;
  lastGeneration: number;
  chainHeadHash: string;
  payloadHash: string;
  payloadBytes: number;
  provenance: readonly RecoveryArchiveProvenance[];
  provenanceChainHash: string;
  signerKeyId: string;
  signatureBase64: string;
}

export interface RecoveryArchiveSigner {
  authorityId: string;
  publicKeyPem: string;
  active: boolean;
}

export interface RecoveryArchiveInput {
  manifest: RecoveryArchiveManifest;
  payload: Uint8Array;
  chain: RecoveryVerifiedCheckpointChainInput;
  trustedArchiveSigners: Readonly<Record<string, RecoveryArchiveSigner>>;
  expectedArchiveId: string;
  minimumProvenanceGeneration?: number;
}

export type RecoveryArchiveIntegrityStatus =
  | 'VERIFIED'
  | 'MANIFEST_INVALID'
  | 'PAYLOAD_HASH_MISMATCH'
  | 'PAYLOAD_SIZE_MISMATCH'
  | 'ARCHIVE_TOO_LARGE'
  | 'PROVENANCE_INVALID'
  | 'PROVENANCE_CHAIN_INVALID'
  | 'SIGNER_UNTRUSTED'
  | 'SIGNATURE_INVALID'
  | 'CHECKPOINT_CHAIN_INVALID';

export interface RecoveryArchiveIntegrityDecision {
  status: RecoveryArchiveIntegrityStatus;
  archiveId: string;
  authorityId: string;
  manifestHash: string | null;
  payloadHash: string | null;
  payloadBytes: number;
  checkpointChainStatus: RecoveryVerifiedCheckpointChainDecision['status'] | null;
  verifiedCheckpointCount: number;
  errors: string[];
  automaticMutationAllowed: false;
  replayAllowed: false;
  deletionAllowed: false;
  releaseAllowed: false;
}

function canonicalProvenance(value: RecoveryArchiveProvenance): string {
  return JSON.stringify({ archiveId: value.archiveId, authorityId: value.authorityId,
    createdAt: new Date(value.createdAt).toISOString(), generation: value.generation,
    parentArchiveHash: value.parentArchiveHash.toLowerCase(), producerId: value.producerId,
    sourceType: value.sourceType, version: 1 });
}

export function hashRecoveryArchiveProvenance(value: RecoveryArchiveProvenance): string {
  return createHash('sha256').update('KARBANCO:RECOVERY-ARCHIVE-PROVENANCE:V1\n')
    .update(canonicalProvenance(value)).digest('hex');
}

function canonicalManifest(value: RecoveryArchiveManifest): string {
  return JSON.stringify({ archiveId: value.archiveId, authorityId: value.authorityId,
    chainHeadHash: value.chainHeadHash.toLowerCase(), checkpointCount: value.checkpointCount,
    createdAt: new Date(value.createdAt).toISOString(), firstGeneration: value.firstGeneration,
    format: value.format, lastGeneration: value.lastGeneration, payloadBytes: value.payloadBytes,
    payloadHash: value.payloadHash.toLowerCase(), producerId: value.producerId,
    provenance: value.provenance.map((entry) => JSON.parse(canonicalProvenance(entry)) as RecoveryArchiveProvenance),
    provenanceChainHash: value.provenanceChainHash.toLowerCase(), signerKeyId: value.signerKeyId,
    version: value.version });
}

export function hashRecoveryArchiveProvenanceChain(value: readonly RecoveryArchiveProvenance[]): string {
  return createHash('sha256').update('KARBANCO:RECOVERY-ARCHIVE-PROVENANCE-CHAIN:V1\n')
    .update(JSON.stringify(value.map((entry) => JSON.parse(canonicalProvenance(entry))))).digest('hex');
}

export function hashRecoveryArchiveManifest(value: RecoveryArchiveManifest): string {
  return createHash('sha256').update(DOMAIN).update(canonicalManifest(value)).digest('hex');
}

export function signRecoveryArchiveManifest(
  manifest: Omit<RecoveryArchiveManifest, 'signatureBase64'>,
  privateKeyPem: string,
): RecoveryArchiveManifest {
  const complete = { ...manifest, signatureBase64: '' };
  const signature = signSignature(null, Buffer.from(DOMAIN + canonicalManifest(complete)), createPrivateKey(privateKeyPem));
  return { ...complete, signatureBase64: signature.toString('base64') };
}

function result(input: RecoveryArchiveInput, status: RecoveryArchiveIntegrityStatus,
  errors: string[], chainDecision: RecoveryVerifiedCheckpointChainDecision | null = null,
  payloadHash: string | null = null, manifestHash: string | null = null): RecoveryArchiveIntegrityDecision {
  return { status, archiveId: input.manifest?.archiveId ?? '', authorityId: input.manifest?.authorityId ?? '',
    manifestHash, payloadHash, payloadBytes: input.payload?.byteLength ?? 0,
    checkpointChainStatus: chainDecision?.status ?? null,
    verifiedCheckpointCount: chainDecision?.verifiedCheckpointCount ?? 0,
    errors: [...new Set(errors)], automaticMutationAllowed: false, replayAllowed: false,
    deletionAllowed: false, releaseAllowed: false };
}

function canonicalCheckpointPayload(chain: RecoveryVerifiedCheckpointChainInput['chain']): Buffer {
  const canonical = chain.map((checkpoint) => ({
    authorityId: checkpoint.authorityId,
    checkpointId: checkpoint.checkpointId,
    createdAt: new Date(checkpoint.createdAt).toISOString(),
    generation: checkpoint.generation,
    keyId: checkpoint.keyId,
    ledgerHash: checkpoint.ledgerHash.toLowerCase(),
    parentHash: checkpoint.parentHash.toLowerCase(),
    signatureBase64: checkpoint.signatureBase64,
  }));
  return Buffer.from(JSON.stringify({ format: 'KARBANCO_RECOVERY_CHECKPOINT_PAYLOAD_V1', checkpoints: canonical }));
}

export function verifyRecoveryArchiveIntegrity(input: RecoveryArchiveInput): RecoveryArchiveIntegrityDecision {
  const manifest = input?.manifest;
  if (!manifest || manifest.version !== 1 || manifest.format !== 'KARBANCO_RECOVERY_CHECKPOINT_ARCHIVE_V1'
    || !UUID.test(manifest.archiveId ?? '') || manifest.archiveId !== input.expectedArchiveId
    || !manifest.authorityId?.trim() || manifest.authorityId.length > 128
    || !Number.isFinite(Date.parse(manifest.createdAt ?? ''))
    || !manifest.producerId?.trim() || manifest.producerId.length > 128
    || !Number.isSafeInteger(manifest.checkpointCount) || manifest.checkpointCount < 1
    || !Number.isSafeInteger(manifest.firstGeneration) || manifest.firstGeneration !== 1
    || !Number.isSafeInteger(manifest.lastGeneration) || manifest.lastGeneration !== manifest.checkpointCount
    || !HASH.test(manifest.chainHeadHash ?? '') || !HASH.test(manifest.payloadHash ?? '')
    || !Number.isSafeInteger(manifest.payloadBytes) || manifest.payloadBytes < 0
    || !HASH.test(manifest.provenanceChainHash ?? '') || !manifest.signerKeyId?.trim()) {
    return result(input, 'MANIFEST_INVALID', ['archive_manifest_structure_or_identity_invalid']);
  }
  if (!(input.payload instanceof Uint8Array)) return result(input, 'MANIFEST_INVALID', ['archive_payload_missing_or_invalid']);
  if (input.payload.byteLength > MAX_ARCHIVE_BYTES) return result(input, 'ARCHIVE_TOO_LARGE', ['archive_payload_exceeds_512_mib']);
  const payloadHash = createHash('sha256').update(input.payload).digest('hex');
  if (input.payload.byteLength !== manifest.payloadBytes)
    return result(input, 'PAYLOAD_SIZE_MISMATCH', ['archive_payload_byte_count_mismatch'], null, payloadHash);
  if (payloadHash !== manifest.payloadHash.toLowerCase())
    return result(input, 'PAYLOAD_HASH_MISMATCH', ['archive_payload_sha256_mismatch'], null, payloadHash);
  let canonicalPayload: Buffer;
  try { canonicalPayload = canonicalCheckpointPayload(input.chain.chain); }
  catch { return result(input, 'MANIFEST_INVALID', ['archive_checkpoint_payload_canonicalization_failed'], null, payloadHash); }
  if (!Buffer.from(input.payload).equals(canonicalPayload))
    return result(input, 'PAYLOAD_HASH_MISMATCH', ['archive_payload_does_not_encode_supplied_checkpoint_chain'], null, payloadHash);

  const provenance = manifest.provenance;
  if (!Array.isArray(provenance) || provenance.length === 0 || provenance.length > MAX_PROVENANCE_DEPTH)
    return result(input, 'PROVENANCE_INVALID', ['archive_provenance_depth_invalid'], null, payloadHash);
  let previousArchiveHash = '0'.repeat(64);
  const provenanceArchiveIds = new Set<string>();
  for (let index = 0; index < provenance.length; index += 1) {
    const entry = provenance[index];
    if (!entry || !UUID.test(entry.archiveId ?? '') || !entry.authorityId?.trim()
      || !HASH.test(entry.parentArchiveHash ?? '') || !Number.isSafeInteger(entry.generation)
      || entry.generation !== index + 1 || !Number.isFinite(Date.parse(entry.createdAt ?? ''))
      || !entry.producerId?.trim() || !['WITNESS_EXPORT', 'HIGH_WATER_EXPORT', 'CONTROLLED_BACKUP'].includes(entry.sourceType))
      return result(input, 'PROVENANCE_INVALID', [`provenance_${index}_metadata_invalid`], null, payloadHash);
    if (provenanceArchiveIds.has(entry.archiveId))
      return result(input, 'PROVENANCE_CHAIN_INVALID', [`provenance_${index}_archive_id_duplicate`], null, payloadHash);
    provenanceArchiveIds.add(entry.archiveId);
    if (entry.authorityId !== manifest.authorityId)
      return result(input, 'PROVENANCE_INVALID', [`provenance_${index}_authority_mismatch`], null, payloadHash);
    if (entry.parentArchiveHash.toLowerCase() !== previousArchiveHash)
      return result(input, 'PROVENANCE_CHAIN_INVALID', [`provenance_${index}_parent_hash_mismatch`], null, payloadHash);
    previousArchiveHash = hashRecoveryArchiveProvenance(entry);
  }
  const latestProvenance = provenance[provenance.length - 1];
  if (latestProvenance.archiveId !== manifest.archiveId || latestProvenance.createdAt !== manifest.createdAt
    || latestProvenance.producerId !== manifest.producerId
    || latestProvenance.generation < (input.minimumProvenanceGeneration ?? 1))
    return result(input, 'PROVENANCE_CHAIN_INVALID', ['archive_provenance_head_mismatch'], null, payloadHash);
  const provenanceHash = hashRecoveryArchiveProvenanceChain(provenance);
  if (provenanceHash !== manifest.provenanceChainHash.toLowerCase())
    return result(input, 'PROVENANCE_CHAIN_INVALID', ['archive_provenance_hash_mismatch'], null, payloadHash);

  const signer = input.trustedArchiveSigners?.[manifest.signerKeyId];
  if (!signer?.active || signer.authorityId !== manifest.authorityId)
    return result(input, 'SIGNER_UNTRUSTED', ['archive_signer_untrusted_or_authority_mismatch'], null, payloadHash);
  let signature: Buffer;
  try { signature = Buffer.from(manifest.signatureBase64, 'base64'); }
  catch { return result(input, 'SIGNATURE_INVALID', ['archive_signature_encoding_invalid'], null, payloadHash); }
  if (signature.length !== 64 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(manifest.signatureBase64))
    return result(input, 'SIGNATURE_INVALID', ['archive_signature_encoding_or_length_invalid'], null, payloadHash);
  let signatureValid = false;
  try { signatureValid = verifySignature(null, Buffer.from(DOMAIN + canonicalManifest(manifest)), createPublicKey(signer.publicKeyPem), signature); }
  catch { signatureValid = false; }
  if (!signatureValid) return result(input, 'SIGNATURE_INVALID', ['archive_manifest_signature_invalid'], null, payloadHash);

  if (input.chain.authorityId !== manifest.authorityId || input.chain.chain.length !== manifest.checkpointCount)
    return result(input, 'CHECKPOINT_CHAIN_INVALID', ['archive_manifest_chain_metadata_mismatch'], null, payloadHash);
  const chainDecision = verifyRecoveryCheckpointChain(input.chain);
  if (chainDecision.status !== 'VERIFIED' || chainDecision.chainHeadHash !== manifest.chainHeadHash
    || chainDecision.lastGeneration !== manifest.lastGeneration)
    return result(input, 'CHECKPOINT_CHAIN_INVALID', [`archive_checkpoint_chain_${chainDecision.status.toLowerCase()}`], chainDecision, payloadHash);
  return result(input, 'VERIFIED', [], chainDecision, payloadHash, hashRecoveryArchiveManifest(manifest));
}