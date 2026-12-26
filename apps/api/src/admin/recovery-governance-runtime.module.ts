import { Global, Inject, Injectable, Module, type OnApplicationShutdown } from '@nestjs/common';
import { Pool } from 'pg';
import type { RecoveryAnchorTrustAppendInput, RecoveryAnchorTrustRegistryDecision } from './deletion-governance-recovery-witness-anchor-trust-registry.js';
import { RecoveryAnchorTrustPostgresReader, RecoveryAnchorTrustPostgresWriter } from './deletion-governance-recovery-witness-anchor-trust-registry.js';
import type { RecoveryGovernanceRosterHistoryPersistInput, SignedRecoveryGovernanceRosterTerminalAnchor } from './deletion-governance-recovery-governance-roster-history-postgres.js';
import { RecoveryGovernanceRosterHistoryPostgresReader, RecoveryGovernanceRosterHistoryPostgresWriter } from './deletion-governance-recovery-governance-roster-history-postgres.js';
import { parseRecoveryGovernanceRuntimeConfig, type ParsedRecoveryGovernanceRuntimeConfig, type RecoveryGovernanceRuntimeConfig } from './recovery-governance-runtime.config.js';

export const RECOVERY_GOVERNANCE_RUNTIME_CONFIG = Symbol('RECOVERY_GOVERNANCE_RUNTIME_CONFIG');
export const RECOVERY_GOVERNANCE_HISTORY_POOL = Symbol('RECOVERY_GOVERNANCE_HISTORY_POOL');
export const RECOVERY_GOVERNANCE_ANCHOR_POOL = Symbol('RECOVERY_GOVERNANCE_ANCHOR_POOL');

@Injectable()
class RecoveryGovernancePoolShutdown implements OnApplicationShutdown {
  constructor(
    @Inject(RECOVERY_GOVERNANCE_HISTORY_POOL) private readonly historyPool: Pool | null,
    @Inject(RECOVERY_GOVERNANCE_ANCHOR_POOL) private readonly anchorPool: Pool | null,
  ) {}
  async onApplicationShutdown(): Promise<void> {
    await Promise.all([this.historyPool?.end(), this.anchorPool?.end()]);
  }
}

@Injectable()
export class RecoveryGovernanceRuntimeService {
  constructor(
    @Inject(RECOVERY_GOVERNANCE_RUNTIME_CONFIG) private readonly config: ParsedRecoveryGovernanceRuntimeConfig,
    @Inject(RECOVERY_GOVERNANCE_HISTORY_POOL) private readonly historyPool: Pool | null,
    @Inject(RECOVERY_GOVERNANCE_ANCHOR_POOL) private readonly anchorPool: Pool | null,
  ) {}

  isConfigured(): boolean { return this.config.enabled; }
  private requireEnabled(): { config: RecoveryGovernanceRuntimeConfig; historyPool: Pool; anchorPool: Pool } {
    if (!this.config.enabled || !this.historyPool || !this.anchorPool)
      throw new Error('recovery_governance_runtime_not_configured');
    return { config: this.config, historyPool: this.historyPool, anchorPool: this.anchorPool };
  }

  async loadAndVerifyAnchorTrustRegistry(input?: { expectedGeneration: number; expectedHeadHash: string;
    terminalAnchor: SignedRecoveryGovernanceRosterTerminalAnchor }): Promise<RecoveryAnchorTrustRegistryDecision> {
    const { config, historyPool, anchorPool } = this.requireEnabled();
    const terminalAnchor = input?.terminalAnchor ?? config.expectedTerminalAnchor;
    const expectedGeneration = input?.expectedGeneration ?? config.expectedTrustGeneration;
    const expectedHeadHash = input?.expectedHeadHash ?? config.expectedTrustHeadHash;
    const rosterHistoryProvider = new RecoveryGovernanceRosterHistoryPostgresReader({ historyPool, independentAnchorPool: anchorPool,
      authority: config.authority, pinnedRootKeyId: config.pinnedRootKeyId,
      pinnedRootPublicKeyPem: config.pinnedRootPublicKeyPem, expectedTerminalAnchor: terminalAnchor,
      now: new Date().toISOString() });
    return new RecoveryAnchorTrustPostgresReader({ pool: anchorPool, authority: config.authority, governanceSigners: [],
      rosterHistoryProvider, minimumApprovals: config.minimumApprovals,
      expectedGeneration, expectedHeadHash,
      now: new Date().toISOString() }).loadAndVerify();
  }

  async appendAnchorTrustEvents(input: RecoveryAnchorTrustAppendInput,
    terminalAnchor: SignedRecoveryGovernanceRosterTerminalAnchor = this.requireEnabled().config.expectedTerminalAnchor): Promise<'ADVANCED' | 'IDEMPOTENT_REPLAY'> {
    const { config, historyPool, anchorPool } = this.requireEnabled();
    if (input.authority.authorityId !== config.authority.authorityId)
      throw new Error('recovery_governance_authority_mismatch');
    const rosterHistoryProvider = new RecoveryGovernanceRosterHistoryPostgresReader({ historyPool, independentAnchorPool: anchorPool,
      authority: config.authority, pinnedRootKeyId: config.pinnedRootKeyId,
      pinnedRootPublicKeyPem: config.pinnedRootPublicKeyPem, expectedTerminalAnchor: terminalAnchor,
      now: new Date().toISOString() });
    return new RecoveryAnchorTrustPostgresWriter({ pool: anchorPool, governanceSigners: [], rosterHistoryProvider,
      minimumApprovals: config.minimumApprovals, now: new Date().toISOString() }).append(input);
  }

  async persistGovernanceRoster(input: RecoveryGovernanceRosterHistoryPersistInput): Promise<'ADVANCED' | 'IDEMPOTENT_REPLAY'> {
    const { config, historyPool, anchorPool } = this.requireEnabled();
    return new RecoveryGovernanceRosterHistoryPostgresWriter({ historyPool, independentAnchorPool: anchorPool,
      authority: config.authority, pinnedRootKeyId: config.pinnedRootKeyId,
      pinnedRootPublicKeyPem: config.pinnedRootPublicKeyPem, now: new Date().toISOString() }).persist(input);
  }
}

@Global()
@Module({
  providers: [
    { provide: RECOVERY_GOVERNANCE_RUNTIME_CONFIG, useFactory: () => parseRecoveryGovernanceRuntimeConfig(process.env) },
    { provide: RECOVERY_GOVERNANCE_HISTORY_POOL, inject: [RECOVERY_GOVERNANCE_RUNTIME_CONFIG],
      useFactory: (config: ParsedRecoveryGovernanceRuntimeConfig): Pool | null => config.enabled
        ? new Pool({ connectionString: config.historyDatabaseUrl, max: 4, connectionTimeoutMillis: 5_000,
          application_name: 'karban-governance-roster-history' }) : null },
    { provide: RECOVERY_GOVERNANCE_ANCHOR_POOL, inject: [RECOVERY_GOVERNANCE_RUNTIME_CONFIG],
      useFactory: (config: ParsedRecoveryGovernanceRuntimeConfig): Pool | null => config.enabled
        ? new Pool({ connectionString: config.anchorDatabaseUrl, max: 6, connectionTimeoutMillis: 5_000,
          application_name: 'karban-governance-anchor-store' }) : null },
    RecoveryGovernanceRuntimeService,
    RecoveryGovernancePoolShutdown,
  ],
  exports: [RECOVERY_GOVERNANCE_RUNTIME_CONFIG, RecoveryGovernanceRuntimeService],
})
export class RecoveryGovernanceRuntimeModule {}
