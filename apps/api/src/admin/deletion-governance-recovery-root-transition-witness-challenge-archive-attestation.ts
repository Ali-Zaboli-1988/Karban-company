import {
  createHash,
  createPrivateKey,
  createPublicKey,
  sign,
  verify,
} from 'node:crypto';

const BODY_DOMAIN =
  'KARBANCO:RECOVERY-ROOT-TRANSITION-WITNESS-CHALLENGE-ARCHIVE-ATTESTATION:V1\\n';
const HASH_DOMAIN =
  'KARBANCO:RECOVERY-ROOT-TRANSITION-WITNESS-CHALLENGE-ARCHIVE-ATTESTATION-HASH:V1\\n';
const ZERO = '0'.repeat(64);
const HASH = /^[a-f0-9]{64}$/;
const ID = /^[A-Za-z0-9._:-]{1,128}$/;
const BASE64_SIGNATURE =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const MAX_TTL_MS = 5 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = 30 * 1000;
const MAX_WITNESSES = 32;

export interface RecoveryRootTransitionWitnessChallengeArchiveAttestationStatement {
  version: 1;
  authorityId: string;
  archiveGeneration: number;
  previousArchiveHash: string;
  archiveHash: string;
  witnessGeneration: number;
  witnessHash: string;
  rootTransitionGeneration: number;
  rootTransitionHash: string;
  challengeNonce: string;
  issuedAt: string;
  expiresAt: string;
}

export interface RecoveryRootTransitionWitnessChallengeArchiveAttestationSignature {
  witnessId: string;
  keyId: string;
  signatureBase64: string;
}

export interface SignedRecoveryRootTransitionWitnessChallengeArchiveAttestation extends RecoveryRootTransitionWitnessChallengeArchiveAttestationStatement {
  attestations: RecoveryRootTransitionWitnessChallengeArchiveAttestationSignature[];
  attestationHash: string;
}

export interface TrustedRecoveryRootTransitionWitnessArchiveAttestor {
  witnessId: string;
  authorityId: string;
  keyId: string;
  publicKeyPem: string;
  active: boolean;
  validFrom: string;
  validUntil: string | null;
}

export interface VerifyRecoveryRootTransitionWitnessChallengeArchiveAttestationInput {
  attestation: SignedRecoveryRootTransitionWitnessChallengeArchiveAttestation;
  authorityId: string;
  trustedWitnesses: TrustedRecoveryRootTransitionWitnessArchiveAttestor[];
  minimumApprovals: number;
  expectedArchiveGeneration: number;
  expectedPreviousArchiveHash: string;
  expectedArchiveHash: string;
  expectedWitnessGeneration: number;
  expectedWitnessHash: string;
  expectedRootTransitionGeneration: number;
  expectedRootTransitionHash: string;
  expectedChallengeNonce: string;
  now: string;
}

export interface RecoveryRootTransitionWitnessChallengeArchiveAttestationDecision {
  status: 'VERIFIED' | 'REJECTED';
  attestationHash: string | null;
  archiveGeneration: number;
  archiveHash: string | null;
  verifiedWitnessIds: string[];
  errors: string[];
  automaticMutationAllowed: false;
  replayAllowed: false;
  sourceDeletionAllowed: false;
  sourceCompactionAllowed: false;
}

function canonicalStatement(
  statement: RecoveryRootTransitionWitnessChallengeArchiveAttestationStatement,
): string {
  return JSON.stringify({
    version: 1,
    authorityId: statement.authorityId,
    archiveGeneration: statement.archiveGeneration,
    previousArchiveHash: statement.previousArchiveHash,
    archiveHash: statement.archiveHash,
    witnessGeneration: statement.witnessGeneration,
    witnessHash: statement.witnessHash,
    rootTransitionGeneration: statement.rootTransitionGeneration,
    rootTransitionHash: statement.rootTransitionHash,
    challengeNonce: statement.challengeNonce,
    issuedAt: new Date(statement.issuedAt).toISOString(),
    expiresAt: new Date(statement.expiresAt).toISOString(),
  });
}

