import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';

const BODY_DOMAIN = 'KARBANCO:RECOVERY-ROOT-TRANSITION-WITNESS:V1\\n';
const HASH_DOMAIN = 'KARBANCO:RECOVERY-ROOT-TRANSITION-WITNESS-HASH:V1\\n';
const ZERO = '0'.repeat(64);
const HASH = /^[a-f0-9]{64}$/;
const KEY_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const WITNESS_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const BASE64_SIGNATURE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const MAX_TTL_MS = 5 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = 30 * 1000;
const MAX_WITNESSES = 32;

export interface RecoveryRootTransitionWitnessStatement {
  version: 1;
  authorityId: string;
  witnessGeneration: number;
  previousWitnessHash: string;
  rootTransitionGeneration: number;
  rootTransitionHash: string;
  challengeNonce: string;
  issuedAt: string;
  expiresAt: string;
}

export interface RecoveryRootTransitionWitnessAttestation {
  witnessId: string;
  keyId: string;
  signatureBase64: string;
}

export interface SignedRecoveryRootTransitionWitnessCheckpoint extends RecoveryRootTransitionWitnessStatement {
  attestations: RecoveryRootTransitionWitnessAttestation[];
  checkpointHash: string;
}

export interface TrustedRecoveryRootTransitionWitness {
  witnessId: string;
  authorityId: string;
  keyId: string;
  publicKeyPem: string;
  active: boolean;
  validFrom: string;
  validUntil: string | null;
}

export interface VerifyRecoveryRootTransitionWitnessCheckpointInput {
  checkpoint: SignedRecoveryRootTransitionWitnessCheckpoint;
  authorityId: string;
  trustedWitnesses: TrustedRecoveryRootTransitionWitness[];
  minimumApprovals: number;
  expectedWitnessGeneration: number;
  expectedPreviousWitnessHash: string;
  expectedRootTransitionGeneration: number;
  expectedRootTransitionHash: string;
  expectedChallengeNonce: string;
  now: string;
}

export interface RecoveryRootTransitionWitnessDecision {
  status: 'VERIFIED' | 'REJECTED';
  checkpointHash: string | null;
  witnessGeneration: number;
  rootTransitionGeneration: number;
  verifiedWitnessIds: string[];
  errors: string[];
  automaticMutationAllowed: false;
  replayAllowed: false;
  deletionAllowed: false;
  releaseAllowed: false;
}

function canonicalStatement(statement: RecoveryRootTransitionWitnessStatement): string {
  return JSON.stringify({
    version: 1,
    authorityId: statement.authorityId,
    witnessGeneration: statement.witnessGeneration,
    previousWitnessHash: statement.previousWitnessHash,
    rootTransitionGeneration: statement.rootTransitionGeneration,
    rootTransitionHash: statement.rootTransitionHash,
    challengeNonce: statement.challengeNonce,
    issuedAt: new Date(statement.issuedAt).toISOString(),
    expiresAt: new Date(statement.expiresAt).toISOString(),
  });
}

export function signableRecoveryRootTransitionWitnessStatement(statement: RecoveryRootTransitionWitnessStatement): string {
  return BODY_DOMAIN + canonicalStatement(statement);
}

function canonicalAttestations(attestations: RecoveryRootTransitionWitnessAttestation[]): RecoveryRootTransitionWitnessAttestation[] {
  return [...attestations]
    .map((attestation) => ({
      witnessId: attestation.witnessId,
      keyId: attestation.keyId,
      signatureBase64: attestation.signatureBase64,
    }))
    .sort((a, b) => a.witnessId.localeCompare(b.witnessId));
}

export function hashRecoveryRootTransitionWitnessCheckpoint(
  checkpoint: SignedRecoveryRootTransitionWitnessCheckpoint,
): string {
  return createHash('sha256').update(HASH_DOMAIN).update(canonicalStatement(checkpoint))
    .update(JSON.stringify(canonicalAttestations(checkpoint.attestations))).digest('hex');
}

