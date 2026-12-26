import {
  Global,
  Inject,
  Injectable,
  Module,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { Pool } from 'pg';
import type {
  RecoveryAnchorTrustAppendInput,
  RecoveryAnchorTrustRegistryDecision,
} from './deletion-governance-recovery-witness-anchor-trust-registry.js';
import {
  RecoveryAnchorTrustPostgresReader,
  RecoveryAnchorTrustPostgresWriter,
} from './deletion-governance-recovery-witness-anchor-trust-registry.js';
import type {
  RecoveryGovernanceRosterHistoryPersistInput,
  SignedRecoveryGovernanceRosterTerminalAnchor,
} from './deletion-governance-recovery-governance-roster-history-postgres.js';
import {
  RecoveryGovernanceRosterHistoryPostgresReader,
  RecoveryGovernanceRosterHistoryPostgresWriter,
} from './deletion-governance-recovery-governance-roster-history-postgres.js';
import type {
  RecoveryGovernanceRootKeyTransitionHistoryDecision,
  SignedRecoveryGovernanceRootKeyTransition,
} from './deletion-governance-recovery-root-key-transition.js';
import {
  RECOVERY_ROOT_TRANSITION_GENESIS_HASH,
  RecoveryRootKeyTransitionPostgresStore,
} from './deletion-governance-recovery-root-key-transition-postgres.js';
import {
  RECOVERY_ROOT_TRANSITION_WITNESS_GENESIS_HASH,
  type SignedRecoveryRootTransitionWitnessCheckpoint,
} from './deletion-governance-recovery-root-transition-witness.js';
import {
  RecoveryRootTransitionWitnessPostgresStore,
  type RecoveryRootTransitionWitnessChallenge,
} from './deletion-governance-recovery-root-transition-witness-postgres.js';
import {
  parseRecoveryGovernanceRuntimeConfig,
  type ParsedRecoveryGovernanceRuntimeConfig,
  type RecoveryGovernanceRuntimeConfig,
} from './recovery-governance-runtime.config.js';

export const RECOVERY_GOVERNANCE_RUNTIME_CONFIG = Symbol(
  'RECOVERY_GOVERNANCE_RUNTIME_CONFIG',
);
export const RECOVERY_GOVERNANCE_HISTORY_POOL = Symbol(
  'RECOVERY_GOVERNANCE_HISTORY_POOL',
);
export const RECOVERY_GOVERNANCE_ANCHOR_POOL = Symbol(
  'RECOVERY_GOVERNANCE_ANCHOR_POOL',
);
export const RECOVERY_GOVERNANCE_ROOT_TRANSITION_POOL = Symbol(
  'RECOVERY_GOVERNANCE_ROOT_TRANSITION_POOL',
);
export const RECOVERY_GOVERNANCE_ROOT_TRANSITION_WITNESS_POOL = Symbol(
  'RECOVERY_GOVERNANCE_ROOT_TRANSITION_WITNESS_POOL',
);

export interface RecoveryGovernanceRootTransitionWitnessAppendInput {
  expectedWitnessGeneration: number;
  expectedWitnessHash: string;
  expectedRootTransitionGeneration: number;
  expectedRootTransitionHash: string;
  checkpoint: SignedRecoveryRootTransitionWitnessCheckpoint;
}

export interface RecoveryGovernanceRootTransitionAppendInput {
  expectedGeneration: number;
  expectedTransitionHash: string;
  expectedPreviousGeneration: number;
  expectedPreviousTransitionHash: string;
  expectedTerminalGeneration: number;
  expectedTerminalTransitionHash: string;
  transitions: SignedRecoveryGovernanceRootKeyTransition[];
}

@Injectable()
class RecoveryGovernancePoolShutdown implements OnApplicationShutdown {
  constructor(
    @Inject(RECOVERY_GOVERNANCE_HISTORY_POOL)
    private readonly historyPool: Pool | null,
    @Inject(RECOVERY_GOVERNANCE_ANCHOR_POOL)
    private readonly anchorPool: Pool | null,
    @Inject(RECOVERY_GOVERNANCE_ROOT_TRANSITION_POOL)
    private readonly rootTransitionPool: Pool | null,
    @Inject(RECOVERY_GOVERNANCE_ROOT_TRANSITION_WITNESS_POOL)
    private readonly witnessPool: Pool | null,
  ) {}
  async onApplicationShutdown(): Promise<void> {
    await Promise.all([
      this.historyPool?.end(),
      this.anchorPool?.end(),
      this.rootTransitionPool?.end(),
      this.witnessPool?.end(),
    ]);
  }
}

@Injectable()
export class RecoveryGovernanceRuntimeService {
  constructor(
    @Inject(RECOVERY_GOVERNANCE_RUNTIME_CONFIG)
    private readonly config: ParsedRecoveryGovernanceRuntimeConfig,
    @Inject(RECOVERY_GOVERNANCE_HISTORY_POOL)
    private readonly historyPool: Pool | null,
    @Inject(RECOVERY_GOVERNANCE_ANCHOR_POOL)
    private readonly anchorPool: Pool | null,
    @Inject(RECOVERY_GOVERNANCE_ROOT_TRANSITION_POOL)
    private readonly rootTransitionPool: Pool | null,
    @Inject(RECOVERY_GOVERNANCE_ROOT_TRANSITION_WITNESS_POOL)
    private readonly witnessPool: Pool | null,
  ) {}

  isConfigured(): boolean {
    return this.config.enabled;
  }
  private requireEnabled(): {
    config: RecoveryGovernanceRuntimeConfig;
    historyPool: Pool;
    anchorPool: Pool;
    rootTransitionPool: Pool;
    witnessPool: Pool;
  } {
    if (
      !this.config.enabled ||
      !this.historyPool ||
      !this.anchorPool ||
      !this.rootTransitionPool ||
      !this.witnessPool
    )
      throw new Error('recovery_governance_runtime_not_configured');
    return {
      config: this.config,
      historyPool: this.historyPool,
      anchorPool: this.anchorPool,
      rootTransitionPool: this.rootTransitionPool,
      witnessPool: this.witnessPool,
    };
  }

  async loadRootKeyTransitionHistory(): Promise<RecoveryGovernanceRootKeyTransitionHistoryDecision> {
    const { config, rootTransitionPool } = this.requireEnabled();
    const expectedGeneration = config.expectedRootTransitionGeneration;
    const expectedTransitionHash = config.expectedRootTransitionHash;
    return new RecoveryRootKeyTransitionPostgresStore(
      rootTransitionPool,
    ).loadVerifiedHistory({
      authorityId: config.authority.authorityId,
      initialRootKeyId: config.pinnedRootKeyId,
      initialRootPublicKeyPem: config.pinnedRootPublicKeyPem,
      initialGeneration: 0,
      initialTransitionHash: RECOVERY_ROOT_TRANSITION_GENESIS_HASH,
      expectedTerminalGeneration: expectedGeneration,
      expectedTerminalTransitionHash: expectedTransitionHash,
      now: new Date().toISOString(),
    });
  }

  /** Explicit caller-driven append only; the complete signed chain and independently protected high-water inputs are mandatory. */
  async appendRootKeyTransitions(
    input: RecoveryGovernanceRootTransitionAppendInput,
  ): Promise<'ADVANCED' | 'IDEMPOTENT_REPLAY'> {
    const { config, rootTransitionPool } = this.requireEnabled();
    if (
      input.expectedGeneration !== config.expectedRootTransitionGeneration ||
      input.expectedTransitionHash !== config.expectedRootTransitionHash ||
      input.expectedPreviousGeneration !== input.expectedGeneration ||
      input.expectedPreviousTransitionHash !== input.expectedTransitionHash
    )
      throw new Error(
        'recovery_root_transition_append_external_high_water_mismatch',
      );
    const result = await new RecoveryRootKeyTransitionPostgresStore(
      rootTransitionPool,
    ).appendVerifiedHistory({
      authorityId: config.authority.authorityId,
      initialRootKeyId: config.pinnedRootKeyId,
      initialRootPublicKeyPem: config.pinnedRootPublicKeyPem,
      initialGeneration: 0,
      initialTransitionHash: RECOVERY_ROOT_TRANSITION_GENESIS_HASH,
      expectedTerminalGeneration: input.expectedTerminalGeneration,
      expectedTerminalTransitionHash: input.expectedTerminalTransitionHash,
      expectedPreviousGeneration: input.expectedPreviousGeneration,
      expectedPreviousTransitionHash: input.expectedPreviousTransitionHash,
      transitions: input.transitions,
      now: new Date().toISOString(),
    });
    if (result.decision.status !== 'VERIFIED')
      throw new Error('recovery_root_transition_chain_rejected');
    return result.status;
  }

  /** Issues a persisted, single-use challenge bound to both independently configured high-water pins. */
  async issueRootTransitionWitnessChallenge(): Promise<RecoveryRootTransitionWitnessChallenge> {
    const { config, witnessPool } = this.requireEnabled();
    const rootHistory = await this.loadRootKeyTransitionHistory();
    if (
      rootHistory.status !== 'VERIFIED' ||
      rootHistory.terminalGeneration !==
        config.expectedRootTransitionGeneration ||
      rootHistory.terminalTransitionHash !== config.expectedRootTransitionHash
    )
      throw new Error(
        'recovery_root_transition_witness_root_history_not_verified',
      );
    const now = new Date();
    const issuedAt = now.toISOString();
    const expiresAt = new Date(now.getTime() + 2 * 60_000).toISOString();
    const witnessStore = new RecoveryRootTransitionWitnessPostgresStore(
      witnessPool,
    );
    const witnessHead = await witnessStore.loadHead(
      config.authority.authorityId,
    );
    if (
      (witnessHead?.generation ?? 0) !== config.expectedWitnessGeneration ||
      (witnessHead?.checkpointHash ??
        RECOVERY_ROOT_TRANSITION_WITNESS_GENESIS_HASH) !==
        config.expectedWitnessHash
    )
      throw new Error(
        'recovery_root_transition_witness_history_not_at_external_high_water',
      );
    return witnessStore.issueChallenge({
      authorityId: config.authority.authorityId,
      expectedWitnessGeneration: config.expectedWitnessGeneration,
      expectedPreviousWitnessHash: config.expectedWitnessHash,
      expectedRootTransitionGeneration: config.expectedRootTransitionGeneration,
      expectedRootTransitionHash: config.expectedRootTransitionHash,
      challengeNonce: randomBytes(32).toString('hex'),
      issuedAt,
      expiresAt,
      now: issuedAt,
    });
  }

  /** Explicit caller-driven append. Witness roster and both high-water pins must come from independently protected sources. */
  async appendRootTransitionWitnessCheckpoint(
    input: RecoveryGovernanceRootTransitionWitnessAppendInput,
  ): Promise<'ADVANCED' | 'IDEMPOTENT_REPLAY'> {
    const { config, witnessPool } = this.requireEnabled();
    if (
      input.expectedWitnessGeneration !== config.expectedWitnessGeneration ||
      input.expectedWitnessHash !== config.expectedWitnessHash ||
      input.expectedRootTransitionGeneration !==
        config.expectedRootTransitionGeneration ||
      input.expectedRootTransitionHash !== config.expectedRootTransitionHash
    )
      throw new Error(
        'recovery_root_transition_witness_append_external_high_water_mismatch',
      );
    const rootHistory = await this.loadRootKeyTransitionHistory();
    if (
      rootHistory.status !== 'VERIFIED' ||
      rootHistory.terminalGeneration !==
        config.expectedRootTransitionGeneration ||
      rootHistory.terminalTransitionHash !== config.expectedRootTransitionHash
    )
      throw new Error(
        'recovery_root_transition_witness_root_history_not_verified',
      );

    const result = await new RecoveryRootTransitionWitnessPostgresStore(
      witnessPool,
    ).append({
      authorityId: config.authority.authorityId,
      expectedWitnessGeneration: config.expectedWitnessGeneration,
      expectedPreviousWitnessHash: config.expectedWitnessHash,
      expectedRootTransitionGeneration: config.expectedRootTransitionGeneration,
      expectedRootTransitionHash: config.expectedRootTransitionHash,
      checkpoint: input.checkpoint,
      trustedWitnesses: config.trustedRootTransitionWitnesses,
      minimumApprovals: config.authority.minimumWitnesses,
      now: new Date().toISOString(),
    });
    if (result.decision.status !== 'VERIFIED')
      throw new Error('recovery_root_transition_witness_checkpoint_rejected');
    return result.status;
  }

  private async resolveCurrentRoot(): Promise<{
    keyId: string;
    publicKeyPem: string;
  }> {
    const history = await this.loadRootKeyTransitionHistory();
    if (history.status !== 'VERIFIED' || !history.terminalRoot)
      throw new Error(
        `recovery_root_transition_history_rejected:${history.errors.join(',')}`,
      );
    return {
      keyId: history.terminalRoot.keyId,
      publicKeyPem: history.terminalRoot.publicKeyPem,
    };
  }

  async loadAndVerifyAnchorTrustRegistry(input?: {
    expectedGeneration: number;
    expectedHeadHash: string;
    terminalAnchor: SignedRecoveryGovernanceRosterTerminalAnchor;
  }): Promise<RecoveryAnchorTrustRegistryDecision> {
    const { config, historyPool, anchorPool } = this.requireEnabled();
    const root = await this.resolveCurrentRoot();
    const terminalAnchor =
      input?.terminalAnchor ?? config.expectedTerminalAnchor;
    const expectedGeneration =
      input?.expectedGeneration ?? config.expectedTrustGeneration;
    const expectedHeadHash =
      input?.expectedHeadHash ?? config.expectedTrustHeadHash;
    const rosterHistoryProvider =
      new RecoveryGovernanceRosterHistoryPostgresReader({
        historyPool,
        independentAnchorPool: anchorPool,
        authority: config.authority,
        pinnedRootKeyId: root.keyId,
        pinnedRootPublicKeyPem: root.publicKeyPem,
        expectedTerminalAnchor: terminalAnchor,
        now: new Date().toISOString(),
      });
    return new RecoveryAnchorTrustPostgresReader({
      pool: anchorPool,
      authority: config.authority,
      governanceSigners: [],
      rosterHistoryProvider,
      minimumApprovals: config.minimumApprovals,
      expectedGeneration,
      expectedHeadHash,
      now: new Date().toISOString(),
    }).loadAndVerify();
  }

  async appendAnchorTrustEvents(
    input: RecoveryAnchorTrustAppendInput,
    terminalAnchor: SignedRecoveryGovernanceRosterTerminalAnchor = this.requireEnabled()
      .config.expectedTerminalAnchor,
  ): Promise<'ADVANCED' | 'IDEMPOTENT_REPLAY'> {
    const { config, historyPool, anchorPool } = this.requireEnabled();
    if (input.authority.authorityId !== config.authority.authorityId)
      throw new Error('recovery_governance_authority_mismatch');
    const root = await this.resolveCurrentRoot();
    const rosterHistoryProvider =
      new RecoveryGovernanceRosterHistoryPostgresReader({
        historyPool,
        independentAnchorPool: anchorPool,
        authority: config.authority,
        pinnedRootKeyId: root.keyId,
        pinnedRootPublicKeyPem: root.publicKeyPem,
        expectedTerminalAnchor: terminalAnchor,
        now: new Date().toISOString(),
      });
    return new RecoveryAnchorTrustPostgresWriter({
      pool: anchorPool,
      governanceSigners: [],
      rosterHistoryProvider,
      minimumApprovals: config.minimumApprovals,
      now: new Date().toISOString(),
    }).append(input);
  }

  async persistGovernanceRoster(
    input: RecoveryGovernanceRosterHistoryPersistInput,
  ): Promise<'ADVANCED' | 'IDEMPOTENT_REPLAY'> {
    const { config, historyPool, anchorPool } = this.requireEnabled();
    const root = await this.resolveCurrentRoot();
    return new RecoveryGovernanceRosterHistoryPostgresWriter({
      historyPool,
      independentAnchorPool: anchorPool,
      authority: config.authority,
      pinnedRootKeyId: root.keyId,
      pinnedRootPublicKeyPem: root.publicKeyPem,
      now: new Date().toISOString(),
    }).persist(input);
  }
}

@Global()
@Module({
  providers: [
    {
      provide: RECOVERY_GOVERNANCE_RUNTIME_CONFIG,
      useFactory: () => parseRecoveryGovernanceRuntimeConfig(process.env),
    },
    {
      provide: RECOVERY_GOVERNANCE_HISTORY_POOL,
      inject: [RECOVERY_GOVERNANCE_RUNTIME_CONFIG],
      useFactory: (
        config: ParsedRecoveryGovernanceRuntimeConfig,
      ): Pool | null =>
        config.enabled
          ? new Pool({
              connectionString: config.historyDatabaseUrl,
              max: 4,
              connectionTimeoutMillis: 5_000,
              application_name: 'karban-governance-roster-history',
            })
          : null,
    },
    {
      provide: RECOVERY_GOVERNANCE_ANCHOR_POOL,
      inject: [RECOVERY_GOVERNANCE_RUNTIME_CONFIG],
      useFactory: (
        config: ParsedRecoveryGovernanceRuntimeConfig,
      ): Pool | null =>
        config.enabled
          ? new Pool({
              connectionString: config.anchorDatabaseUrl,
              max: 6,
              connectionTimeoutMillis: 5_000,
              application_name: 'karban-governance-anchor-store',
            })
          : null,
    },
    {
      provide: RECOVERY_GOVERNANCE_ROOT_TRANSITION_POOL,
      inject: [RECOVERY_GOVERNANCE_RUNTIME_CONFIG],
      useFactory: (
        config: ParsedRecoveryGovernanceRuntimeConfig,
      ): Pool | null =>
        config.enabled
          ? new Pool({
              connectionString: config.rootTransitionDatabaseUrl,
              max: 4,
              connectionTimeoutMillis: 5_000,
              application_name: 'karban-governance-root-transition-store',
            })
          : null,
    },
    {
      provide: RECOVERY_GOVERNANCE_ROOT_TRANSITION_WITNESS_POOL,
      inject: [RECOVERY_GOVERNANCE_RUNTIME_CONFIG],
      useFactory: (
        config: ParsedRecoveryGovernanceRuntimeConfig,
      ): Pool | null =>
        config.enabled
          ? new Pool({
              connectionString: config.witnessDatabaseUrl,
              max: 4,
              connectionTimeoutMillis: 5_000,
              application_name:
                'karban-governance-root-transition-witness-store',
            })
          : null,
    },
    RecoveryGovernanceRuntimeService,
    RecoveryGovernancePoolShutdown,
  ],
  exports: [
    RECOVERY_GOVERNANCE_RUNTIME_CONFIG,
    RecoveryGovernanceRuntimeService,
  ],
})
export class RecoveryGovernanceRuntimeModule {}
