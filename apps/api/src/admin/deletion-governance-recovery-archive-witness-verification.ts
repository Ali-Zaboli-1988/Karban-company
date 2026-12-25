import { createHash, createPrivateKey, createPublicKey, sign as signSignature, verify as verifySignature } from 'node:crypto';
import { hashRecoveryArchiveManifest, verifyRecoveryArchiveIntegrity, type RecoveryArchiveInput, type RecoveryArchiveManifest } from './deletion-governance-recovery-archive-integrity.js';
import {
  evaluateRecoveryWitnessRegistry,
  recoveryWitnessPublicKeyFingerprint,
  type RecoveryWitnessRegistryPolicy,
} from './deletion-governance-recovery-witness-registry.js';
import type { RecoveryAuthorityContract, RecoveryWitnessContract } from './deletion-governance-recovery-authority-contract.js';

const DOMAIN = 'KARBANCO:RECOVERY-ARCHIVE-WITNESS-RECEIPT:V1\n';
const CHAIN_DOMAIN = 'KARBANCO:RECOVERY-ARCHIVE-WITNESS-RECEIPT-CHAIN:V1\n';
const HASH = /^[a-f0-9]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_RECEIPTS = 16;
const MAX_RETENTION_MS = 10 * 365 * 24 * 60 * 60 * 1000;

export interface RecoveryArchiveWitnessReceipt {
  version: 1;
  receiptId: string;
  witnessId: string;
  keyId: string;
  authorityId: string;
  archiveId: string;
  archiveGeneration: number;
  manifestHash: string;
  payloadHash: string;
  witnessGeneration: number;
  previousReceiptHash: string;
  observedAt: string;
  retainUntil: string;
  signatureBase64: string;
}

export interface RecoveryArchiveWitnessVerificationInput {
  manifest: RecoveryArchiveManifest;
  archiveInput: RecoveryArchiveInput;
  receipts: readonly RecoveryArchiveWitnessReceipt[];
  authority: RecoveryAuthorityContract;
  registry: RecoveryWitnessRegistryPolicy;
  witnesses: Readonly<Record<string, RecoveryWitnessContract>>;
  now: string;
  minimumRetentionMs: number;
  maximumObservationAgeMs: number;
  expectedWitnessGeneration: number;
  expectedReceiptHeadHash: string;
}

export type RecoveryArchiveWitnessStatus =
  | 'VERIFIED'
  | 'ARCHIVE_NOT_VERIFIED'
  | 'REGISTRY_REJECTED'
  | 'WITNESS_QUORUM_UNAVAILABLE'
  | 'RECEIPT_INVALID'
  | 'RECEIPT_SIGNATURE_INVALID'
  | 'RECEIPT_CHAIN_INVALID'
  | 'RETENTION_INSUFFICIENT'
  | 'OBSERVATION_STALE'
  | 'ARCHIVE_MISMATCH';

export interface RecoveryArchiveWitnessDecision {
  status: RecoveryArchiveWitnessStatus;
  authorityId: string;
  archiveId: string;
  manifestHash: string | null;
  payloadHash: string | null;
  acceptedWitnessIds: string[];
  receiptHeadHash: string | null;
  witnessGeneration: number | null;
  minimumRetainUntil: string | null;
  errors: string[];
  automaticMutationAllowed: false;
  replayAllowed: false;
  deletionAllowed: false;
  releaseAllowed: false;
}

function canonicalReceipt(receipt: RecoveryArchiveWitnessReceipt): string {
  return JSON.stringify({ archiveGeneration: receipt.archiveGeneration, archiveId: receipt.archiveId,
    authorityId: receipt.authorityId, keyId: receipt.keyId, manifestHash: receipt.manifestHash.toLowerCase(),
    observedAt: new Date(receipt.observedAt).toISOString(), payloadHash: receipt.payloadHash.toLowerCase(),
    previousReceiptHash: receipt.previousReceiptHash.toLowerCase(), receiptId: receipt.receiptId,
    retainUntil: new Date(receipt.retainUntil).toISOString(), version: receipt.version,
    witnessGeneration: receipt.witnessGeneration, witnessId: receipt.witnessId });
}

export function hashRecoveryArchiveWitnessReceipt(receipt: RecoveryArchiveWitnessReceipt): string {
  return createHash('sha256').update(DOMAIN).update(canonicalReceipt(receipt)).digest('hex');
}

export function signRecoveryArchiveWitnessReceipt(
  receipt: Omit<RecoveryArchiveWitnessReceipt, 'signatureBase64'>,
  privateKeyPem: string,
): RecoveryArchiveWitnessReceipt {
  const signature = signSignature(null, Buffer.from(DOMAIN + canonicalReceipt({ ...receipt, signatureBase64: '' })), createPrivateKey(privateKeyPem));
  return { ...receipt, signatureBase64: signature.toString('base64') };
}

