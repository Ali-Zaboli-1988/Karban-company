import { generateKeyPairSync, sign } from 'node:crypto';
import type { RecoveryAuthorityContract } from './deletion-governance-recovery-authority-contract.js';
import { signableRecoveryGovernanceRosterTerminalAnchor, type SignedRecoveryGovernanceRosterTerminalAnchor } from './deletion-governance-recovery-governance-roster-history-postgres.js';
import { parseRecoveryGovernanceRuntimeConfig } from './recovery-governance-runtime.config.js';

function validEnv() {
  const root = generateKeyPairSync('ed25519');
  const authority: RecoveryAuthorityContract = { authorityId: 'runtime-authority', contractVersion: 1, active: true,
    minimumWitnesses: 2, allowedWitnessIds: ['witness-a', 'witness-b'],
    allowedSignerKeyIds: ['governance-a', 'governance-b'], createdAt: '2026-12-20T00:00:00.000Z' };
  const witnessPairs = [generateKeyPairSync('ed25519'), generateKeyPairSync('ed25519')];
  const witnessRoster = witnessPairs.map((pair, index) => ({ witnessId: `witness-${index === 0 ? 'a' : 'b'}`,
    authorityId: authority.authorityId, keyId: `witness-key-${index + 1}`,
    publicKeyPem: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    active: true, validFrom: '2026-12-01T00:00:00.000Z', validUntil: null }));
  const bundleHash = 'a'.repeat(64);
  const anchor: SignedRecoveryGovernanceRosterTerminalAnchor = { version: 1, authorityId: authority.authorityId,
    epoch: 1, bundleHash, previousAnchorHash: '0'.repeat(64), rootKeyId: 'offline-root',
    issuedAt: new Date().toISOString(), signatureBase64: '' };
  anchor.signatureBase64 = sign(null, Buffer.from(signableRecoveryGovernanceRosterTerminalAnchor(anchor)), root.privateKey).toString('base64');
  return { NODE_ENV: 'test', RECOVERY_GOVERNANCE_RUNTIME_ENABLED: 'true',
    RECOVERY_GOVERNANCE_AUTHORITY_JSON: JSON.stringify(authority), RECOVERY_GOVERNANCE_OFFLINE_ROOT_KEY_ID: 'offline-root',
    RECOVERY_GOVERNANCE_OFFLINE_ROOT_PUBLIC_KEY_PEM: root.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    RECOVERY_GOVERNANCE_ROSTER_HISTORY_DATABASE_URL: 'postgresql://history:history-password@history-db:5432/roster?sslmode=verify-full',
    RECOVERY_GOVERNANCE_ANCHOR_DATABASE_URL: 'postgresql://anchor:anchor-password@anchor-db:5432/anchor?sslmode=verify-full',
    RECOVERY_GOVERNANCE_ROOT_TRANSITION_DATABASE_URL: 'postgresql://root:root-password@root-db:5432/root?sslmode=verify-full',
    RECOVERY_GOVERNANCE_ROOT_TRANSITION_WITNESS_DATABASE_URL: 'postgresql://witness:witness-password@witness-db:5432/witness?sslmode=verify-full',
    RECOVERY_GOVERNANCE_ROOT_TRANSITION_WITNESS_EXPECTED_GENERATION: '0',
    RECOVERY_GOVERNANCE_ROOT_TRANSITION_WITNESS_EXPECTED_HEAD_HASH: '0'.repeat(64),
    RECOVERY_GOVERNANCE_ROOT_TRANSITION_WITNESS_ROSTER_JSON: JSON.stringify(witnessRoster),
    RECOVERY_GOVERNANCE_ROOT_TRANSITION_EXPECTED_GENERATION: '0', RECOVERY_GOVERNANCE_ROOT_TRANSITION_EXPECTED_HEAD_HASH: '0'.repeat(64),
    RECOVERY_GOVERNANCE_ROSTER_TERMINAL_ANCHOR_JSON: JSON.stringify(anchor),
    RECOVERY_ANCHOR_TRUST_EXPECTED_GENERATION: '0', RECOVERY_ANCHOR_TRUST_EXPECTED_HEAD_HASH: '0'.repeat(64),
    RECOVERY_ANCHOR_TRUST_MINIMUM_APPROVALS: '2' };
}

