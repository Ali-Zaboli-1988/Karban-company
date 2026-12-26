import { generateKeyPairSync, sign } from 'node:crypto';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';
import type { RecoveryAuthorityContract } from './deletion-governance-recovery-authority-contract.js';
import {
  signableRecoveryGovernanceRosterTerminalAnchor,
  type SignedRecoveryGovernanceRosterTerminalAnchor,
} from './deletion-governance-recovery-governance-roster-history-postgres.js';
import {
  RECOVERY_GOVERNANCE_ANCHOR_POOL,
  RECOVERY_GOVERNANCE_HISTORY_POOL,
  RECOVERY_GOVERNANCE_ROOT_TRANSITION_POOL,
  RECOVERY_GOVERNANCE_ROOT_TRANSITION_WITNESS_POOL,
  RecoveryGovernanceRuntimeModule,
  RecoveryGovernanceRuntimeService,
} from './recovery-governance-runtime.module.js';
import { parseRecoveryGovernanceRuntimeConfig } from './recovery-governance-runtime.config.js';
import { RecoveryRootTransitionWitnessPostgresStore } from './deletion-governance-recovery-root-transition-witness-postgres.js';
import { RecoveryRootTransitionWitnessChallengeArchivePostgresStore } from './deletion-governance-recovery-root-transition-witness-challenge-archive-postgres.js';

function configuredEnvironment(): Record<string, string> {
  const root = generateKeyPairSync('ed25519');
  const authority: RecoveryAuthorityContract = {
    authorityId: 'module-authority',
    contractVersion: 1,
    active: true,
    minimumWitnesses: 2,
    allowedWitnessIds: ['witness-a', 'witness-b'],
    allowedSignerKeyIds: ['governance-a', 'governance-b'],
    createdAt: '2026-12-20T00:00:00.000Z',
  };
  const witnessPairs = [
    generateKeyPairSync('ed25519'),
    generateKeyPairSync('ed25519'),
  ];
  const witnessRoster = witnessPairs.map((pair, index) => ({
    witnessId: `witness-${index === 0 ? 'a' : 'b'}`,
    authorityId: authority.authorityId,
    keyId: `witness-key-${index + 1}`,
    publicKeyPem: pair.publicKey
      .export({ type: 'spki', format: 'pem' })
      .toString(),
    active: true,
    validFrom: '2026-12-01T00:00:00.000Z',
    validUntil: null,
  }));
  const anchor: SignedRecoveryGovernanceRosterTerminalAnchor = {
    version: 1,
    authorityId: authority.authorityId,
    epoch: 1,
    bundleHash: 'a'.repeat(64),
    previousAnchorHash: '0'.repeat(64),
    rootKeyId: 'offline-root',
    issuedAt: new Date().toISOString(),
    signatureBase64: '',
  };
  anchor.signatureBase64 = sign(
    null,
    Buffer.from(signableRecoveryGovernanceRosterTerminalAnchor(anchor)),
    root.privateKey,
  ).toString('base64');
  return {
    RECOVERY_GOVERNANCE_RUNTIME_ENABLED: 'true',
    RECOVERY_GOVERNANCE_AUTHORITY_JSON: JSON.stringify(authority),
    RECOVERY_GOVERNANCE_OFFLINE_ROOT_KEY_ID: 'offline-root',
    RECOVERY_GOVERNANCE_OFFLINE_ROOT_PUBLIC_KEY_PEM: root.publicKey
      .export({ type: 'spki', format: 'pem' })
      .toString(),
    RECOVERY_GOVERNANCE_ROSTER_HISTORY_DATABASE_URL:
      'postgresql://history:password@history-db:5432/roster?sslmode=verify-full',
    RECOVERY_GOVERNANCE_ANCHOR_DATABASE_URL:
      'postgresql://anchor:password@anchor-db:5432/anchor?sslmode=verify-full',
    RECOVERY_GOVERNANCE_ROOT_TRANSITION_DATABASE_URL:
      'postgresql://root:password@root-db:5432/root?sslmode=verify-full',
    RECOVERY_GOVERNANCE_ROOT_TRANSITION_WITNESS_DATABASE_URL:
      'postgresql://witness:password@witness-db:5432/witness?sslmode=verify-full',
    RECOVERY_GOVERNANCE_ROOT_TRANSITION_WITNESS_EXPECTED_GENERATION: '0',
    RECOVERY_GOVERNANCE_ROOT_TRANSITION_WITNESS_EXPECTED_HEAD_HASH: '0'.repeat(
      64,
    ),
    RECOVERY_GOVERNANCE_ROOT_TRANSITION_WITNESS_ROSTER_JSON:
      JSON.stringify(witnessRoster),
    RECOVERY_GOVERNANCE_ROOT_TRANSITION_EXPECTED_GENERATION: '0',
    RECOVERY_GOVERNANCE_ROOT_TRANSITION_EXPECTED_HEAD_HASH: '0'.repeat(64),
    RECOVERY_GOVERNANCE_ROSTER_TERMINAL_ANCHOR_JSON: JSON.stringify(anchor),
    RECOVERY_ANCHOR_TRUST_EXPECTED_GENERATION: '0',
    RECOVERY_ANCHOR_TRUST_EXPECTED_HEAD_HASH: '0'.repeat(64),
    RECOVERY_ANCHOR_TRUST_MINIMUM_APPROVALS: '2',
  };
}

