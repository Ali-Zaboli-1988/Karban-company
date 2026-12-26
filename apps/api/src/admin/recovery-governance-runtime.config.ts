import { createHash, createPublicKey } from 'node:crypto';
import type { RecoveryAuthorityContract } from './deletion-governance-recovery-authority-contract.js';
import type { TrustedRecoveryRootTransitionWitness } from './deletion-governance-recovery-root-transition-witness.js';
import { verifyRecoveryGovernanceRosterTerminalAnchor, type SignedRecoveryGovernanceRosterTerminalAnchor } from './deletion-governance-recovery-governance-roster-history-postgres.js';

const HASH = /^[a-f0-9]{64}$/;
const KEY_ID = /^[a-zA-Z0-9._:-]{1,128}$/;
const ZERO = '0'.repeat(64);
const DISABLED = { enabled: false as const };

export interface RecoveryGovernanceRuntimeConfig {
  enabled: true;
  authority: RecoveryAuthorityContract;
  pinnedRootKeyId: string;
  pinnedRootPublicKeyPem: string;
  historyDatabaseUrl: string;
  anchorDatabaseUrl: string;
  rootTransitionDatabaseUrl: string;
  witnessDatabaseUrl: string;
  expectedWitnessGeneration: number;
  expectedWitnessHash: string;
  trustedRootTransitionWitnesses: TrustedRecoveryRootTransitionWitness[];
  expectedRootTransitionGeneration: number;
  expectedRootTransitionHash: string;
  expectedTerminalAnchor: SignedRecoveryGovernanceRosterTerminalAnchor;
  expectedTrustGeneration: number;
  expectedTrustHeadHash: string;
  minimumApprovals: number;
}
export type ParsedRecoveryGovernanceRuntimeConfig = typeof DISABLED | RecoveryGovernanceRuntimeConfig;

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value?.trim()) throw new Error(`${name} is required when recovery governance runtime is enabled.`);
  return value.trim();
}
function parseJson<T>(raw: string, name: string): T {
  try { return JSON.parse(raw) as T; }
  catch { throw new Error(`${name} must contain valid JSON.`); }
}
function postgresUrl(raw: string, name: string, production: boolean): URL {
  let parsed: URL;
  try { parsed = new URL(raw); } catch { throw new Error(`${name} must be a valid PostgreSQL URL.`); }
  if (!['postgres:', 'postgresql:'].includes(parsed.protocol) || !parsed.hostname || !parsed.username || !parsed.password
    || parsed.pathname.length < 2 || parsed.searchParams.has('sslmode') && !['verify-full', 'verify-ca'].includes(parsed.searchParams.get('sslmode') ?? ''))
    throw new Error(`${name} must be a credentialed PostgreSQL URL with certificate-verifying TLS.`);
  if (production && !['verify-full', 'verify-ca'].includes(parsed.searchParams.get('sslmode') ?? ''))
    throw new Error(`${name} must set sslmode=verify-full (or verify-ca) in production.`);
  if (production && ['localhost', '127.0.0.1', '::1'].includes(parsed.hostname.toLowerCase()))
    throw new Error(`${name} must not point to a loopback host in production.`);
  return parsed;
}
function validateRootTransitionWitnessRoster(
  value: unknown,
  authority: RecoveryAuthorityContract,
): TrustedRecoveryRootTransitionWitness[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 32)
    throw new Error('RECOVERY_GOVERNANCE_ROOT_TRANSITION_WITNESS_ROSTER_JSON must contain 1 to 32 witnesses.');
  const witnessIds = new Set<string>();
  const keyIds = new Set<string>();
  const fingerprints = new Set<string>();
  const roster = value as TrustedRecoveryRootTransitionWitness[];
  for (const witness of roster) {
    if (!witness || !/^[A-Za-z0-9._:-]{1,128}$/.test(witness.witnessId)
      || !KEY_ID.test(witness.keyId) || witness.authorityId !== authority.authorityId
      || !authority.allowedWitnessIds.includes(witness.witnessId)
      || typeof witness.active !== 'boolean'
      || !Number.isFinite(Date.parse(witness.validFrom))
      || !(witness.validUntil === null || Number.isFinite(Date.parse(witness.validUntil)))
      || (witness.validUntil !== null && Date.parse(witness.validUntil) <= Date.parse(witness.validFrom)))
      throw new Error('RECOVERY_GOVERNANCE_ROOT_TRANSITION_WITNESS_ROSTER_JSON contains an invalid witness entry.');
    if (witnessIds.has(witness.witnessId) || keyIds.has(witness.keyId))
      throw new Error('RECOVERY_GOVERNANCE_ROOT_TRANSITION_WITNESS_ROSTER_JSON contains duplicate witness or key identifiers.');
    let fingerprint: string;
    try {
      const key = createPublicKey(witness.publicKeyPem);
      if (key.asymmetricKeyType !== 'ed25519') throw new Error();
      fingerprint = createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex');
    } catch { throw new Error('RECOVERY_GOVERNANCE_ROOT_TRANSITION_WITNESS_ROSTER_JSON keys must be valid Ed25519 public keys.'); }
    if (fingerprints.has(fingerprint))
      throw new Error('RECOVERY_GOVERNANCE_ROOT_TRANSITION_WITNESS_ROSTER_JSON contains duplicate public keys.');
    witnessIds.add(witness.witnessId);
    keyIds.add(witness.keyId);
    fingerprints.add(fingerprint);
  }
  const now = Date.now();
  const currentlyUsable = roster.filter((witness) => witness.active
    && Date.parse(witness.validFrom) <= now
    && (witness.validUntil === null || Date.parse(witness.validUntil) > now));
  if (currentlyUsable.length < authority.minimumWitnesses)
    throw new Error('RECOVERY_GOVERNANCE_ROOT_TRANSITION_WITNESS_ROSTER_JSON has fewer currently valid active witnesses than the authority quorum.');
  return roster;
}

