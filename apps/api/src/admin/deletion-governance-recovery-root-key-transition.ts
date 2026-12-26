import { createHash, createPublicKey, verify } from 'node:crypto';
import type { KeyObject } from 'node:crypto';

const DOMAIN = 'KARBANCO:RECOVERY-GOVERNANCE-ROOT-KEY-TRANSITION:V1\\n';
const OLD_SIGNATURE_DOMAIN = `${DOMAIN}OLD-ROOT\\n`;
const NEW_PROOF_DOMAIN = `${DOMAIN}NEW-ROOT-PROOF\\n`;
const ZERO = '0'.repeat(64);
const HASH = /^[a-f0-9]{64}$/;
const KEY_ID = /^[a-zA-Z0-9._:-]{1,128}$/;
const MAX_TRANSITION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

/** Cross-signed root replacement. Both signatures cover every transition field. */
export interface SignedRecoveryGovernanceRootKeyTransition {
  version: 1;
  authorityId: string;
  generation: number;
  previousTransitionHash: string;
  oldRootKeyId: string;
  oldRootFingerprint: string;
  newRootKeyId: string;
  newRootPublicKeyPem: string;
  newRootFingerprint: string;
  issuedAt: string;
  notBefore: string;
  expiresAt: string;
  oldRootSignatureBase64: string;
  newRootProofBase64: string;
}

export interface VerifyRecoveryGovernanceRootKeyTransitionInput {
  transition: SignedRecoveryGovernanceRootKeyTransition;
  authorityId: string;
  pinnedCurrentRootKeyId: string;
  pinnedCurrentRootPublicKeyPem: string;
  expectedGeneration: number;
  expectedPreviousTransitionHash: string;
  now: string;
}

export interface RecoveryGovernanceRootKeyTransitionDecision {
  status: 'VERIFIED' | 'REJECTED';
  generation: number;
  transitionHash: string;
  currentRoot: { keyId: string; publicKeyPem: string; fingerprint: string } | null;
  retiredRoot: { keyId: string; fingerprint: string; validUntil: string } | null;
  errors: string[];
  automaticMutationAllowed: false;
  replayAllowed: false;
  deletionAllowed: false;
  releaseAllowed: false;
}

function publicKey(pem: string): KeyObject {
  const key = createPublicKey(pem);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('root_transition_key_must_be_ed25519');
  return key;
}

export function recoveryGovernanceRootKeyFingerprint(pem: string): string {
  return createHash('sha256').update(publicKey(pem).export({ type: 'spki', format: 'der' })).digest('hex');
}

function canonical(transition: SignedRecoveryGovernanceRootKeyTransition): string {
  return JSON.stringify({
    version: 1,
    authorityId: transition.authorityId,
    generation: transition.generation,
    previousTransitionHash: transition.previousTransitionHash,
    oldRootKeyId: transition.oldRootKeyId,
    oldRootFingerprint: transition.oldRootFingerprint,
    newRootKeyId: transition.newRootKeyId,
    newRootPublicKeyPem: transition.newRootPublicKeyPem,
    newRootFingerprint: transition.newRootFingerprint,
    issuedAt: new Date(transition.issuedAt).toISOString(),
    notBefore: new Date(transition.notBefore).toISOString(),
    expiresAt: new Date(transition.expiresAt).toISOString(),
  });
}

export function signableRecoveryGovernanceRootKeyTransition(transition: SignedRecoveryGovernanceRootKeyTransition): string {
  return DOMAIN + canonical(transition);
}

export function signableRecoveryGovernanceRootKeyTransitionOldRoot(transition: SignedRecoveryGovernanceRootKeyTransition): string {
  return OLD_SIGNATURE_DOMAIN + canonical(transition);
}

export function signableRecoveryGovernanceRootKeyTransitionNewRootProof(transition: SignedRecoveryGovernanceRootKeyTransition): string {
  return NEW_PROOF_DOMAIN + canonical(transition);
}