export function hashRecoveryArchiveWitnessReceiptChain(receipts: readonly RecoveryArchiveWitnessReceipt[]): string {
  return createHash('sha256').update(CHAIN_DOMAIN)
    .update(JSON.stringify(receipts.map((receipt) => ({ hash: hashRecoveryArchiveWitnessReceipt(receipt), signatureBase64: receipt.signatureBase64 }))))
    .digest('hex');
}

function decision(input: RecoveryArchiveWitnessVerificationInput, status: RecoveryArchiveWitnessStatus,
  errors: string[], acceptedWitnessIds: string[] = [], receiptHeadHash: string | null = null,
  minimumRetainUntil: string | null = null): RecoveryArchiveWitnessDecision {
  return { status, authorityId: input?.archiveInput?.manifest?.authorityId ?? '', archiveId: input?.archiveInput?.manifest?.archiveId ?? '',
    manifestHash: input?.archiveInput?.manifest ? hashRecoveryArchiveManifest(input.archiveInput.manifest) : null,
    payloadHash: input?.archiveInput?.manifest?.payloadHash ?? null,
    acceptedWitnessIds: [...acceptedWitnessIds].sort(), receiptHeadHash,
    witnessGeneration: input?.receipts?.length ? input.receipts[input.receipts.length - 1].witnessGeneration : null,
    minimumRetainUntil, errors: [...new Set(errors)], automaticMutationAllowed: false,
    replayAllowed: false, deletionAllowed: false, releaseAllowed: false };
}

