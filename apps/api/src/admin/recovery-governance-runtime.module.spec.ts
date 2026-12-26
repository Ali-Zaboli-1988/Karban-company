import { generateKeyPairSync, sign } from 'node:crypto';
import { Test } from '@nestjs/testing';
import type { RecoveryAuthorityContract } from './deletion-governance-recovery-authority-contract.js';
import { signableRecoveryGovernanceRosterTerminalAnchor, type SignedRecoveryGovernanceRosterTerminalAnchor } from './deletion-governance-recovery-governance-roster-history-postgres.js';
import { RECOVERY_GOVERNANCE_ANCHOR_POOL, RECOVERY_GOVERNANCE_HISTORY_POOL,
  RecoveryGovernanceRuntimeModule, RecoveryGovernanceRuntimeService } from './recovery-governance-runtime.module.js';

function configuredEnvironment(): Record<string, string> {
  const root = generateKeyPairSync('ed25519');
  const authority: RecoveryAuthorityContract = { authorityId: 'module-authority', contractVersion: 1, active: true,
    minimumWitnesses: 2, allowedWitnessIds: ['witness-a', 'witness-b'],
    allowedSignerKeyIds: ['governance-a', 'governance-b'], createdAt: '2026-12-20T00:00:00.000Z' };
  const anchor: SignedRecoveryGovernanceRosterTerminalAnchor = { version: 1, authorityId: authority.authorityId,
    epoch: 1, bundleHash: 'a'.repeat(64), previousAnchorHash: '0'.repeat(64), rootKeyId: 'offline-root',
    issuedAt: new Date().toISOString(), signatureBase64: '' };
  anchor.signatureBase64 = sign(null, Buffer.from(signableRecoveryGovernanceRosterTerminalAnchor(anchor)), root.privateKey).toString('base64');
  return { RECOVERY_GOVERNANCE_RUNTIME_ENABLED: 'true', RECOVERY_GOVERNANCE_AUTHORITY_JSON: JSON.stringify(authority),
    RECOVERY_GOVERNANCE_OFFLINE_ROOT_KEY_ID: 'offline-root',
    RECOVERY_GOVERNANCE_OFFLINE_ROOT_PUBLIC_KEY_PEM: root.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    RECOVERY_GOVERNANCE_ROSTER_HISTORY_DATABASE_URL: 'postgresql://history:password@history-db:5432/roster?sslmode=verify-full',
    RECOVERY_GOVERNANCE_ANCHOR_DATABASE_URL: 'postgresql://anchor:password@anchor-db:5432/anchor?sslmode=verify-full',
    RECOVERY_GOVERNANCE_ROSTER_TERMINAL_ANCHOR_JSON: JSON.stringify(anchor),
    RECOVERY_ANCHOR_TRUST_EXPECTED_GENERATION: '0', RECOVERY_ANCHOR_TRUST_EXPECTED_HEAD_HASH: '0'.repeat(64),
    RECOVERY_ANCHOR_TRUST_MINIMUM_APPROVALS: '2' };
}

describe('RecoveryGovernanceRuntimeModule', () => {
  it('leaves recovery persistence disabled and opens no additional database pools by default', async () => {
    vi.stubEnv('RECOVERY_GOVERNANCE_RUNTIME_ENABLED', 'false');
    const moduleRef = await Test.createTestingModule({ imports: [RecoveryGovernanceRuntimeModule] }).compile();
    try {
      const service = moduleRef.get(RecoveryGovernanceRuntimeService);
      expect(service.isConfigured()).toBe(false);
      expect(moduleRef.get(RECOVERY_GOVERNANCE_HISTORY_POOL)).toBeNull();
      expect(moduleRef.get(RECOVERY_GOVERNANCE_ANCHOR_POOL)).toBeNull();
      await expect(service.loadAndVerifyAnchorTrustRegistry()).rejects.toThrow('recovery_governance_runtime_not_configured');
    } finally { await moduleRef.close(); vi.unstubAllEnvs(); }
  });

  it('creates distinct pools and exposes only the internal runtime service when explicitly enabled', async () => {
    const env = configuredEnvironment();
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    const moduleRef = await Test.createTestingModule({ imports: [RecoveryGovernanceRuntimeModule] }).compile();
    try {
      const service = moduleRef.get(RecoveryGovernanceRuntimeService);
      const history = moduleRef.get(RECOVERY_GOVERNANCE_HISTORY_POOL);
      const anchor = moduleRef.get(RECOVERY_GOVERNANCE_ANCHOR_POOL);
      expect(service.isConfigured()).toBe(true);
      expect(history).not.toBeNull();
      expect(anchor).not.toBeNull();
      expect(history).not.toBe(anchor);
      expect((history as { options: { application_name: string } }).options.application_name)
        .toBe('karban-governance-roster-history');
      expect((anchor as { options: { application_name: string } }).options.application_name)
        .toBe('karban-governance-anchor-store');
    } finally { await moduleRef.close(); vi.unstubAllEnvs(); }
  });
});