export function hashRecoveryGovernanceRootKeyTransition(transition: SignedRecoveryGovernanceRootKeyTransition): string {
  return createHash('sha256').update(DOMAIN).update(canonical(transition))
    .update(transition.oldRootSignatureBase64).update(transition.newRootProofBase64).digest('hex');
}

/**
 * Verifies exactly one cross-signed root transition against an independently pinned current root
 * and high-water generation/hash. The caller must persist that high-water mark outside the
 * replaceable root's control; this pure verifier never advances it.
 */
export function verifyRecoveryGovernanceRootKeyTransition(
  input: VerifyRecoveryGovernanceRootKeyTransitionInput,
): RecoveryGovernanceRootKeyTransitionDecision {
  const errors: string[] = [];
  const transition = input?.transition;
  const now = Date.parse(input?.now ?? '');
  const issuedAt = Date.parse(transition?.issuedAt ?? '');
  const notBefore = Date.parse(transition?.notBefore ?? '');
  const expiresAt = Date.parse(transition?.expiresAt ?? '');
  let oldKey: KeyObject | undefined;
  let newKey: KeyObject | undefined;
  let oldFingerprint = '';
  let newFingerprint = '';

  if (transition?.version !== 1 || !input?.authorityId || transition.authorityId !== input.authorityId)
    errors.push('root_transition_authority_or_version_invalid');
  if (!Number.isSafeInteger(input?.expectedGeneration) || input.expectedGeneration < 0
    || !HASH.test(input?.expectedPreviousTransitionHash ?? '')
    || transition?.generation !== input.expectedGeneration + 1
    || transition.previousTransitionHash !== input.expectedPreviousTransitionHash
    || (input.expectedGeneration === 0 && input.expectedPreviousTransitionHash !== ZERO))
    errors.push('root_transition_generation_or_parent_invalid');
  if (!KEY_ID.test(transition?.oldRootKeyId ?? '') || transition.oldRootKeyId !== input.pinnedCurrentRootKeyId
    || !KEY_ID.test(transition?.newRootKeyId ?? '') || transition.newRootKeyId === transition.oldRootKeyId
    || !input.pinnedCurrentRootPublicKeyPem)
    errors.push('root_transition_key_id_pin_invalid');
  try {
    oldKey = publicKey(input.pinnedCurrentRootPublicKeyPem);
    oldFingerprint = recoveryGovernanceRootKeyFingerprint(input.pinnedCurrentRootPublicKeyPem);
  } catch { errors.push('root_transition_old_key_invalid'); }
  try {
    newKey = publicKey(transition.newRootPublicKeyPem);
    newFingerprint = recoveryGovernanceRootKeyFingerprint(transition.newRootPublicKeyPem);
  } catch { errors.push('root_transition_new_key_invalid'); }
  if (!HASH.test(transition?.oldRootFingerprint ?? '') || transition.oldRootFingerprint !== oldFingerprint
    || !HASH.test(transition?.newRootFingerprint ?? '') || transition.newRootFingerprint !== newFingerprint
    || (oldFingerprint !== '' && oldFingerprint === newFingerprint))
    errors.push('root_transition_key_fingerprint_mismatch');
  if (!Number.isFinite(now) || !Number.isFinite(issuedAt) || !Number.isFinite(notBefore) || !Number.isFinite(expiresAt)
    || issuedAt > now + MAX_CLOCK_SKEW_MS || issuedAt > notBefore || notBefore > now + MAX_CLOCK_SKEW_MS
    || expiresAt <= now || expiresAt <= notBefore || expiresAt - issuedAt > MAX_TRANSITION_TTL_MS)
    errors.push('root_transition_time_window_invalid');

  let oldSignatureValid = false;
  try {
    const signature = Buffer.from(transition.oldRootSignatureBase64, 'base64');
    oldSignatureValid = signature.length === 64 && !!oldKey
      && verify(null, Buffer.from(signableRecoveryGovernanceRootKeyTransitionOldRoot(transition)), oldKey, signature);
  } catch { oldSignatureValid = false; }
  if (!oldSignatureValid) errors.push('root_transition_old_root_signature_invalid');

  let newProofValid = false;
  try {
    const proof = Buffer.from(transition.newRootProofBase64, 'base64');
    newProofValid = proof.length === 64 && !!newKey
      && verify(null, Buffer.from(signableRecoveryGovernanceRootKeyTransitionNewRootProof(transition)), newKey, proof);
  } catch { newProofValid = false; }
  if (!newProofValid) errors.push('root_transition_new_root_proof_invalid');

  let transitionHash = ZERO;
  try { transitionHash = hashRecoveryGovernanceRootKeyTransition(transition); }
  catch { errors.push('root_transition_canonicalization_failed'); }
  const finalErrors = [...new Set(errors)].sort();
  const accepted = finalErrors.length === 0;
  return {
    status: accepted ? 'VERIFIED' : 'REJECTED',
    generation: Number.isSafeInteger(transition?.generation) ? transition.generation : 0,
    transitionHash,
    currentRoot: accepted ? { keyId: transition.newRootKeyId, publicKeyPem: transition.newRootPublicKeyPem,
      fingerprint: newFingerprint } : null,
    // The old root remains valid for historical artifacts issued before this cut-over only.
    retiredRoot: accepted ? { keyId: transition.oldRootKeyId, fingerprint: oldFingerprint,
      validUntil: transition.notBefore } : null,
    errors: finalErrors,
    automaticMutationAllowed: false,
    replayAllowed: false,
    deletionAllowed: false,
    releaseAllowed: false,
  };
}