export function verifyRecoveryArchiveWitnessReceipts(input: RecoveryArchiveWitnessVerificationInput): RecoveryArchiveWitnessDecision {
  if (!input?.archiveInput?.manifest)
    return decision(input, 'ARCHIVE_NOT_VERIFIED', ['archive_integrity_input_missing']);
  const manifest = input.archiveInput.manifest;
  const archiveDecision = verifyRecoveryArchiveIntegrity(input.archiveInput);
  if (archiveDecision.status !== 'VERIFIED' || !archiveDecision.manifestHash || !archiveDecision.payloadHash)
    return decision(input, 'ARCHIVE_NOT_VERIFIED', ['archive_integrity_verification_failed', ...archiveDecision.errors]);
  if (archiveDecision.archiveId !== manifest.archiveId || archiveDecision.authorityId !== manifest.authorityId
    || archiveDecision.payloadHash !== manifest.payloadHash.toLowerCase())
    return decision(input, 'ARCHIVE_MISMATCH', ['archive_decision_manifest_or_payload_mismatch']);
  if (input.authority?.authorityId !== manifest.authorityId || input.registry?.authorityId !== manifest.authorityId)
    return decision(input, 'REGISTRY_REJECTED', ['archive_authority_registry_mismatch']);
  if (!Array.isArray(input.receipts) || input.receipts.length === 0 || input.receipts.length > MAX_RECEIPTS)
    return decision(input, 'WITNESS_QUORUM_UNAVAILABLE', ['archive_witness_receipt_count_invalid']);
  if (!Number.isSafeInteger(input.minimumRetentionMs) || input.minimumRetentionMs < 0 || input.minimumRetentionMs > MAX_RETENTION_MS
    || !Number.isSafeInteger(input.maximumObservationAgeMs) || input.maximumObservationAgeMs < 0
    || !Number.isSafeInteger(input.expectedWitnessGeneration) || input.expectedWitnessGeneration < 1
    || !HASH.test(input.expectedReceiptHeadHash) || !Number.isFinite(Date.parse(input.now)))
    return decision(input, 'RECEIPT_INVALID', ['archive_witness_policy_invalid']);

  const registryDecision = evaluateRecoveryWitnessRegistry(input.authority, input.registry);
  if (registryDecision.status === 'REJECTED') return decision(input, 'REGISTRY_REJECTED', registryDecision.errors);
  const required = input.authority.minimumWitnesses;
  if (input.receipts.length < required) return decision(input, 'WITNESS_QUORUM_UNAVAILABLE', ['archive_witness_quorum_not_met']);

  const now = Date.parse(input.now);
  const minRetainEpoch = now + input.minimumRetentionMs;
  const minObserveEpoch = now - input.maximumObservationAgeMs;
  const seenWitnesses = new Set<string>();
  const seenReceiptIds = new Set<string>();
  const seenKeys = new Set<string>();
  const accepted: string[] = [];
  let previousHash = input.expectedReceiptHeadHash.toLowerCase();
  let previousObservedAt = Number.NEGATIVE_INFINITY;
  let minimumRetainEpoch = Number.POSITIVE_INFINITY;
  let failureStatus: RecoveryArchiveWitnessStatus | null = null;
  const errors: string[] = [];

  for (let index = 0; index < input.receipts.length; index += 1) {
    const receipt = input.receipts[index];
    if (!receipt || receipt.version !== 1 || !UUID.test(receipt.receiptId ?? '')
      || !Number.isSafeInteger(receipt.witnessGeneration) || receipt.witnessGeneration !== input.expectedWitnessGeneration + index + 1
      || !HASH.test(receipt.manifestHash ?? '') || !HASH.test(receipt.payloadHash ?? '')
      || !HASH.test(receipt.previousReceiptHash ?? '') || !Number.isSafeInteger(receipt.archiveGeneration)
      || !Number.isFinite(Date.parse(receipt.observedAt ?? '')) || !Number.isFinite(Date.parse(receipt.retainUntil ?? ''))
      || !receipt.witnessId?.trim() || !receipt.keyId?.trim()) {
      failureStatus = 'RECEIPT_INVALID'; errors.push(`receipt_${index}_structure_invalid`); break;
    }
    if (receipt.authorityId !== manifest.authorityId || receipt.archiveId !== manifest.archiveId
      || receipt.archiveGeneration !== manifest.lastGeneration
      || receipt.manifestHash.toLowerCase() !== archiveDecision.manifestHash
      || receipt.payloadHash.toLowerCase() !== manifest.payloadHash.toLowerCase()) {
      failureStatus = 'ARCHIVE_MISMATCH'; errors.push(`receipt_${index}_archive_binding_mismatch`); break;
    }
    if (receipt.previousReceiptHash.toLowerCase() !== previousHash) {
      failureStatus = 'RECEIPT_CHAIN_INVALID'; errors.push(`receipt_${index}_parent_hash_mismatch`); break;
    }
    if (seenWitnesses.has(receipt.witnessId) || seenReceiptIds.has(receipt.receiptId)) {
      failureStatus = 'RECEIPT_INVALID'; errors.push(`receipt_${index}_identity_duplicate`); break;
    }
    seenWitnesses.add(receipt.witnessId); seenReceiptIds.add(receipt.receiptId);
    const witness = input.witnesses[receipt.witnessId];
    const registryEntry = input.registry.entries.find((entry) => entry.witness.witnessId === receipt.witnessId);
    if (!witness?.active || witness.authorityId !== manifest.authorityId || witness.keyId !== receipt.keyId
      || !registryEntry || registryEntry.status !== 'ACTIVE' || !registryDecision.eligibleWitnessIds.includes(receipt.witnessId)
      || registryEntry.witness.authorityId !== witness.authorityId || registryEntry.witness.keyId !== witness.keyId
      || !registryEntry.witness.active
      || recoveryWitnessPublicKeyFingerprint(registryEntry.witness.publicKeyPem) !== recoveryWitnessPublicKeyFingerprint(witness.publicKeyPem)) {
      failureStatus = 'REGISTRY_REJECTED'; errors.push(`receipt_${index}_witness_key_does_not_match_active_registry_entry`); break;
    }
    const fingerprint = recoveryWitnessPublicKeyFingerprint(witness.publicKeyPem);
    if (seenKeys.has(fingerprint)) { failureStatus = 'RECEIPT_INVALID'; errors.push(`receipt_${index}_duplicate_signing_key`); break; }
    seenKeys.add(fingerprint);
    const observedAt = Date.parse(receipt.observedAt);
    const retainUntil = Date.parse(receipt.retainUntil);
    if (observedAt < Date.parse(manifest.createdAt) || observedAt > now || observedAt < minObserveEpoch
      || observedAt < previousObservedAt) {
      failureStatus = 'OBSERVATION_STALE'; errors.push(`receipt_${index}_observation_time_invalid_or_stale`); break;
    }
    if (retainUntil < minRetainEpoch || retainUntil <= observedAt || (registryEntry.expiresAt !== null && Date.parse(registryEntry.expiresAt) < retainUntil)) {
      failureStatus = 'RETENTION_INSUFFICIENT'; errors.push(`receipt_${index}_retention_window_insufficient`); break;
    }
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(receipt.signatureBase64 ?? '')) {
      failureStatus = 'RECEIPT_SIGNATURE_INVALID'; errors.push(`receipt_${index}_signature_encoding_invalid`); break;
    }
    try {
      const signature = Buffer.from(receipt.signatureBase64, 'base64');
      if (signature.length !== 64 || !verifySignature(null, Buffer.from(DOMAIN + canonicalReceipt(receipt)), createPublicKey(witness.publicKeyPem), signature)) {
        failureStatus = 'RECEIPT_SIGNATURE_INVALID'; errors.push(`receipt_${index}_signature_invalid`); break;
      }
    } catch { failureStatus = 'RECEIPT_SIGNATURE_INVALID'; errors.push(`receipt_${index}_signature_invalid`); break; }
    accepted.push(receipt.witnessId);
    previousHash = hashRecoveryArchiveWitnessReceipt(receipt);
    previousObservedAt = observedAt;
    minimumRetainEpoch = Math.min(minimumRetainEpoch, retainUntil);
  }
  if (failureStatus) return decision(input, failureStatus, errors, accepted, previousHash);
  if (accepted.length < required) return decision(input, 'WITNESS_QUORUM_UNAVAILABLE', ['archive_witness_quorum_not_met'], accepted, previousHash);
  return decision(input, 'VERIFIED', [], accepted, previousHash, new Date(minimumRetainEpoch).toISOString());
}