export function signRecoveryRootTransitionWitnessAttestation(input: {
  statement: RecoveryRootTransitionWitnessStatement;
  witnessId: string;
  keyId: string;
  privateKeyPem: string;
}): RecoveryRootTransitionWitnessAttestation {
  if (!WITNESS_ID.test(input.witnessId) || !KEY_ID.test(input.keyId))
    throw new Error('recovery_root_transition_witness_identity_invalid');
  const key = createPrivateKey(input.privateKeyPem);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('recovery_root_transition_witness_key_must_be_ed25519');
  return {
    witnessId: input.witnessId,
    keyId: input.keyId,
    signatureBase64: sign(null, Buffer.from(signableRecoveryRootTransitionWitnessStatement(input.statement)), key).toString('base64'),
  };
}

export function verifyRecoveryRootTransitionWitnessCheckpoint(
  input: VerifyRecoveryRootTransitionWitnessCheckpointInput,
): RecoveryRootTransitionWitnessDecision {
  const errors: string[] = [];
  const checkpoint = input?.checkpoint;
  const now = Date.parse(input?.now ?? '');
  const issuedAt = Date.parse(checkpoint?.issuedAt ?? '');
  const expiresAt = Date.parse(checkpoint?.expiresAt ?? '');
  const nonce = input?.expectedChallengeNonce ?? '';
  const verifiedWitnessIds: string[] = [];

  if (checkpoint?.version !== 1 || !input?.authorityId || checkpoint.authorityId !== input.authorityId)
    errors.push('witness_checkpoint_authority_or_version_invalid');
  if (!Number.isSafeInteger(input?.expectedWitnessGeneration) || input.expectedWitnessGeneration < 0
    || !HASH.test(input?.expectedPreviousWitnessHash ?? '')
    || checkpoint?.witnessGeneration !== input.expectedWitnessGeneration + 1
    || checkpoint.previousWitnessHash !== input.expectedPreviousWitnessHash
    || (input.expectedWitnessGeneration === 0 && input.expectedPreviousWitnessHash !== ZERO))
    errors.push('witness_checkpoint_generation_or_parent_invalid');
  if (!Number.isSafeInteger(input?.expectedRootTransitionGeneration) || input.expectedRootTransitionGeneration < 0
    || !HASH.test(input?.expectedRootTransitionHash ?? '')
    || checkpoint?.rootTransitionGeneration !== input.expectedRootTransitionGeneration
    || checkpoint.rootTransitionHash !== input.expectedRootTransitionHash
    || (input.expectedRootTransitionGeneration === 0 && input.expectedRootTransitionHash !== ZERO))
    errors.push('witness_checkpoint_root_transition_pin_mismatch');
  if (!HASH.test(nonce) || checkpoint?.challengeNonce !== nonce)
    errors.push('witness_checkpoint_challenge_mismatch');
  if (!Number.isFinite(now) || !Number.isFinite(issuedAt) || !Number.isFinite(expiresAt)
    || issuedAt > now + MAX_CLOCK_SKEW_MS || expiresAt <= now || expiresAt <= issuedAt
    || expiresAt - issuedAt > MAX_TTL_MS)
    errors.push('witness_checkpoint_time_window_invalid');
  if (!Array.isArray(checkpoint?.attestations) || checkpoint.attestations.length > MAX_WITNESSES)
    errors.push('witness_checkpoint_attestation_count_invalid');
  if (!Number.isSafeInteger(input?.minimumApprovals) || input.minimumApprovals < 1
    || input.minimumApprovals > MAX_WITNESSES || input.minimumApprovals > (input?.trustedWitnesses?.length ?? 0))
    errors.push('witness_checkpoint_quorum_policy_invalid');

  if (!Array.isArray(input?.trustedWitnesses) || input.trustedWitnesses.length > MAX_WITNESSES)
    errors.push('witness_checkpoint_trusted_roster_size_invalid');
  const trustedById = new Map<string, TrustedRecoveryRootTransitionWitness>();
  const trustedWitnesses = Array.isArray(input?.trustedWitnesses) ? input.trustedWitnesses.slice(0, MAX_WITNESSES) : [];
  for (const witness of trustedWitnesses) {
    if (!witness || !WITNESS_ID.test(witness.witnessId) || !KEY_ID.test(witness.keyId)
      || witness.authorityId !== input.authorityId || trustedById.has(witness.witnessId)) {
      errors.push('witness_checkpoint_trust_roster_invalid');
      continue;
    }
    trustedById.set(witness.witnessId, witness);
  }

  const seen = new Set<string>();
  const attestations = Array.isArray(checkpoint?.attestations) ? checkpoint.attestations.slice(0, MAX_WITNESSES) : [];
  for (const attestation of attestations) {
    if (!attestation || !WITNESS_ID.test(attestation.witnessId) || !KEY_ID.test(attestation.keyId)
      || seen.has(attestation.witnessId)) {
      errors.push('witness_checkpoint_attestation_identity_invalid');
      continue;
    }
    seen.add(attestation.witnessId);
    const trusted = trustedById.get(attestation.witnessId);
    if (!trusted?.active || trusted.keyId !== attestation.keyId) {
      errors.push(`witness_checkpoint_untrusted_witness:${attestation.witnessId}`);
      continue;
    }
    const validFrom = Date.parse(trusted.validFrom);
    const validUntil = trusted.validUntil === null ? Number.POSITIVE_INFINITY : Date.parse(trusted.validUntil);
    if (!Number.isFinite(validFrom) || !(Number.isFinite(validUntil) || validUntil === Number.POSITIVE_INFINITY)
      || issuedAt < validFrom || issuedAt >= validUntil) {
      errors.push(`witness_checkpoint_witness_outside_validity:${attestation.witnessId}`);
      continue;
    }
    try {
      const publicKey = createPublicKey(trusted.publicKeyPem);
      const signature = Buffer.from(attestation.signatureBase64, 'base64');
      if (!BASE64_SIGNATURE.test(attestation.signatureBase64) || publicKey.asymmetricKeyType !== 'ed25519' || signature.length !== 64
        || !verify(null, Buffer.from(signableRecoveryRootTransitionWitnessStatement(checkpoint)), publicKey, signature)) {
        errors.push(`witness_checkpoint_signature_invalid:${attestation.witnessId}`);
        continue;
      }
      verifiedWitnessIds.push(attestation.witnessId);
    } catch { errors.push(`witness_checkpoint_signature_invalid:${attestation.witnessId}`); }
  }
  if (verifiedWitnessIds.length < (Number.isSafeInteger(input?.minimumApprovals) ? input.minimumApprovals : MAX_WITNESSES + 1))
    errors.push('witness_checkpoint_quorum_not_met');

  let checkpointHash: string | null = null;
  try {
    if (Array.isArray(checkpoint?.attestations) && checkpoint.attestations.length <= MAX_WITNESSES) {
      const computed = hashRecoveryRootTransitionWitnessCheckpoint(checkpoint);
      if (!HASH.test(checkpoint?.checkpointHash ?? '') || checkpoint.checkpointHash !== computed)
        errors.push('witness_checkpoint_hash_mismatch');
      else checkpointHash = computed;
    }
  } catch { errors.push('witness_checkpoint_canonicalization_failed'); }

  const finalErrors = [...new Set(errors)].sort();
  const accepted = finalErrors.length === 0;
  return {
    status: accepted ? 'VERIFIED' : 'REJECTED',
    checkpointHash: accepted ? checkpointHash : null,
    witnessGeneration: Number.isSafeInteger(checkpoint?.witnessGeneration) ? checkpoint.witnessGeneration : 0,
    rootTransitionGeneration: Number.isSafeInteger(checkpoint?.rootTransitionGeneration) ? checkpoint.rootTransitionGeneration : 0,
    verifiedWitnessIds: accepted ? verifiedWitnessIds.sort() : [],
    errors: finalErrors,
    automaticMutationAllowed: false,
    replayAllowed: false,
    deletionAllowed: false,
    releaseAllowed: false,
  };
}

export const RECOVERY_ROOT_TRANSITION_WITNESS_GENESIS_HASH = ZERO;