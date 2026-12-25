import { createHash, createPublicKey, verify as verifySignature } from 'node:crypto';
import type { RecoveryAuthorityContract, RecoveryWitnessContract } from './deletion-governance-recovery-authority-contract.js';
import { recoveryWitnessPublicKeyFingerprint, type RecoveryWitnessRegistryEntry, type RecoveryWitnessRegistryPolicy } from './deletion-governance-recovery-witness-registry.js';

const EVENT_DOMAIN = 'KARBANCO:RECOVERY-WITNESS-LIFECYCLE-EVENT:V1\\n';
const EVENT_HASH_DOMAIN = 'KARBANCO:RECOVERY-WITNESS-LIFECYCLE-HASH:V1\\n';
const HASH = /^[a-f0-9]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_EVENTS = 256;
const MAX_REASON_LENGTH = 160;

export type RecoveryWitnessLifecycleAction = 'REGISTER' | 'SUSPEND' | 'REINSTATE' | 'ROTATE_KEY' | 'REVOKE';

export interface RecoveryWitnessLifecycleApproval {
  signerKeyId: string;
  signatureBase64: string;
}

export interface RecoveryWitnessLifecycleEvent {
  version: 1;
  eventId: string;
  authorityId: string;
  generation: number;
  previousEventHash: string;
  witnessId: string;
  action: RecoveryWitnessLifecycleAction;
  occurredAt: string;
  reasonCode: string;
  previousKeyFingerprint: string | null;
  nextWitness: RecoveryWitnessContract | null;
  approvals: readonly RecoveryWitnessLifecycleApproval[];
}

export interface TrustedRecoveryWitnessGovernanceSigner {
  keyId: string;
  publicKeyPem: string;
  active: boolean;
}

export interface RecoveryWitnessLifecycleGovernanceInput {
  authority: RecoveryAuthorityContract;
  registry: RecoveryWitnessRegistryPolicy;
  events: readonly RecoveryWitnessLifecycleEvent[];
  trustedSigners: readonly TrustedRecoveryWitnessGovernanceSigner[];
  expectedGeneration: number;
  expectedHeadHash: string;
  minimumApprovals: number;
  now: string;
}

export interface RecoveryWitnessLifecycleGovernanceDecision {
  status: 'ACCEPTED' | 'REJECTED';
  authorityId: string;
  generation: number;
  headHash: string;
  registry: RecoveryWitnessRegistryPolicy | null;
  acceptedEventIds: string[];
  errors: string[];
  automaticMutationAllowed: false;
  replayAllowed: false;
  deletionAllowed: false;
  releaseAllowed: false;
}

function canonicalEvent(event: RecoveryWitnessLifecycleEvent): string {
  return JSON.stringify({
    action: event.action,
    authorityId: event.authorityId,
    eventId: event.eventId,
    generation: event.generation,
    nextWitness: event.nextWitness ? {
      active: event.nextWitness.active,
      authorityId: event.nextWitness.authorityId,
      keyId: event.nextWitness.keyId,
      publicKeyFingerprint: recoveryWitnessPublicKeyFingerprint(event.nextWitness.publicKeyPem),
      witnessId: event.nextWitness.witnessId,
    } : null,
    occurredAt: new Date(event.occurredAt).toISOString(),
    previousEventHash: event.previousEventHash.toLowerCase(),
    previousKeyFingerprint: event.previousKeyFingerprint?.toLowerCase() ?? null,
    reasonCode: event.reasonCode,
    version: 1,
    witnessId: event.witnessId,
  });
}

export function signableRecoveryWitnessLifecycleEvent(event: RecoveryWitnessLifecycleEvent): string {
  return EVENT_DOMAIN + canonicalEvent(event);
}

export function hashRecoveryWitnessLifecycleEvent(event: RecoveryWitnessLifecycleEvent): string {
  const approvals = [...event.approvals].map((approval) => ({
    signerKeyId: approval.signerKeyId,
    signatureBase64: approval.signatureBase64,
  })).sort((a, b) => a.signerKeyId.localeCompare(b.signerKeyId));
  return createHash('sha256').update(EVENT_HASH_DOMAIN)
    .update(JSON.stringify({ event: canonicalEvent(event), approvals })).digest('hex');
}

function reject(input: RecoveryWitnessLifecycleGovernanceInput, errors: string[], generation = input?.expectedGeneration ?? 0,
  headHash = input?.expectedHeadHash ?? '0'.repeat(64)): RecoveryWitnessLifecycleGovernanceDecision {
  return { status: 'REJECTED', authorityId: input?.authority?.authorityId ?? '', generation, headHash,
    registry: null, acceptedEventIds: [], errors: [...new Set(errors)], automaticMutationAllowed: false,
    replayAllowed: false, deletionAllowed: false, releaseAllowed: false };
}