describe('RecoveryGovernanceRuntimeModule', () => {
  it('leaves recovery persistence disabled and opens no additional database pools by default', async () => {
    vi.stubEnv('RECOVERY_GOVERNANCE_RUNTIME_ENABLED', 'false');
    const moduleRef = await Test.createTestingModule({
      imports: [RecoveryGovernanceRuntimeModule],
    }).compile();
    try {
      const service = moduleRef.get(RecoveryGovernanceRuntimeService);
      expect(service.isConfigured()).toBe(false);
      expect(moduleRef.get(RECOVERY_GOVERNANCE_HISTORY_POOL)).toBeNull();
      expect(moduleRef.get(RECOVERY_GOVERNANCE_ANCHOR_POOL)).toBeNull();
      expect(
        moduleRef.get(RECOVERY_GOVERNANCE_ROOT_TRANSITION_POOL),
      ).toBeNull();
      expect(
        moduleRef.get(RECOVERY_GOVERNANCE_ROOT_TRANSITION_WITNESS_POOL),
      ).toBeNull();
      await expect(service.loadAndVerifyAnchorTrustRegistry()).rejects.toThrow(
        'recovery_governance_runtime_not_configured',
      );
      await expect(
        service.archiveExpiredRootTransitionWitnessChallenges({
          expectedArchiveGeneration: 0,
          expectedArchiveHash: '0'.repeat(64),
          cutoffAt: '2026-12-25T00:00:00.000Z',
        }),
      ).rejects.toThrow('recovery_governance_runtime_not_configured');
    } finally {
      await moduleRef.close();
      vi.unstubAllEnvs();
    }
  });

  it('loads the root transition chain against the independent configured high-water pin', async () => {
    const env = configuredEnvironment();
    const config = parseRecoveryGovernanceRuntimeConfig(
      env as NodeJS.ProcessEnv,
    );
    if (!config.enabled)
      throw new Error('test runtime configuration unexpectedly disabled');
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('recovery_root_key_transitions')) return { rows: [] };
      if (sql.includes('recovery_root_key_transition_heads'))
        return { rows: [] };
      return { rows: [] };
    });
    const client = { query, release: vi.fn() };
    const rootPool = { connect: vi.fn(async () => client) } as unknown as Pool;
    const inertPool = {} as Pool;
    const service = new RecoveryGovernanceRuntimeService(
      config,
      inertPool,
      inertPool,
      rootPool,
      inertPool,
    );
    const history = await service.loadRootKeyTransitionHistory();
    expect(history.status).toBe('VERIFIED');
    expect(history.terminalGeneration).toBe(0);
    expect(history.terminalRoot?.keyId).toBe('offline-root');
    expect(query).toHaveBeenCalledWith(
      'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY',
    );
    expect(query).toHaveBeenCalledWith('COMMIT');
    expect(client.release).toHaveBeenCalledOnce();
  });

  it('rejects a root-store history that does not reach the independently pinned high-water head', async () => {
    const env = configuredEnvironment();
    env.RECOVERY_GOVERNANCE_ROOT_TRANSITION_EXPECTED_GENERATION = '1';
    env.RECOVERY_GOVERNANCE_ROOT_TRANSITION_EXPECTED_HEAD_HASH = 'd'.repeat(64);
    const config = parseRecoveryGovernanceRuntimeConfig(
      env as NodeJS.ProcessEnv,
    );
    if (!config.enabled)
      throw new Error('test runtime configuration unexpectedly disabled');
    const query = vi.fn(async () => ({ rows: [] }));
    const client = { query, release: vi.fn() };
    const rootPool = { connect: vi.fn(async () => client) } as unknown as Pool;
    const inertPool = {} as Pool;
    const service = new RecoveryGovernanceRuntimeService(
      config,
      inertPool,
      inertPool,
      rootPool,
      inertPool,
    );
    const history = await service.loadRootKeyTransitionHistory();
    expect(history.status).toBe('REJECTED');
    expect(history.terminalRoot).toBeNull();
  });

  it('refuses root-transition appends unless the caller supplies the configured independent previous head', async () => {
    const env = configuredEnvironment();
    const config = parseRecoveryGovernanceRuntimeConfig(
      env as NodeJS.ProcessEnv,
    );
    if (!config.enabled)
      throw new Error('test runtime configuration unexpectedly disabled');
    const connect = vi.fn();
    const rootPool = { connect } as unknown as Pool;
    const inertPool = {} as Pool;
    const service = new RecoveryGovernanceRuntimeService(
      config,
      inertPool,
      inertPool,
      rootPool,
      inertPool,
    );
    await expect(
      service.appendRootKeyTransitions({
        expectedGeneration: 1,
        expectedTransitionHash: 'e'.repeat(64),
        expectedPreviousGeneration: 1,
        expectedPreviousTransitionHash: 'e'.repeat(64),
        expectedTerminalGeneration: 2,
        expectedTerminalTransitionHash: 'f'.repeat(64),
        transitions: [],
      }),
    ).rejects.toThrow(
      'recovery_root_transition_append_external_high_water_mismatch',
    );
    expect(connect).not.toHaveBeenCalled();
  });

  it('refuses witness appends unless both external high-water pins match before database access', async () => {
    const env = configuredEnvironment();
    const config = parseRecoveryGovernanceRuntimeConfig(
      env as NodeJS.ProcessEnv,
    );
    if (!config.enabled)
      throw new Error('test runtime configuration unexpectedly disabled');
    const rootConnect = vi.fn();
    const witnessConnect = vi.fn();
    const inertPool = {} as Pool;
    const rootPool = { connect: rootConnect } as unknown as Pool;
    const witnessPool = { connect: witnessConnect } as unknown as Pool;
    const service = new RecoveryGovernanceRuntimeService(
      config,
      inertPool,
      inertPool,
      rootPool,
      witnessPool,
    );
    await expect(
      service.appendRootTransitionWitnessCheckpoint({
        expectedWitnessGeneration: 1,
        expectedWitnessHash: 'a'.repeat(64),
        expectedRootTransitionGeneration: 0,
        expectedRootTransitionHash: '0'.repeat(64),
        checkpoint: {} as never,
      }),
    ).rejects.toThrow(
      'recovery_root_transition_witness_append_external_high_water_mismatch',
    );
    expect(rootConnect).not.toHaveBeenCalled();
    expect(witnessConnect).not.toHaveBeenCalled();
  });

  it('does not append a witness checkpoint when the persisted root chain misses its external pin', async () => {
    const env = configuredEnvironment();
    env.RECOVERY_GOVERNANCE_ROOT_TRANSITION_EXPECTED_GENERATION = '1';
    env.RECOVERY_GOVERNANCE_ROOT_TRANSITION_EXPECTED_HEAD_HASH = 'd'.repeat(64);
    const config = parseRecoveryGovernanceRuntimeConfig(
      env as NodeJS.ProcessEnv,
    );
    if (!config.enabled)
      throw new Error('test runtime configuration unexpectedly disabled');
    const rootClient = {
      query: vi.fn(async () => ({ rows: [] })),
      release: vi.fn(),
    };
    const rootConnect = vi.fn(async () => rootClient);
    const rootPool = { connect: rootConnect } as unknown as Pool;
    const witnessConnect = vi.fn();
    const witnessPool = { connect: witnessConnect } as unknown as Pool;
    const inertPool = {} as Pool;
    const service = new RecoveryGovernanceRuntimeService(
      config,
      inertPool,
      inertPool,
      rootPool,
      witnessPool,
    );
    await expect(
      service.appendRootTransitionWitnessCheckpoint({
        expectedWitnessGeneration: 0,
        expectedWitnessHash: '0'.repeat(64),
        expectedRootTransitionGeneration: 1,
        expectedRootTransitionHash: 'd'.repeat(64),
        checkpoint: {} as never,
      }),
    ).rejects.toThrow(
      'recovery_root_transition_witness_root_history_not_verified',
    );
    expect(rootConnect).toHaveBeenCalledOnce();
    expect(witnessConnect).not.toHaveBeenCalled();
  });

  it('does not issue a witness challenge when the root history is not independently verified', async () => {
    const env = configuredEnvironment();
    env.RECOVERY_GOVERNANCE_ROOT_TRANSITION_EXPECTED_GENERATION = '1';
    env.RECOVERY_GOVERNANCE_ROOT_TRANSITION_EXPECTED_HEAD_HASH = 'd'.repeat(64);
    const config = parseRecoveryGovernanceRuntimeConfig(
      env as NodeJS.ProcessEnv,
    );
    if (!config.enabled)
      throw new Error('test runtime configuration unexpectedly disabled');
    const rootClient = {
      query: vi.fn(async () => ({ rows: [] })),
      release: vi.fn(),
    };
    const rootConnect = vi.fn(async () => rootClient);
    const rootPool = { connect: rootConnect } as unknown as Pool;
    const witnessConnect = vi.fn();
    const witnessPool = { connect: witnessConnect } as unknown as Pool;
    const inertPool = {} as Pool;
    const service = new RecoveryGovernanceRuntimeService(
      config,
      inertPool,
      inertPool,
      rootPool,
      witnessPool,
    );
    await expect(service.issueRootTransitionWitnessChallenge()).rejects.toThrow(
      'recovery_root_transition_witness_root_history_not_verified',
    );
    expect(rootConnect).toHaveBeenCalledOnce();
    expect(witnessConnect).not.toHaveBeenCalled();
  });

  it('archives expired witness challenges only after verifying all independent high-water pins', async () => {
    const env = configuredEnvironment();
    const config = parseRecoveryGovernanceRuntimeConfig(
      env as NodeJS.ProcessEnv,
    );
    if (!config.enabled)
      throw new Error('test runtime configuration unexpectedly disabled');
    const inertPool = {} as Pool;
    const witnessPool = {} as Pool;
    const service = new RecoveryGovernanceRuntimeService(
      config,
      inertPool,
      inertPool,
      inertPool,
      witnessPool,
    );
    vi.spyOn(service, 'loadRootKeyTransitionHistory').mockResolvedValue({
      status: 'VERIFIED',
      terminalGeneration: 0,
      terminalTransitionHash: '0'.repeat(64),
      terminalRoot: null,
      historicalRootIntervals: [],
      verifiedTransitions: 0,
      errors: [],
      automaticMutationAllowed: false,
      replayAllowed: false,
      deletionAllowed: false,
      releaseAllowed: false,
    });
    const loadWitnessHead = vi
      .spyOn(RecoveryRootTransitionWitnessPostgresStore.prototype, 'loadHead')
      .mockResolvedValue(null);
    const loadArchiveHistory = vi
      .spyOn(
        RecoveryRootTransitionWitnessChallengeArchivePostgresStore.prototype,
        'loadHistory',
      )
      .mockResolvedValue(null);
    const archive = vi
      .spyOn(
        RecoveryRootTransitionWitnessChallengeArchivePostgresStore.prototype,
        'archiveExpiredChallenges',
      )
      .mockResolvedValue({ status: 'NOOP', bundle: null });
    try {
      await expect(
        service.archiveExpiredRootTransitionWitnessChallenges({
          expectedArchiveGeneration: 0,
          expectedArchiveHash: '0'.repeat(64),
          cutoffAt: '2026-12-25T00:00:00.000Z',
          limit: 100,
        }),
      ).resolves.toEqual({ status: 'NOOP', bundle: null });
      expect(loadWitnessHead).toHaveBeenCalledWith(
        config.authority.authorityId,
      );
      expect(loadArchiveHistory).toHaveBeenCalledWith(
        config.authority.authorityId,
        0,
        '0'.repeat(64),
        expect.any(String),
      );
      expect(archive).toHaveBeenCalledWith(
        expect.objectContaining({
          authorityId: config.authority.authorityId,
          expectedArchiveGeneration: 0,
          expectedPreviousArchiveHash: '0'.repeat(64),
          cutoffAt: '2026-12-25T00:00:00.000Z',
          limit: 100,
        }),
      );
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('rejects invalid archive cutoffs and batch limits before reading recovery stores', async () => {
    const env = configuredEnvironment();
    const config = parseRecoveryGovernanceRuntimeConfig(
      env as NodeJS.ProcessEnv,
    );
    if (!config.enabled)
      throw new Error('test runtime configuration unexpectedly disabled');
    const inertPool = {} as Pool;
    const service = new RecoveryGovernanceRuntimeService(
      config,
      inertPool,
      inertPool,
      inertPool,
      inertPool,
    );
    const rootHistory = vi.spyOn(service, 'loadRootKeyTransitionHistory');
    const witnessHead = vi.spyOn(
      RecoveryRootTransitionWitnessPostgresStore.prototype,
      'loadHead',
    );
    try {
      await expect(
        service.archiveExpiredRootTransitionWitnessChallenges({
          expectedArchiveGeneration: 0,
          expectedArchiveHash: '0'.repeat(64),
          cutoffAt: 'not-a-date',
          limit: 1,
        }),
      ).rejects.toThrow(
        'recovery_root_transition_witness_archive_external_high_water_invalid',
      );
      await expect(
        service.archiveExpiredRootTransitionWitnessChallenges({
          expectedArchiveGeneration: 0,
          expectedArchiveHash: '0'.repeat(64),
          cutoffAt: '2026-12-25T00:00:00.000Z',
          limit: 501,
        }),
      ).rejects.toThrow(
        'recovery_root_transition_witness_archive_external_high_water_invalid',
      );
      expect(rootHistory).not.toHaveBeenCalled();
      expect(witnessHead).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('refuses challenge archival when the persisted witness head differs from its external pin', async () => {
    const env = configuredEnvironment();
    const config = parseRecoveryGovernanceRuntimeConfig(
      env as NodeJS.ProcessEnv,
    );
    if (!config.enabled)
      throw new Error('test runtime configuration unexpectedly disabled');
    const inertPool = {} as Pool;
    const service = new RecoveryGovernanceRuntimeService(
      config,
      inertPool,
      inertPool,
      inertPool,
      inertPool,
    );
    vi.spyOn(service, 'loadRootKeyTransitionHistory').mockResolvedValue({
      status: 'VERIFIED',
      terminalGeneration: 0,
      terminalTransitionHash: '0'.repeat(64),
      terminalRoot: null,
      historicalRootIntervals: [],
      verifiedTransitions: 0,
      errors: [],
      automaticMutationAllowed: false,
      replayAllowed: false,
      deletionAllowed: false,
      releaseAllowed: false,
    });
    vi.spyOn(
      RecoveryRootTransitionWitnessPostgresStore.prototype,
      'loadHead',
    ).mockResolvedValue({
      generation: 1,
      checkpointHash: 'a'.repeat(64),
      rootTransitionGeneration: 0,
      rootTransitionHash: '0'.repeat(64),
    });
    const loadArchiveHistory = vi.spyOn(
      RecoveryRootTransitionWitnessChallengeArchivePostgresStore.prototype,
      'loadHistory',
    );
    const archive = vi.spyOn(
      RecoveryRootTransitionWitnessChallengeArchivePostgresStore.prototype,
      'archiveExpiredChallenges',
    );
    try {
      await expect(
        service.archiveExpiredRootTransitionWitnessChallenges({
          expectedArchiveGeneration: 0,
          expectedArchiveHash: '0'.repeat(64),
          cutoffAt: '2026-12-25T00:00:00.000Z',
        }),
      ).rejects.toThrow(
        'recovery_root_transition_witness_archive_witness_history_not_at_external_high_water',
      );
      expect(loadArchiveHistory).not.toHaveBeenCalled();
      expect(archive).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('rejects malformed archive high-water pins before reading any recovery store', async () => {
    const env = configuredEnvironment();
    const config = parseRecoveryGovernanceRuntimeConfig(
      env as NodeJS.ProcessEnv,
    );
    if (!config.enabled)
      throw new Error('test runtime configuration unexpectedly disabled');
    const inertPool = {} as Pool;
    const service = new RecoveryGovernanceRuntimeService(
      config,
      inertPool,
      inertPool,
      inertPool,
      inertPool,
    );
    const rootHistory = vi.spyOn(service, 'loadRootKeyTransitionHistory');
    const witnessHead = vi.spyOn(
      RecoveryRootTransitionWitnessPostgresStore.prototype,
      'loadHead',
    );
    try {
      await expect(
        service.archiveExpiredRootTransitionWitnessChallenges({
          expectedArchiveGeneration: 0,
          expectedArchiveHash: 'f'.repeat(64),
          cutoffAt: '2026-12-25T00:00:00.000Z',
        }),
      ).rejects.toThrow(
        'recovery_root_transition_witness_archive_external_high_water_invalid',
      );
      expect(rootHistory).not.toHaveBeenCalled();
      expect(witnessHead).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('creates distinct pools and exposes only the internal runtime service when explicitly enabled', async () => {
    const env = configuredEnvironment();
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    const moduleRef = await Test.createTestingModule({
      imports: [RecoveryGovernanceRuntimeModule],
    }).compile();
    try {
      const service = moduleRef.get(RecoveryGovernanceRuntimeService);
      const history = moduleRef.get(RECOVERY_GOVERNANCE_HISTORY_POOL);
      const anchor = moduleRef.get(RECOVERY_GOVERNANCE_ANCHOR_POOL);
      const rootTransition = moduleRef.get(
        RECOVERY_GOVERNANCE_ROOT_TRANSITION_POOL,
      );
      const witness = moduleRef.get(
        RECOVERY_GOVERNANCE_ROOT_TRANSITION_WITNESS_POOL,
      );
      expect(service.isConfigured()).toBe(true);
      expect(history).not.toBeNull();
      expect(anchor).not.toBeNull();
      expect(rootTransition).not.toBeNull();
      expect(witness).not.toBeNull();
      expect(new Set([history, anchor, rootTransition, witness]).size).toBe(4);
      expect(
        (history as { options: { application_name: string } }).options
          .application_name,
      ).toBe('karban-governance-roster-history');
      expect(
        (anchor as { options: { application_name: string } }).options
          .application_name,
      ).toBe('karban-governance-anchor-store');
      expect(
        (rootTransition as { options: { application_name: string } }).options
          .application_name,
      ).toBe('karban-governance-root-transition-store');
      expect(
        (witness as { options: { application_name: string } }).options
          .application_name,
      ).toBe('karban-governance-root-transition-witness-store');
    } finally {
      await moduleRef.close();
      vi.unstubAllEnvs();
    }
  });
});