export function signableRecoveryRootTransitionWitnessChallengeArchiveAttestation(
  statement: RecoveryRootTransitionWitnessChallengeArchiveAttestationStatement,
): string {
  return BODY_DOMAIN + canonicalStatement(statement);
}

function canonicalAttestations(
  attestations: RecoveryRootTransitionWitnessChallengeArchiveAttestationSignature[],
): RecoveryRootTransitionWitnessChallengeArchiveAttestationSignature[] {
  return [...attestations]
    .map((attestation) => ({
      witnessId: attestation.witnessId,
      keyId: attestation.keyId,
      signatureBase64: attestation.signatureBase64,
    }))
    .sort((a, b) => a.witnessId.localeCompare(b.witnessId));
}

export function hashRecoveryRootTransitionWitnessChallengeArchiveAttestation(
  attestation: SignedRecoveryRootTransitionWitnessChallengeArchiveAttestation,
): string {
  return createHash('sha256')
    .update(HASH_DOMAIN)
    .update(canonicalStatement(attestation))
    .update(JSON.stringify(canonicalAttestations(attestation.attestations)))
    .digest('hex');
}

export function signRecoveryRootTransitionWitnessChallengeArchiveAttestation(input: {
  statement: RecoveryRootTransitionWitnessChallengeArchiveAttestationStatement;
  witnessId: string;
  keyId: string;
  privateKeyPem: string;
}): RecoveryRootTransitionWitnessChallengeArchiveAttestationSignature {
  if (!ID.test(input.witnessId) || !ID.test(input.keyId))
    throw new Error('archive_attestation_witness_identity_invalid');
  const key = createPrivateKey(input.privateKeyPem);
  if (key.asymmetricKeyType !== 'ed25519')
    throw new Error('archive_attestation_key_must_be_ed25519');
  return {
    witnessId: input.witnessId,
    keyId: input.keyId,
    signatureBase64: sign(
      null,
      Buffer.from(
        signableRecoveryRootTransitionWitnessChallengeArchiveAttestation(
          input.statement,
        ),
      ),
      key,
    ).toString('base64'),
  };
}