export interface VerifyRecoveryGovernanceRootKeyTransitionHistoryInput {
  authorityId: string;
  initialRootKeyId: string;
  initialRootPublicKeyPem: string;
  initialGeneration: number;
  initialTransitionHash: string;
  transitions: SignedRecoveryGovernanceRootKeyTransition[];
  expectedTerminalGeneration: number;
  expectedTerminalTransitionHash: string;
  now: string;
}

export interface RecoveryGovernanceRootKeyValidityInterval {
  keyId: string;
  publicKeyPem: string;
  fingerprint: string;
  validFrom: string | null;
  validUntil: string | null;
}

export interface RecoveryGovernanceRootKeyTransitionHistoryDecision {
  status: 'VERIFIED' | 'REJECTED';
  terminalGeneration: number;
  terminalTransitionHash: string;
  terminalRoot: { keyId: string; publicKeyPem: string; fingerprint: string } | null;
  historicalRootIntervals: RecoveryGovernanceRootKeyValidityInterval[];
  verifiedTransitions: number;
  errors: string[];
  automaticMutationAllowed: false;
  replayAllowed: false;
  deletionAllowed: false;
  releaseAllowed: false;
}

const MAX_ROOT_TRANSITIONS = 256;

/**
 * Verifies a complete, bounded root-rotation chain against a separately protected terminal
 * generation/hash. Each certificate is checked at its own cut-over instant so expired
 * certificates remain usable as historical chain evidence, while future cut-overs are rejected.
 * The returned intervals identify which root may verify artifacts at a given issuance time.
 */
