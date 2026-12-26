import { evaluateRecoveryAnchorTrustRegistry, type RecoveryAnchorTrustEvent,
  type RecoveryAnchorTrustGovernanceSigner, type RecoveryAnchorTrustRegistryDecision } from './deletion-governance-recovery-witness-anchor-trust-registry.js';
import { hashRecoveryGovernanceSignerBundle, verifyRecoveryGovernanceSignerBundle,
  type RecoveryGovernanceSignerBundleEntry, type RecoveryGovernanceSignerBundleVerificationInput, type SignedRecoveryGovernanceSignerBundle } from './deletion-governance-recovery-governance-signer-trust.js';

const ZERO = '0'.repeat(64);
const HASH = /^[a-f0-9]{64}$/;
const MAX_ROSTER_EPOCHS = 256;
export interface RecoveryGovernanceRosterProof {
  bundle: SignedRecoveryGovernanceSignerBundle;
}
export interface RecoveryAnchorTrustRosterHistoryInput extends Omit<RecoveryGovernanceSignerBundleVerificationInput, 'bundle' | 'expectedEpoch' | 'expectedPreviousBundleHash'> {
  rosterHistory: readonly RecoveryGovernanceRosterProof[];
  expectedCurrentBundleEpoch: number;
  expectedCurrentBundleHash: string;
  events: readonly RecoveryAnchorTrustEvent[];
  minimumApprovals: number;
  expectedRegistryGeneration: number;
  expectedRegistryHeadHash: string;
}
export interface RecoveryAnchorTrustRosterHistoryDecision {
  status: 'VERIFIED' | 'REJECTED';
  currentBundleEpoch: number;
  currentBundleHash: string;
  verifiedRosterEpochs: number;
  registry: RecoveryAnchorTrustRegistryDecision | null;
  errors: string[];
  automaticMutationAllowed: false;
  replayAllowed: false;
  deletionAllowed: false;
  releaseAllowed: false;
}

export interface VerifiedRecoveryAnchorTrustRosterHistory {
  status: 'VERIFIED' | 'REJECTED';
  currentBundleEpoch: number;
  currentBundleHash: string;
  verifiedRosterEpochs: number;
  errors: string[];
  resolveSignersForEvent: (event: RecoveryAnchorTrustEvent) => readonly RecoveryAnchorTrustGovernanceSigner[] | undefined;
}
export type RecoveryAnchorTrustRosterHistoryTrustInput = Omit<RecoveryAnchorTrustRosterHistoryInput,
  'events' | 'minimumApprovals' | 'expectedRegistryGeneration' | 'expectedRegistryHeadHash'>;