export function verifyRecoveryRootTransitionWitnessChallengeArchiveAttestation(
  input: VerifyRecoveryRootTransitionWitnessChallengeArchiveAttestationInput,
): RecoveryRootTransitionWitnessChallengeArchiveAttestationDecision {
  const errors: string[] = [];
  const attestation = input?.attestation;
  const now = Date.parse(input?.now ?? '');
  const issuedAt = Date.parse(attestation?.issuedAt ?? '');
  const expiresAt = Date.parse(attestation?.expiresAt ?? '');
  const verifiedWitnessIds: string[] = [];

  if (
    attestation?.version !== 1 ||
    !ID.test(input?.authorityId ?? '') ||
    attestation.authorityId !== input.authorityId
  )
    errors.push('archive_attestation_authority_or_version_invalid');

  if (
    !Number.isSafeInteger(input?.expectedArchiveGeneration) ||
    input.expectedArchiveGeneration < 0 ||
    !Number.isSafeInteger(input.expectedArchiveGeneration + 1) ||
    !HASH.test(input?.expectedPreviousArchiveHash ?? '') ||
    !HASH.test(input?.expectedArchiveHash ?? '') ||
    input.expectedArchiveHash === ZERO ||
    attestation?.archiveGeneration !== input.expectedArchiveGeneration + 1 ||
    attestation.previousArchiveHash !== input.expectedPreviousArchiveHash ||
    attestation.archiveHash !== input.expectedArchiveHash ||
    (input.expectedArchiveGeneration === 0 &&
      input.expectedPreviousArchiveHash !== ZERO) ||
    (input.expectedArchiveGeneration > 0 &&
      input.expectedPreviousArchiveHash === ZERO)
  )
    errors.push('archive_attestation_archive_pin_mismatch');

  if (
    !Number.isSafeInteger(input?.expectedWitnessGeneration) ||
    input.expectedWitnessGeneration < 0 ||
    !HASH.test(input?.expectedWitnessHash ?? '') ||
    attestation?.witnessGeneration !== input.expectedWitnessGeneration ||
    attestation.witnessHash !== input.expectedWitnessHash ||
    (input.expectedWitnessGeneration === 0 &&
      input.expectedWitnessHash !== ZERO)
  )
    errors.push('archive_attestation_witness_pin_mismatch');

  if (
    !Number.isSafeInteger(input?.expectedRootTransitionGeneration) ||
    input.expectedRootTransitionGeneration < 0 ||
    !HASH.test(input?.expectedRootTransitionHash ?? '') ||
    attestation?.rootTransitionGeneration !==
      input.expectedRootTransitionGeneration ||
    attestation.rootTransitionHash !== input.expectedRootTransitionHash ||
    (input.expectedRootTransitionGeneration === 0 &&
      input.expectedRootTransitionHash !== ZERO)
  )
    errors.push('archive_attestation_root_transition_pin_mismatch');

  if (
    !HASH.test(input?.expectedChallengeNonce ?? '') ||
    attestation?.challengeNonce !== input.expectedChallengeNonce
  )
    errors.push('archive_attestation_challenge_mismatch');

  if (
    !Number.isFinite(now) ||
    !Number.isFinite(issuedAt) ||
    !Number.isFinite(expiresAt) ||
    issuedAt > now + MAX_CLOCK_SKEW_MS ||
    expiresAt <= now ||
    expiresAt <= issuedAt ||
    expiresAt - issuedAt > MAX_TTL_MS
  )
    errors.push('archive_attestation_time_window_invalid');

  if (
    !Array.isArray(attestation?.attestations) ||
    attestation.attestations.length < 1 ||
    attestation.attestations.length > MAX_WITNESSES
  )
    errors.push('archive_attestation_signature_count_invalid');

  if (
    !Number.isSafeInteger(input?.minimumApprovals) ||
    input.minimumApprovals < 1 ||
    input.minimumApprovals > MAX_WITNESSES ||
    input.minimumApprovals > (input?.trustedWitnesses?.length ?? 0)
  )
    errors.push('archive_attestation_quorum_policy_invalid');

  if (
    !Array.isArray(input?.trustedWitnesses) ||
    input.trustedWitnesses.length < 1 ||
    input.trustedWitnesses.length > MAX_WITNESSES
  )
    errors.push('archive_attestation_trusted_roster_size_invalid');

  const trustedById = new Map<
    string,
    TrustedRecoveryRootTransitionWitnessArchiveAttestor
  >();
  const trustedKeyIds = new Set<string>();
  const trustedPublicKeyFingerprints = new Set<string>();
  const trustedWitnesses = Array.isArray(input?.trustedWitnesses)
    ? input.trustedWitnesses.slice(0, MAX_WITNESSES)
    : [];
  for (const witness of trustedWitnesses) {
    if (
      !witness ||
      !ID.test(witness.witnessId) ||
      !ID.test(witness.keyId) ||
      witness.authorityId !== input.authorityId ||
      trustedById.has(witness.witnessId) ||
      trustedKeyIds.has(witness.keyId)
    ) {
      errors.push('archive_attestation_trust_roster_invalid');
      continue;
    }
    try {
      const publicKey = createPublicKey(witness.publicKeyPem);
      const fingerprint = createHash('sha256')
        .update(publicKey.export({ type: 'spki', format: 'der' }))
        .digest('hex');
      if (
        publicKey.asymmetricKeyType !== 'ed25519' ||
        trustedPublicKeyFingerprints.has(fingerprint)
      ) {
        errors.push('archive_attestation_trust_roster_invalid');
        continue;
      }
      trustedPublicKeyFingerprints.add(fingerprint);
      trustedKeyIds.add(witness.keyId);
      trustedById.set(witness.witnessId, witness);
    } catch {
      errors.push('archive_attestation_trust_roster_invalid');
    }
  }

  const seen = new Set<string>();
  const signatures = Array.isArray(attestation?.attestations)
    ? attestation.attestations.slice(0, MAX_WITNESSES)
    : [];
  for (const signature of signatures) {
    if (
      !signature ||
      !ID.test(signature.witnessId) ||
      !ID.test(signature.keyId) ||
      seen.has(signature.witnessId)
    ) {
      errors.push('archive_attestation_signature_identity_invalid');
      continue;
    }
    seen.add(signature.witnessId);
    const trusted = trustedById.get(signature.witnessId);
    if (!trusted?.active || trusted.keyId !== signature.keyId) {
      errors.push(
        `archive_attestation_untrusted_witness:${signature.witnessId}`,
      );
      continue;
    }
    const validFrom = Date.parse(trusted.validFrom);
    const validUntil =
      trusted.validUntil === null
        ? Number.POSITIVE_INFINITY
        : Date.parse(trusted.validUntil);
    if (
      !Number.isFinite(validFrom) ||
      !(
        Number.isFinite(validUntil) || validUntil === Number.POSITIVE_INFINITY
      ) ||
      issuedAt < validFrom ||
      issuedAt >= validUntil
    ) {
      errors.push(
        `archive_attestation_witness_outside_validity:${signature.witnessId}`,
      );
      continue;
    }
    try {
      const publicKey = createPublicKey(trusted.publicKeyPem);
      const decoded = Buffer.from(signature.signatureBase64, 'base64');
      if (
        !BASE64_SIGNATURE.test(signature.signatureBase64) ||
        decoded.toString('base64') !== signature.signatureBase64 ||
        publicKey.asymmetricKeyType !== 'ed25519' ||
        decoded.length !== 64 ||
        !verify(
          null,
          Buffer.from(
            signableRecoveryRootTransitionWitnessChallengeArchiveAttestation(
              attestation,
            ),
          ),
          publicKey,
          decoded,
        )
      ) {
        errors.push(
          `archive_attestation_signature_invalid:${signature.witnessId}`,
        );
        continue;
      }
      verifiedWitnessIds.push(signature.witnessId);
    } catch {
      errors.push(
        `archive_attestation_signature_invalid:${signature.witnessId}`,
      );
    }
  }

  if (
    verifiedWitnessIds.length <
    (Number.isSafeInteger(input?.minimumApprovals)
      ? input.minimumApprovals
      : MAX_WITNESSES + 1)
  )
    errors.push('archive_attestation_quorum_not_met');

  let attestationHash: string | null = null;
  try {
    if (
      Array.isArray(attestation?.attestations) &&
      attestation.attestations.length >= 1 &&
      attestation.attestations.length <= MAX_WITNESSES
    ) {
      const computed =
        hashRecoveryRootTransitionWitnessChallengeArchiveAttestation(
          attestation,
        );
      if (
        !HASH.test(attestation?.attestationHash ?? '') ||
        attestation.attestationHash !== computed
      )
        errors.push('archive_attestation_hash_mismatch');
      else attestationHash = computed;
    }
  } catch {
    errors.push('archive_attestation_canonicalization_failed');
  }

  const finalErrors = [...new Set(errors)].sort();
  const accepted = finalErrors.length === 0;
  return {
    status: accepted ? 'VERIFIED' : 'REJECTED',
    attestationHash: accepted ? attestationHash : null,
    archiveGeneration: Number.isSafeInteger(attestation?.archiveGeneration)
      ? attestation.archiveGeneration
      : 0,
    archiveHash: accepted ? attestation.archiveHash : null,
    verifiedWitnessIds: accepted ? verifiedWitnessIds.sort() : [],
    errors: finalErrors,
    automaticMutationAllowed: false,
    replayAllowed: false,
    sourceDeletionAllowed: false,
    sourceCompactionAllowed: false,
  };
}