function validateAuthority(value: RecoveryAuthorityContract): void {
  if (!value || value.contractVersion !== 1 || value.active !== true || !/^[a-zA-Z0-9._:-]{1,128}$/.test(value.authorityId)
    || !Number.isSafeInteger(value.minimumWitnesses) || value.minimumWitnesses < 1 || value.minimumWitnesses > 16
    || !Array.isArray(value.allowedWitnessIds) || !Array.isArray(value.allowedSignerKeyIds)
    || value.allowedWitnessIds.length === 0 || value.allowedSignerKeyIds.length < 2
    || new Set(value.allowedWitnessIds).size !== value.allowedWitnessIds.length
    || new Set(value.allowedSignerKeyIds).size !== value.allowedSignerKeyIds.length
    || !Number.isFinite(Date.parse(value.createdAt))) throw new Error('RECOVERY_GOVERNANCE_AUTHORITY_JSON is invalid or inactive.');
}

export function parseRecoveryGovernanceRuntimeConfig(env: NodeJS.ProcessEnv): ParsedRecoveryGovernanceRuntimeConfig {
  const flag = env.RECOVERY_GOVERNANCE_RUNTIME_ENABLED;
  if (flag === undefined || flag === 'false') return DISABLED;
  if (flag !== 'true') throw new Error('RECOVERY_GOVERNANCE_RUNTIME_ENABLED must be true or false.');

  const authority = parseJson<RecoveryAuthorityContract>(required(env, 'RECOVERY_GOVERNANCE_AUTHORITY_JSON'), 'RECOVERY_GOVERNANCE_AUTHORITY_JSON');
  validateAuthority(authority);
  const pinnedRootKeyId = required(env, 'RECOVERY_GOVERNANCE_OFFLINE_ROOT_KEY_ID');
  const pinnedRootPublicKeyPem = required(env, 'RECOVERY_GOVERNANCE_OFFLINE_ROOT_PUBLIC_KEY_PEM').replaceAll(String.fromCharCode(92) + 'n', '\n');
  try {
    if (createPublicKey(pinnedRootPublicKeyPem).asymmetricKeyType !== 'ed25519') throw new Error();
  } catch { throw new Error('RECOVERY_GOVERNANCE_OFFLINE_ROOT_PUBLIC_KEY_PEM must be a valid Ed25519 public key.'); }
  const historyUrl = postgresUrl(required(env, 'RECOVERY_GOVERNANCE_ROSTER_HISTORY_DATABASE_URL'),
    'RECOVERY_GOVERNANCE_ROSTER_HISTORY_DATABASE_URL', env.NODE_ENV === 'production');
  const anchorUrl = postgresUrl(required(env, 'RECOVERY_GOVERNANCE_ANCHOR_DATABASE_URL'),
    'RECOVERY_GOVERNANCE_ANCHOR_DATABASE_URL', env.NODE_ENV === 'production');
  const rootTransitionUrl = postgresUrl(required(env, 'RECOVERY_GOVERNANCE_ROOT_TRANSITION_DATABASE_URL'),
    'RECOVERY_GOVERNANCE_ROOT_TRANSITION_DATABASE_URL', env.NODE_ENV === 'production');
  const witnessUrl = postgresUrl(required(env, 'RECOVERY_GOVERNANCE_ROOT_TRANSITION_WITNESS_DATABASE_URL'),
    'RECOVERY_GOVERNANCE_ROOT_TRANSITION_WITNESS_DATABASE_URL', env.NODE_ENV === 'production');
  const endpoints = [historyUrl, anchorUrl, rootTransitionUrl, witnessUrl].map((url) =>
    `${url.hostname.toLowerCase()}:${url.port || '5432'}`);
  if (new Set(endpoints).size !== endpoints.length)
    throw new Error('Recovery stores must use distinct PostgreSQL endpoints; roster history, anchor, root-transition and witness stores require four separate servers.');
  const trustedRootTransitionWitnesses = validateRootTransitionWitnessRoster(
    parseJson<unknown>(required(env, 'RECOVERY_GOVERNANCE_ROOT_TRANSITION_WITNESS_ROSTER_JSON'),
      'RECOVERY_GOVERNANCE_ROOT_TRANSITION_WITNESS_ROSTER_JSON'), authority);
  const expectedWitnessGeneration = Number(required(env, 'RECOVERY_GOVERNANCE_ROOT_TRANSITION_WITNESS_EXPECTED_GENERATION'));
  const expectedWitnessHash = required(env, 'RECOVERY_GOVERNANCE_ROOT_TRANSITION_WITNESS_EXPECTED_HEAD_HASH');
  if (!Number.isSafeInteger(expectedWitnessGeneration) || expectedWitnessGeneration < 0
    || !HASH.test(expectedWitnessHash)
    || (expectedWitnessGeneration === 0 && expectedWitnessHash !== ZERO)
    || (expectedWitnessGeneration > 0 && expectedWitnessHash === ZERO))
    throw new Error('Recovery witness external high-water anchor is invalid.');
  const expectedRootTransitionGeneration = Number(required(env, 'RECOVERY_GOVERNANCE_ROOT_TRANSITION_EXPECTED_GENERATION'));
  const expectedRootTransitionHash = required(env, 'RECOVERY_GOVERNANCE_ROOT_TRANSITION_EXPECTED_HEAD_HASH');
  if (!Number.isSafeInteger(expectedRootTransitionGeneration) || expectedRootTransitionGeneration < 0
    || !HASH.test(expectedRootTransitionHash)
    || (expectedRootTransitionGeneration === 0 && expectedRootTransitionHash !== ZERO)
    || (expectedRootTransitionGeneration > 0 && expectedRootTransitionHash === ZERO))
    throw new Error('Recovery root-transition external high-water anchor is invalid.');
  const expectedTerminalAnchor = parseJson<SignedRecoveryGovernanceRosterTerminalAnchor>(
    required(env, 'RECOVERY_GOVERNANCE_ROSTER_TERMINAL_ANCHOR_JSON'), 'RECOVERY_GOVERNANCE_ROSTER_TERMINAL_ANCHOR_JSON');
  if (expectedTerminalAnchor?.authorityId !== authority.authorityId || expectedTerminalAnchor.version !== 1
    || !KEY_ID.test(expectedTerminalAnchor.rootKeyId))
    throw new Error('RECOVERY_GOVERNANCE_ROSTER_TERMINAL_ANCHOR_JSON does not match the configured authority or root-key identifier format.');
  if (expectedRootTransitionGeneration === 0) {
    const anchorDecision = verifyRecoveryGovernanceRosterTerminalAnchor({ anchor: expectedTerminalAnchor, authority,
      pinnedRootKeyId, pinnedRootPublicKeyPem, now: new Date().toISOString() });
    if (anchorDecision.status !== 'VERIFIED')
      throw new Error(`RECOVERY_GOVERNANCE_ROSTER_TERMINAL_ANCHOR_JSON signature or structure is invalid: ${anchorDecision.errors.join(',')}`);
    if (expectedTerminalAnchor.rootKeyId !== pinnedRootKeyId)
      throw new Error('RECOVERY_GOVERNANCE_ROSTER_TERMINAL_ANCHOR_JSON root does not match the genesis root pin.');
  }
  const expectedTrustGeneration = Number(required(env, 'RECOVERY_ANCHOR_TRUST_EXPECTED_GENERATION'));
  const expectedTrustHeadHash = required(env, 'RECOVERY_ANCHOR_TRUST_EXPECTED_HEAD_HASH');
  const minimumApprovals = Number(required(env, 'RECOVERY_ANCHOR_TRUST_MINIMUM_APPROVALS'));
  if (!Number.isSafeInteger(expectedTrustGeneration) || expectedTrustGeneration < 0 || !HASH.test(expectedTrustHeadHash)
    || !Number.isSafeInteger(minimumApprovals) || minimumApprovals < 2 || minimumApprovals > 16)
    throw new Error('Recovery anchor trust external head or approval quorum configuration is invalid.');
  return { enabled: true, authority, pinnedRootKeyId, pinnedRootPublicKeyPem, historyDatabaseUrl: historyUrl.toString(),
    anchorDatabaseUrl: anchorUrl.toString(), rootTransitionDatabaseUrl: rootTransitionUrl.toString(),
    witnessDatabaseUrl: witnessUrl.toString(), expectedWitnessGeneration, expectedWitnessHash,
    trustedRootTransitionWitnesses, expectedRootTransitionGeneration, expectedRootTransitionHash, expectedTerminalAnchor, expectedTrustGeneration,
    expectedTrustHeadHash, minimumApprovals };
}