/** Pure, fail-closed verifier for quorum-approved witness lifecycle events. It returns a proposed registry projection only. */
export function evaluateRecoveryWitnessLifecycleGovernance(
  input: RecoveryWitnessLifecycleGovernanceInput,
): RecoveryWitnessLifecycleGovernanceDecision {
  const errors: string[] = [];
  if (!input?.authority?.active || input.authority.contractVersion !== 1) errors.push('authority_inactive_or_invalid');
  if (input?.registry?.authorityId !== input?.authority?.authorityId) errors.push('registry_authority_mismatch');
  if (!Number.isFinite(Date.parse(input?.registry?.evaluatedAt ?? ''))) errors.push('registry_evaluation_timestamp_invalid');
  if (!Number.isSafeInteger(input?.expectedGeneration) || input.expectedGeneration < 0
    || !HASH.test(input?.expectedHeadHash ?? '') || !Number.isSafeInteger(input?.minimumApprovals)
    || input.minimumApprovals < 2 || input.minimumApprovals > 16 || !Number.isFinite(Date.parse(input?.now ?? '')))
    errors.push('lifecycle_policy_invalid');
  if (!Array.isArray(input?.events) || input.events.length < 1 || input.events.length > MAX_EVENTS)
    errors.push('lifecycle_event_count_invalid');
  if (!Array.isArray(input?.trustedSigners) || input.trustedSigners.length > 64) errors.push('governance_signer_set_invalid');
  if (errors.length) return reject(input, errors);

  const trusted = new Map<string, TrustedRecoveryWitnessGovernanceSigner>();
  for (const signer of input.trustedSigners) {
    if (!signer?.keyId?.trim() || !signer.active || !input.authority.allowedSignerKeyIds.includes(signer.keyId)
      || trusted.has(signer.keyId)) return reject(input, ['governance_signer_inactive_duplicate_or_unauthorized']);
    try {
      const key = createPublicKey(signer.publicKeyPem);
      if (key.asymmetricKeyType !== 'ed25519') return reject(input, ['governance_signer_key_must_be_ed25519']);
    } catch { return reject(input, ['governance_signer_public_key_invalid']); }
    trusted.set(signer.keyId, signer);
  }

  const entries = new Map<string, RecoveryWitnessRegistryEntry>();
  for (const entry of input.registry.entries) {
    if (!entry?.witness?.witnessId || entries.has(entry.witness.witnessId))
      return reject(input, ['registry_witness_identity_invalid_or_duplicate']);
    entries.set(entry.witness.witnessId, { ...entry, witness: { ...entry.witness } });
  }

  let generation = input.expectedGeneration;
  let headHash = input.expectedHeadHash.toLowerCase();
  let previousTime = Date.parse(input.registry.evaluatedAt);
  const acceptedEventIds: string[] = [];
  const eventIds = new Set<string>();
  const now = Date.parse(input.now);

  for (let index = 0; index < input.events.length; index += 1) {
    const event = input.events[index];
    if (!event || event.version !== 1 || !UUID.test(event.eventId ?? '') || eventIds.has(event.eventId)
      || event.authorityId !== input.authority.authorityId || !Number.isSafeInteger(event.generation)
      || event.generation !== generation + 1 || !HASH.test(event.previousEventHash ?? '')
      || event.previousEventHash.toLowerCase() !== headHash || !event.witnessId?.trim()
      || !['REGISTER', 'SUSPEND', 'REINSTATE', 'ROTATE_KEY', 'REVOKE'].includes(event.action)
      || !Number.isFinite(Date.parse(event.occurredAt ?? '')) || Date.parse(event.occurredAt) > now
      || Date.parse(event.occurredAt) < previousTime || !/^[a-z0-9][a-z0-9._-]{1,159}$/i.test(event.reasonCode ?? '')
      || event.reasonCode.length > MAX_REASON_LENGTH || !Array.isArray(event.approvals))
      return reject(input, [`event_${index}_structure_chain_or_time_invalid`], generation, headHash);
    eventIds.add(event.eventId);

    const approvalIds = new Set<string>();
    const approvalKeys = new Set<string>();
    for (const approval of event.approvals) {
      const signer = trusted.get(approval?.signerKeyId);
      if (!signer || approvalIds.has(approval.signerKeyId))
        return reject(input, [`event_${index}_approval_signer_invalid_or_duplicate`], generation, headHash);
      approvalIds.add(approval.signerKeyId);
      try {
        const signature = Buffer.from(approval.signatureBase64, 'base64');
        if (signature.length !== 64 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(approval.signatureBase64)
          || !verifySignature(null, Buffer.from(signableRecoveryWitnessLifecycleEvent(event)),
            createPublicKey(signer.publicKeyPem), signature))
          return reject(input, [`event_${index}_approval_signature_invalid`], generation, headHash);
        const fingerprint = recoveryWitnessPublicKeyFingerprint(signer.publicKeyPem);
        if (approvalKeys.has(fingerprint)) return reject(input, [`event_${index}_approval_keys_not_independent`], generation, headHash);
        approvalKeys.add(fingerprint);
      } catch { return reject(input, [`event_${index}_approval_signature_invalid`], generation, headHash); }
    }
    if (approvalIds.size < input.minimumApprovals)
      return reject(input, [`event_${index}_approval_quorum_not_met`], generation, headHash);

    const current = entries.get(event.witnessId);
    const eventTime = Date.parse(event.occurredAt);
    if (event.action === 'REGISTER') {
      if (current || !event.nextWitness || event.nextWitness.witnessId !== event.witnessId
        || event.nextWitness.authorityId !== input.authority.authorityId || !event.nextWitness.active
        || !input.authority.allowedWitnessIds.includes(event.witnessId) || event.previousKeyFingerprint !== null)
        return reject(input, [`event_${index}_registration_transition_invalid`], generation, headHash);
      try { recoveryWitnessPublicKeyFingerprint(event.nextWitness.publicKeyPem); }
      catch { return reject(input, [`event_${index}_registration_key_invalid`], generation, headHash); }
      entries.set(event.witnessId, { witness: { ...event.nextWitness }, status: 'ACTIVE',
        registeredAt: new Date(eventTime).toISOString(), expiresAt: null, revokedAt: null });
    } else {
      if (!current) return reject(input, [`event_${index}_witness_not_registered`], generation, headHash);
      let currentFingerprint: string;
      try { currentFingerprint = recoveryWitnessPublicKeyFingerprint(current.witness.publicKeyPem); }
      catch { return reject(input, [`event_${index}_current_key_invalid`], generation, headHash); }
      if (event.previousKeyFingerprint?.toLowerCase() !== currentFingerprint)
        return reject(input, [`event_${index}_prior_key_binding_invalid`], generation, headHash);
      if (event.action === 'ROTATE_KEY') {
        const next = event.nextWitness;
        if (current.status === 'REVOKED' || !next || next.witnessId !== event.witnessId
          || next.authorityId !== input.authority.authorityId || !next.active || next.keyId === current.witness.keyId)
          return reject(input, [`event_${index}_rotation_transition_invalid`], generation, headHash);
        try {
          const nextFingerprint = recoveryWitnessPublicKeyFingerprint(next.publicKeyPem);
          if (nextFingerprint === currentFingerprint) return reject(input, [`event_${index}_rotation_key_unchanged`], generation, headHash);
        } catch { return reject(input, [`event_${index}_rotation_key_invalid`], generation, headHash); }
        entries.set(event.witnessId, { ...current, witness: { ...next, active: current.status === 'ACTIVE' } });
      } else if (event.nextWitness !== null) {
        return reject(input, [`event_${index}_unexpected_next_witness`], generation, headHash);
      } else if (event.action === 'SUSPEND') {
        if (current.status !== 'ACTIVE') return reject(input, [`event_${index}_suspend_transition_invalid`], generation, headHash);
        entries.set(event.witnessId, { ...current, status: 'SUSPENDED', witness: { ...current.witness, active: false } });
      } else if (event.action === 'REINSTATE') {
        if (current.status !== 'SUSPENDED' || (current.expiresAt !== null && Date.parse(current.expiresAt) <= eventTime))
          return reject(input, [`event_${index}_reinstate_transition_invalid`], generation, headHash);
        entries.set(event.witnessId, { ...current, status: 'ACTIVE', witness: { ...current.witness, active: true } });
      } else if (event.action === 'REVOKE') {
        if (current.status === 'REVOKED') return reject(input, [`event_${index}_revoke_transition_invalid`], generation, headHash);
        entries.set(event.witnessId, { ...current, status: 'REVOKED', revokedAt: new Date(eventTime).toISOString(),
          witness: { ...current.witness, active: false } });
      } else return reject(input, [`event_${index}_transition_unsupported`], generation, headHash);
    }
    const observedKeyIds = new Set<string>();
    const observedFingerprints = new Set<string>();
    try {
      for (const entry of entries.values()) {
        const keyId = entry.witness.keyId;
        const fingerprint = recoveryWitnessPublicKeyFingerprint(entry.witness.publicKeyPem);
        if (observedKeyIds.has(keyId) || observedFingerprints.has(fingerprint))
          return reject(input, [`event_${index}_duplicate_registry_key_identity`], generation, headHash);
        observedKeyIds.add(keyId);
        observedFingerprints.add(fingerprint);
      }
    } catch { return reject(input, [`event_${index}_registry_key_invalid`], generation, headHash); }
    generation = event.generation;
    headHash = hashRecoveryWitnessLifecycleEvent(event);
    previousTime = eventTime;
    acceptedEventIds.push(event.eventId);
  }

  return { status: 'ACCEPTED', authorityId: input.authority.authorityId, generation, headHash,
    registry: { authorityId: input.authority.authorityId, evaluatedAt: new Date(now).toISOString(),
      entries: [...entries.values()].sort((a, b) => a.witness.witnessId.localeCompare(b.witness.witnessId)) },
    acceptedEventIds, errors: [], automaticMutationAllowed: false, replayAllowed: false,
    deletionAllowed: false, releaseAllowed: false };
}