describe('recovery governance runtime configuration', () => {
  it('keeps the runtime disabled unless explicitly enabled', () => {
    expect(parseRecoveryGovernanceRuntimeConfig({ NODE_ENV: 'production' } as NodeJS.ProcessEnv)).toEqual({ enabled: false });
    expect(parseRecoveryGovernanceRuntimeConfig({ RECOVERY_GOVERNANCE_RUNTIME_ENABLED: 'false' } as NodeJS.ProcessEnv))
      .toEqual({ enabled: false });
  });

  it('accepts a complete configuration with a valid Ed25519 root-signed terminal anchor', () => {
    const config = parseRecoveryGovernanceRuntimeConfig(validEnv() as NodeJS.ProcessEnv);
    expect(config.enabled).toBe(true);
    if (config.enabled) {
      expect(config.authority.authorityId).toBe('runtime-authority');
      expect(config.minimumApprovals).toBe(2);
      expect(config.expectedWitnessGeneration).toBe(0);
      expect(config.trustedRootTransitionWitnesses).toHaveLength(2);
    }
  });

  it('rejects partial enablement and unknown flag values', () => {
    expect(() => parseRecoveryGovernanceRuntimeConfig({ RECOVERY_GOVERNANCE_RUNTIME_ENABLED: 'true' } as NodeJS.ProcessEnv))
      .toThrow('RECOVERY_GOVERNANCE_AUTHORITY_JSON is required');
    expect(() => parseRecoveryGovernanceRuntimeConfig({ RECOVERY_GOVERNANCE_RUNTIME_ENABLED: 'yes' } as NodeJS.ProcessEnv))
      .toThrow('RECOVERY_GOVERNANCE_RUNTIME_ENABLED must be true or false.');
  });

  it('rejects inactive authorities and non-Ed25519 root keys', () => {
    const inactive = validEnv();
    const authority = JSON.parse(inactive.RECOVERY_GOVERNANCE_AUTHORITY_JSON) as RecoveryAuthorityContract;
    authority.active = false;
    inactive.RECOVERY_GOVERNANCE_AUTHORITY_JSON = JSON.stringify(authority);
    expect(() => parseRecoveryGovernanceRuntimeConfig(inactive as NodeJS.ProcessEnv)).toThrow('RECOVERY_GOVERNANCE_AUTHORITY_JSON is invalid or inactive.');
    const wrongRoot = validEnv();
    wrongRoot.RECOVERY_GOVERNANCE_OFFLINE_ROOT_PUBLIC_KEY_PEM = 'not-a-public-key';
    expect(() => parseRecoveryGovernanceRuntimeConfig(wrongRoot as NodeJS.ProcessEnv)).toThrow('valid Ed25519 public key');
  });

  it('rejects shared endpoints and an altered terminal-anchor signature', () => {
    const shared = validEnv();
    shared.RECOVERY_GOVERNANCE_ANCHOR_DATABASE_URL = shared.RECOVERY_GOVERNANCE_ROSTER_HISTORY_DATABASE_URL;
    expect(() => parseRecoveryGovernanceRuntimeConfig(shared as NodeJS.ProcessEnv)).toThrow('must use distinct PostgreSQL endpoints');
    const sharedRoot = validEnv();
    sharedRoot.RECOVERY_GOVERNANCE_ROOT_TRANSITION_DATABASE_URL = sharedRoot.RECOVERY_GOVERNANCE_ANCHOR_DATABASE_URL;
    expect(() => parseRecoveryGovernanceRuntimeConfig(sharedRoot as NodeJS.ProcessEnv)).toThrow('must use distinct PostgreSQL endpoints');
    const sharedServer = validEnv();
    sharedServer.RECOVERY_GOVERNANCE_ROOT_TRANSITION_DATABASE_URL = 'postgresql://root:password@anchor-db:5432/different_db?sslmode=verify-full';
    expect(() => parseRecoveryGovernanceRuntimeConfig(sharedServer as NodeJS.ProcessEnv)).toThrow('must use distinct PostgreSQL endpoints');
    const sharedWitness = validEnv();
    sharedWitness.RECOVERY_GOVERNANCE_ROOT_TRANSITION_WITNESS_DATABASE_URL = 'postgresql://witness:password@root-db:5432/another?sslmode=verify-full';
    expect(() => parseRecoveryGovernanceRuntimeConfig(sharedWitness as NodeJS.ProcessEnv)).toThrow('must use distinct PostgreSQL endpoints');
    const tampered = validEnv();
    const anchor = JSON.parse(tampered.RECOVERY_GOVERNANCE_ROSTER_TERMINAL_ANCHOR_JSON) as SignedRecoveryGovernanceRosterTerminalAnchor;
    anchor.bundleHash = 'b'.repeat(64);
    tampered.RECOVERY_GOVERNANCE_ROSTER_TERMINAL_ANCHOR_JSON = JSON.stringify(anchor);
    expect(() => parseRecoveryGovernanceRuntimeConfig(tampered as NodeJS.ProcessEnv)).toThrow('signature or structure is invalid');
  });

  it('defers rotated-root roster-anchor verification until the persisted root chain is loaded', () => {
    const rotated = validEnv();
    rotated.RECOVERY_GOVERNANCE_ROOT_TRANSITION_EXPECTED_GENERATION = '1';
    rotated.RECOVERY_GOVERNANCE_ROOT_TRANSITION_EXPECTED_HEAD_HASH = 'c'.repeat(64);
    const anchor = JSON.parse(rotated.RECOVERY_GOVERNANCE_ROSTER_TERMINAL_ANCHOR_JSON) as SignedRecoveryGovernanceRosterTerminalAnchor;
    anchor.rootKeyId = 'rotated-root-1';
    rotated.RECOVERY_GOVERNANCE_ROSTER_TERMINAL_ANCHOR_JSON = JSON.stringify(anchor);
    const config = parseRecoveryGovernanceRuntimeConfig(rotated as NodeJS.ProcessEnv);
    expect(config.enabled).toBe(true);
  });

  it('requires TLS certificate verification and rejects malformed external trust heads', () => {
    const noTls = validEnv();
    noTls.NODE_ENV = 'production';
    noTls.RECOVERY_GOVERNANCE_ANCHOR_DATABASE_URL = 'postgresql://anchor:anchor-password@anchor-db:5432/anchor';
    expect(() => parseRecoveryGovernanceRuntimeConfig(noTls as NodeJS.ProcessEnv)).toThrow('must set sslmode=verify-full');
    const badRootHead = validEnv();
    badRootHead.RECOVERY_GOVERNANCE_ROOT_TRANSITION_EXPECTED_HEAD_HASH = 'not-a-hash';
    expect(() => parseRecoveryGovernanceRuntimeConfig(badRootHead as NodeJS.ProcessEnv)).toThrow('root-transition external high-water anchor is invalid');
    const badWitnessHead = validEnv();
    badWitnessHead.RECOVERY_GOVERNANCE_ROOT_TRANSITION_WITNESS_EXPECTED_HEAD_HASH = 'not-a-hash';
    expect(() => parseRecoveryGovernanceRuntimeConfig(badWitnessHead as NodeJS.ProcessEnv)).toThrow('witness external high-water anchor is invalid');
    const badWitnessRoster = validEnv();
    badWitnessRoster.RECOVERY_GOVERNANCE_ROOT_TRANSITION_WITNESS_ROSTER_JSON = '[]';
    expect(() => parseRecoveryGovernanceRuntimeConfig(badWitnessRoster as NodeJS.ProcessEnv)).toThrow('must contain 1 to 32 witnesses');
    const badHead = validEnv();
    badHead.RECOVERY_ANCHOR_TRUST_EXPECTED_HEAD_HASH = 'not-a-hash';
    expect(() => parseRecoveryGovernanceRuntimeConfig(badHead as NodeJS.ProcessEnv)).toThrow('external head or approval quorum configuration is invalid');
  });
});