export function verifyRecoveryGovernanceRootKeyTransitionHistory(
  input: VerifyRecoveryGovernanceRootKeyTransitionHistoryInput,
): RecoveryGovernanceRootKeyTransitionHistoryDecision {
  const errors: string[] = [];
  const intervals: RecoveryGovernanceRootKeyValidityInterval[] = [];
  const now = Date.parse(input?.now ?? '');
  let keyId = input?.initialRootKeyId ?? '';
  let publicKeyPem = input?.initialRootPublicKeyPem ?? '';
  let generation = input?.initialGeneration;
  let transitionHash = input?.initialTransitionHash ?? '';
  let verifiedTransitions = 0;

  if (!Number.isFinite(now)) errors.push('root_transition_history_evaluation_time_invalid');
  if (!KEY_ID.test(keyId) || !publicKeyPem) errors.push('root_transition_history_initial_root_invalid');
  if (!input?.authorityId || !Number.isSafeInteger(generation) || generation < 0 || !HASH.test(transitionHash)
    || (generation === 0 && transitionHash !== ZERO) || (generation > 0 && transitionHash === ZERO))
    errors.push('root_transition_history_initial_anchor_invalid');
  if (!Array.isArray(input?.transitions) || input.transitions.length > MAX_ROOT_TRANSITIONS)
    errors.push('root_transition_history_size_invalid');
  if (!Number.isSafeInteger(input?.expectedTerminalGeneration)
    || input.expectedTerminalGeneration < generation
    || !HASH.test(input?.expectedTerminalTransitionHash ?? ''))
    errors.push('root_transition_history_terminal_anchor_invalid');

  if (errors.length === 0) {
    try {
      intervals.push({ keyId, publicKeyPem, fingerprint: recoveryGovernanceRootKeyFingerprint(publicKeyPem),
        validFrom: null, validUntil: null });
    } catch { errors.push('root_transition_history_initial_key_invalid'); }
  }

  if (errors.length === 0) {
    for (const transition of input.transitions) {
      if (generation >= input.expectedTerminalGeneration) {
        errors.push('root_transition_history_exceeds_terminal_generation');
        break;
      }
      const cutover = Date.parse(transition?.notBefore ?? '');
      if (!Number.isFinite(cutover) || cutover > now) {
        errors.push('root_transition_history_future_or_invalid_cutover');
        break;
      }
      const decision = verifyRecoveryGovernanceRootKeyTransition({
        transition,
        authorityId: input.authorityId,
        pinnedCurrentRootKeyId: keyId,
        pinnedCurrentRootPublicKeyPem: publicKeyPem,
        expectedGeneration: generation,
        expectedPreviousTransitionHash: transitionHash,
        now: transition.notBefore,
      });
      if (decision.status !== 'VERIFIED' || !decision.currentRoot || !decision.retiredRoot) {
        errors.push(...decision.errors.map((error) => `history_${generation + 1}_${error}`));
        break;
      }
      const previous = intervals[intervals.length - 1];
      if (!previous || previous.keyId !== decision.retiredRoot.keyId
        || previous.fingerprint !== decision.retiredRoot.fingerprint) {
        errors.push('root_transition_history_retired_root_mismatch');
        break;
      }
      previous.validUntil = decision.retiredRoot.validUntil;
      intervals.push({ ...decision.currentRoot, validFrom: transition.notBefore, validUntil: null });
      keyId = decision.currentRoot.keyId;
      publicKeyPem = decision.currentRoot.publicKeyPem;
      generation = decision.generation;
      transitionHash = decision.transitionHash;
      verifiedTransitions += 1;
    }
  }

  if (generation !== input?.expectedTerminalGeneration
    || transitionHash !== input?.expectedTerminalTransitionHash)
    errors.push('root_transition_history_terminal_anchor_mismatch');

  const finalErrors = [...new Set(errors)].sort();
  const accepted = finalErrors.length === 0;
  return {
    status: accepted ? 'VERIFIED' : 'REJECTED',
    terminalGeneration: Number.isSafeInteger(generation) ? generation : 0,
    terminalTransitionHash: HASH.test(transitionHash) ? transitionHash : ZERO,
    terminalRoot: accepted ? { keyId, publicKeyPem, fingerprint: recoveryGovernanceRootKeyFingerprint(publicKeyPem) } : null,
    historicalRootIntervals: accepted ? intervals : [],
    verifiedTransitions,
    errors: finalErrors,
    automaticMutationAllowed: false,
    replayAllowed: false,
    deletionAllowed: false,
    releaseAllowed: false,
  };
}