/** Verifies and returns a resolver that binds each v2 event to the exact signed roster used at event time. */
export function verifyRecoveryAnchorTrustRosterHistory(
  input: RecoveryAnchorTrustRosterHistoryTrustInput,
): VerifiedRecoveryAnchorTrustRosterHistory {
  const reject = (errors: string[], epoch = 0, hash = ZERO, count = 0): VerifiedRecoveryAnchorTrustRosterHistory => ({
    status: 'REJECTED', currentBundleEpoch: epoch, currentBundleHash: hash, verifiedRosterEpochs: count,
    errors: [...new Set(errors)].sort(), resolveSignersForEvent: () => undefined,
  });
  if (!Array.isArray(input.rosterHistory) || input.rosterHistory.length < 1 || input.rosterHistory.length > MAX_ROSTER_EPOCHS
    || !Number.isSafeInteger(input.expectedCurrentBundleEpoch) || input.expectedCurrentBundleEpoch < 1
    || !HASH.test(input.expectedCurrentBundleHash)) return reject(['roster_history_anchor_or_size_invalid']);
  const verified = new Map<string, { issuedAt: number; expiresAt: number; signers: RecoveryAnchorTrustGovernanceSigner[] }>();
  let previousHash = ZERO; let previousEpoch = 0; let currentHash = ZERO;
  for (const proof of input.rosterHistory) {
    const candidate = proof?.bundle;
    if (!candidate || candidate.epoch !== previousEpoch + 1 || candidate.previousBundleHash !== previousHash)
      return reject(['roster_history_gap_or_parent_mismatch'], previousEpoch, currentHash, verified.size);
    const decision = verifyRecoveryGovernanceSignerBundle({ bundle: candidate, authority: input.authority,
      pinnedRootKeyId: input.pinnedRootKeyId, pinnedRootPublicKeyPem: input.pinnedRootPublicKeyPem,
      expectedEpoch: candidate.epoch, expectedPreviousBundleHash: previousHash, now: input.now, historicalVerification: true });
    if (decision.status !== 'VERIFIED') return reject(decision.errors.map((error) => `roster_epoch_${candidate.epoch}:${error}`), previousEpoch, currentHash, verified.size);
    const bundleHash = hashRecoveryGovernanceSignerBundle(candidate);
    verified.set(`${candidate.epoch}:${bundleHash}`, { issuedAt: Date.parse(candidate.issuedAt), expiresAt: Date.parse(candidate.expiresAt),
      signers: candidate.signers.map((signer: RecoveryGovernanceSignerBundleEntry) => ({ keyId: signer.keyId, publicKeyPem: signer.publicKeyPem, active: true })) });
    previousEpoch = candidate.epoch; previousHash = bundleHash; currentHash = bundleHash;
  }
  if (previousEpoch !== input.expectedCurrentBundleEpoch || currentHash !== input.expectedCurrentBundleHash)
    return reject(['roster_history_terminal_anchor_mismatch'], previousEpoch, currentHash, verified.size);
  const resolveSignersForEvent = (event: RecoveryAnchorTrustEvent): readonly RecoveryAnchorTrustGovernanceSigner[] | undefined => {
    if (event.version !== 2 || !Number.isSafeInteger(event.governanceBundleEpoch)
      || !HASH.test(event.governanceBundleHash ?? '')) return undefined;
    const roster = verified.get(`${event.governanceBundleEpoch}:${event.governanceBundleHash}`);
    if (!roster || Date.parse(event.occurredAt) < roster.issuedAt || Date.parse(event.occurredAt) >= roster.expiresAt) return undefined;
    const proof = input.rosterHistory[event.governanceBundleEpoch! - 1]?.bundle;
    if (!proof || proof.epoch !== event.governanceBundleEpoch || hashRecoveryGovernanceSignerBundle(proof) !== event.governanceBundleHash) return undefined;
    const eventTime = Date.parse(event.occurredAt);
    return proof.signers.filter((signer) => {
      const from = Date.parse(signer.validFrom); const until = signer.validUntil === null ? Number.POSITIVE_INFINITY : Date.parse(signer.validUntil);
      return Number.isFinite(from) && (Number.isFinite(until) || until === Number.POSITIVE_INFINITY) && from <= eventTime && eventTime < until;
    }).map((signer) => ({ keyId: signer.keyId, publicKeyPem: signer.publicKeyPem, active: true }));
  };
  return { status: 'VERIFIED', currentBundleEpoch: previousEpoch, currentBundleHash: currentHash,
    verifiedRosterEpochs: verified.size, errors: [], resolveSignersForEvent };
}

/** Verifies the complete roster chain, then replays anchor trust events with their exact historical signer roster. */
export function evaluateRecoveryAnchorTrustRegistryWithRosterHistory(
  input: RecoveryAnchorTrustRosterHistoryInput,
): RecoveryAnchorTrustRosterHistoryDecision {
  const trust = verifyRecoveryAnchorTrustRosterHistory(input);
  if (trust.status !== 'VERIFIED') return {
    status: 'REJECTED', currentBundleEpoch: trust.currentBundleEpoch, currentBundleHash: trust.currentBundleHash,
    verifiedRosterEpochs: trust.verifiedRosterEpochs, registry: null, errors: trust.errors,
    automaticMutationAllowed: false, replayAllowed: false, deletionAllowed: false, releaseAllowed: false,
  };
  const registry = evaluateRecoveryAnchorTrustRegistry({ authority: input.authority, events: input.events,
    governanceSigners: [], governanceSignersForEvent: trust.resolveSignersForEvent,
    minimumApprovals: input.minimumApprovals, expectedGeneration: input.expectedRegistryGeneration,
    expectedHeadHash: input.expectedRegistryHeadHash, now: input.now });
  return { status: registry.status, currentBundleEpoch: trust.currentBundleEpoch, currentBundleHash: trust.currentBundleHash,
    verifiedRosterEpochs: trust.verifiedRosterEpochs, registry, errors: registry.errors,
    automaticMutationAllowed: false, replayAllowed: false, deletionAllowed: false, releaseAllowed: false };
}
