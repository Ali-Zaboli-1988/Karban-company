import { evaluateRecoveryAnchorTrustRegistry, type RecoveryAnchorTrustEvent,
  type RecoveryAnchorTrustRegistryDecision } from './deletion-governance-recovery-witness-anchor-trust-registry.js';
import { verifyRecoveryGovernanceSignerBundle, type RecoveryGovernanceSignerBundleVerificationInput } from './deletion-governance-recovery-governance-signer-trust.js';

export interface RecoveryAnchorTrustBundleBridgeInput extends Omit<RecoveryGovernanceSignerBundleVerificationInput, 'bundle'> {
  bundle: RecoveryGovernanceSignerBundleVerificationInput['bundle'];
  events: readonly RecoveryAnchorTrustEvent[];
  minimumApprovals: number;
  expectedRegistryGeneration: number;
  expectedRegistryHeadHash: string;
}
export interface RecoveryAnchorTrustBundleBridgeDecision {
  status: 'VERIFIED' | 'REJECTED';
  trustBundleHash: string;
  trustBundleEpoch: number;
  registry: RecoveryAnchorTrustRegistryDecision | null;
  errors: string[];
  automaticMutationAllowed: false;
  replayAllowed: false;
  deletionAllowed: false;
  releaseAllowed: false;
}

/** Verifies the offline-root trust bundle first, then evaluates the anchor trust ledger using only its active roster. */
export function evaluateRecoveryAnchorTrustRegistryWithSignedBundle(
  input: RecoveryAnchorTrustBundleBridgeInput,
): RecoveryAnchorTrustBundleBridgeDecision {
  const bundle = verifyRecoveryGovernanceSignerBundle({
    bundle: input.bundle,
    authority: input.authority,
    pinnedRootKeyId: input.pinnedRootKeyId,
    pinnedRootPublicKeyPem: input.pinnedRootPublicKeyPem,
    expectedEpoch: input.expectedEpoch,
    expectedPreviousBundleHash: input.expectedPreviousBundleHash,
    now: input.now,
  });
  if (bundle.status !== 'VERIFIED') return {
    status: 'REJECTED', trustBundleHash: bundle.bundleHash, trustBundleEpoch: bundle.epoch,
    registry: null, errors: bundle.errors.map((error) => `trust_bundle:${error}`),
    automaticMutationAllowed: false, replayAllowed: false, deletionAllowed: false, releaseAllowed: false,
  };

  // The current event schema has no signed roster-epoch field. Until that schema is versioned,
  // accepting retired keys for historical approvals would let callers substitute an unproven roster.
  const activeIds = new Set(bundle.activeSigners.map((signer) => signer.keyId));
  const historicalIds = new Set(bundle.historicalSigners.map((signer) => signer.keyId));
  const historicalApproval = input.events.some((event) => event.approvals.some((approval) => historicalIds.has(approval.signerKeyId)));
  if (historicalApproval) return {
    status: 'REJECTED', trustBundleHash: bundle.bundleHash, trustBundleEpoch: bundle.epoch,
    registry: null, errors: ['historical_signer_approval_requires_event_bound_roster_epoch'],
    automaticMutationAllowed: false, replayAllowed: false, deletionAllowed: false, releaseAllowed: false,
  };
  const unauthorizedApproval = input.events.some((event) => event.approvals.some((approval) => !activeIds.has(approval.signerKeyId)));
  if (unauthorizedApproval) return {
    status: 'REJECTED', trustBundleHash: bundle.bundleHash, trustBundleEpoch: bundle.epoch,
    registry: null, errors: ['event_approval_not_in_current_signed_roster'],
    automaticMutationAllowed: false, replayAllowed: false, deletionAllowed: false, releaseAllowed: false,
  };

  const registry = evaluateRecoveryAnchorTrustRegistry({
    authority: input.authority,
    events: input.events,
    governanceSigners: bundle.activeSigners.map((signer) => ({
      keyId: signer.keyId, publicKeyPem: signer.publicKeyPem, active: true,
    })),
    minimumApprovals: input.minimumApprovals,
    expectedGeneration: input.expectedRegistryGeneration,
    expectedHeadHash: input.expectedRegistryHeadHash,
    now: input.now,
  });
  return {
    status: registry.status,
    trustBundleHash: bundle.bundleHash,
    trustBundleEpoch: bundle.epoch,
    registry,
    errors: registry.errors,
    automaticMutationAllowed: false,
    replayAllowed: false,
    deletionAllowed: false,
    releaseAllowed: false,
  };
}
