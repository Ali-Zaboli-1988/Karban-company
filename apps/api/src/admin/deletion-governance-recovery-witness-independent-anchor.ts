import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import type { RecoveryWitnessLedgerSegmentedHeadAnchor } from './deletion-governance-recovery-witness-ledger-segmented-checkpoints.js';

const DOMAIN = 'KARBANCO:RECOVERY-WITNESS-INDEPENDENT-SEGMENT-ANCHOR:V1\\n';
const HASH = /^[a-f0-9]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export interface SignedRecoveryWitnessSegmentAnchor extends RecoveryWitnessLedgerSegmentedHeadAnchor {
  version: 1; anchorId: string; previousAnchorHash: string; issuedAt: string; keyId: string;
  signatureBase64: string; anchorHash: string;
}
export interface CreateSignedRecoveryWitnessSegmentAnchorInput extends RecoveryWitnessLedgerSegmentedHeadAnchor {
  anchorId: string; previousAnchorHash: string; issuedAt: string; keyId: string; privateKeyPem: string;
}
function canonical(anchor: Omit<SignedRecoveryWitnessSegmentAnchor, 'signatureBase64' | 'anchorHash'>): string {
  return JSON.stringify({ version: 1, anchorId: anchor.anchorId, authorityId: anchor.authorityId,
    segmentCount: anchor.segmentCount, generation: anchor.generation, headEventHash: anchor.headEventHash,
    headCheckpointHash: anchor.headCheckpointHash, checkpointId: anchor.checkpointId,
    previousAnchorHash: anchor.previousAnchorHash, issuedAt: new Date(anchor.issuedAt).toISOString(), keyId: anchor.keyId });
}
export function hashSignedRecoveryWitnessSegmentAnchor(anchor: SignedRecoveryWitnessSegmentAnchor): string {
  return createHash('sha256').update(DOMAIN).update(canonical(anchor)).update(anchor.signatureBase64).digest('hex');
}
export function createSignedRecoveryWitnessSegmentAnchor(input: CreateSignedRecoveryWitnessSegmentAnchorInput): SignedRecoveryWitnessSegmentAnchor {
  if (!UUID.test(input.anchorId) || !UUID.test(input.checkpointId) || !input.authorityId.trim() || !input.keyId.trim()
    || !Number.isSafeInteger(input.segmentCount) || input.segmentCount < 1
    || !Number.isSafeInteger(input.generation) || input.generation < 1
    || !HASH.test(input.headEventHash) || !HASH.test(input.headCheckpointHash)
    || !HASH.test(input.previousAnchorHash) || !Number.isFinite(Date.parse(input.issuedAt)))
    throw new Error('recovery_witness_independent_anchor_input_invalid');
  const anchor = { version: 1 as const, anchorId: input.anchorId, authorityId: input.authorityId,
    segmentCount: input.segmentCount, generation: input.generation, headEventHash: input.headEventHash,
    headCheckpointHash: input.headCheckpointHash, checkpointId: input.checkpointId,
    previousAnchorHash: input.previousAnchorHash, issuedAt: new Date(input.issuedAt).toISOString(),
    keyId: input.keyId, signatureBase64: '', anchorHash: '' };
  anchor.signatureBase64 = sign(null, Buffer.from(DOMAIN + canonical(anchor)), createPrivateKey(input.privateKeyPem)).toString('base64');
  anchor.anchorHash = hashSignedRecoveryWitnessSegmentAnchor(anchor);
  return anchor;
}
export function verifySignedRecoveryWitnessSegmentAnchor(anchor: SignedRecoveryWitnessSegmentAnchor, publicKeyPem: string): boolean {
  try {
    if (anchor.version !== 1 || !UUID.test(anchor.anchorId) || !UUID.test(anchor.checkpointId) || !anchor.authorityId.trim() || !anchor.keyId.trim()
      || !Number.isSafeInteger(anchor.segmentCount) || anchor.segmentCount < 1
      || !Number.isSafeInteger(anchor.generation) || anchor.generation < 1
      || !HASH.test(anchor.headEventHash) || !HASH.test(anchor.headCheckpointHash)
      || !HASH.test(anchor.previousAnchorHash) || !HASH.test(anchor.anchorHash)
      || !Number.isFinite(Date.parse(anchor.issuedAt))) return false;
    const signature = Buffer.from(anchor.signatureBase64, 'base64');
    return signature.length === 64 && verify(null, Buffer.from(DOMAIN + canonical(anchor)),
      createPublicKey(publicKeyPem), signature) && hashSignedRecoveryWitnessSegmentAnchor(anchor) === anchor.anchorHash;
  } catch { return false; }
}