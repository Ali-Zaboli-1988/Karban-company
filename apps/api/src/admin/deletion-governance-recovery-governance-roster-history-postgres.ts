import { createHash, createPublicKey, verify } from 'node:crypto';
import type { Pool, PoolClient, QueryResultRow } from 'pg';
import type { RecoveryAuthorityContract } from './deletion-governance-recovery-authority-contract.js';
import { hashRecoveryGovernanceSignerBundle, type SignedRecoveryGovernanceSignerBundle } from './deletion-governance-recovery-governance-signer-trust.js';
import { verifyRecoveryAnchorTrustRosterHistory, type RecoveryAnchorTrustRosterHistoryTrustInput,
  type VerifiedRecoveryAnchorTrustRosterHistory } from './deletion-governance-recovery-anchor-trust-roster-history.js';
import type { RecoveryAnchorTrustRosterHistoryProvider } from './deletion-governance-recovery-witness-anchor-trust-registry.js';

const ZERO = '0'.repeat(64);
const HASH = /^[a-f0-9]{64}$/;
const ANCHOR_DOMAIN = 'KARBANCO:RECOVERY-GOVERNANCE-ROSTER-TERMINAL-ANCHOR:V1\\n';
const MAX_BUNDLES = 256;

export interface SignedRecoveryGovernanceRosterTerminalAnchor {
  version: 1;
  authorityId: string;
  epoch: number;
  bundleHash: string;
  previousAnchorHash: string;
  rootKeyId: string;
  issuedAt: string;
  signatureBase64: string;
}

function canonicalAnchor(anchor: SignedRecoveryGovernanceRosterTerminalAnchor): string {
  return JSON.stringify({ version: 1, authorityId: anchor.authorityId, epoch: anchor.epoch,
    bundleHash: anchor.bundleHash, previousAnchorHash: anchor.previousAnchorHash,
    rootKeyId: anchor.rootKeyId, issuedAt: new Date(anchor.issuedAt).toISOString() });
}
export function signableRecoveryGovernanceRosterTerminalAnchor(anchor: SignedRecoveryGovernanceRosterTerminalAnchor): string {
  return ANCHOR_DOMAIN + canonicalAnchor(anchor);
}
export function hashRecoveryGovernanceRosterTerminalAnchor(anchor: SignedRecoveryGovernanceRosterTerminalAnchor): string {
  return createHash('sha256').update(ANCHOR_DOMAIN).update(canonicalAnchor(anchor)).update(anchor.signatureBase64).digest('hex');
}
export function verifyRecoveryGovernanceRosterTerminalAnchor(input: {
  anchor: SignedRecoveryGovernanceRosterTerminalAnchor; authority: RecoveryAuthorityContract;
  pinnedRootKeyId: string; pinnedRootPublicKeyPem: string; now: string;
}): { status: 'VERIFIED' | 'REJECTED'; anchorHash: string; errors: string[] } {
  const { anchor } = input; const errors: string[] = [];
  if (anchor?.version !== 1 || anchor.authorityId !== input.authority.authorityId || !input.authority.active)
    errors.push('roster_terminal_anchor_authority_invalid');
  if (!Number.isSafeInteger(anchor?.epoch) || anchor.epoch < 1 || !HASH.test(anchor?.bundleHash ?? '')
    || !HASH.test(anchor?.previousAnchorHash ?? '') || (anchor?.epoch === 1 && anchor.previousAnchorHash !== ZERO)
    || (anchor?.epoch > 1 && anchor.previousAnchorHash === ZERO)) errors.push('roster_terminal_anchor_chain_invalid');
  if (!anchor?.rootKeyId || anchor.rootKeyId !== input.pinnedRootKeyId || !input.pinnedRootPublicKeyPem)
    errors.push('roster_terminal_anchor_root_pin_mismatch');
  try { if (createPublicKey(input.pinnedRootPublicKeyPem).asymmetricKeyType !== 'ed25519') errors.push('roster_terminal_anchor_root_key_type_invalid'); }
  catch { errors.push('roster_terminal_anchor_root_key_type_invalid'); }
  if (!Number.isFinite(Date.parse(anchor?.issuedAt ?? '')) || !Number.isFinite(Date.parse(input.now))
    || Date.parse(anchor.issuedAt) > Date.parse(input.now) + 5 * 60_000) errors.push('roster_terminal_anchor_time_invalid');
  let valid = false;
  try {
    const signature = Buffer.from(anchor.signatureBase64, 'base64');
    valid = signature.length === 64 && verify(null, Buffer.from(signableRecoveryGovernanceRosterTerminalAnchor(anchor)),
      createPublicKey(input.pinnedRootPublicKeyPem), signature);
  } catch { valid = false; }
  if (!valid) errors.push('roster_terminal_anchor_signature_invalid');
  let anchorHash = ZERO;
  try { anchorHash = hashRecoveryGovernanceRosterTerminalAnchor(anchor); } catch { errors.push('roster_terminal_anchor_canonicalization_failed'); }
  return { status: errors.length ? 'REJECTED' : 'VERIFIED', anchorHash, errors: [...new Set(errors)].sort() };
}

export interface RecoveryGovernanceRosterHistoryPostgresOptions extends Omit<RecoveryAnchorTrustRosterHistoryTrustInput,
  'rosterHistory' | 'expectedCurrentBundleEpoch' | 'expectedCurrentBundleHash'> {
  historyPool: Pool;
  independentAnchorPool: Pool;
  expectedTerminalAnchor: SignedRecoveryGovernanceRosterTerminalAnchor;
}
interface BundleRow extends QueryResultRow {
  authority_id: string; epoch: string; bundle_hash: string; previous_bundle_hash: string;
  bundle_payload: SignedRecoveryGovernanceSignerBundle;
}
interface AnchorRow extends QueryResultRow {
  authority_id: string; epoch: string; bundle_hash: string; previous_anchor_hash: string;
  anchor_hash: string; anchor_payload: SignedRecoveryGovernanceRosterTerminalAnchor;
}
interface EndpointRow extends QueryResultRow { server_address: string | null; server_port: number; database_name: string }

async function endpoint(client: PoolClient): Promise<string> {
  const result = await client.query<EndpointRow>(`SELECT inet_server_addr()::text AS server_address,
    inet_server_port() AS server_port, current_database() AS database_name`);
  const row = result.rows[0];
  if (!row?.server_address || !Number.isSafeInteger(Number(row.server_port)) || !row.database_name)
    throw new Error('roster_history_postgres_endpoint_identity_unavailable');
  return `${row.server_address}:${row.server_port}`;
}
async function readOnlySnapshot(client: PoolClient): Promise<void> {
  const primary = await client.query<{ in_recovery: boolean }>('SELECT pg_is_in_recovery() AS in_recovery');
  if (primary.rows[0]?.in_recovery !== false) throw new Error('roster_history_store_requires_primary');
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  const confirmed = await client.query<{ in_recovery: boolean }>('SELECT pg_is_in_recovery() AS in_recovery');
  if (confirmed.rows[0]?.in_recovery !== false) throw new Error('roster_history_store_primary_changed');
}

/** Durable, read-only provider. The bundle history and signed terminal-anchor history must live on distinct PostgreSQL endpoints. */
export class RecoveryGovernanceRosterHistoryPostgresReader implements RecoveryAnchorTrustRosterHistoryProvider {
  constructor(private readonly options: RecoveryGovernanceRosterHistoryPostgresOptions) {}

  async loadVerifiedRosterHistory(): Promise<VerifiedRecoveryAnchorTrustRosterHistory> {
    const anchorDecision = verifyRecoveryGovernanceRosterTerminalAnchor({ anchor: this.options.expectedTerminalAnchor,
      authority: this.options.authority, pinnedRootKeyId: this.options.pinnedRootKeyId,
      pinnedRootPublicKeyPem: this.options.pinnedRootPublicKeyPem, now: this.options.now });
    const reject = (errors: string[]): VerifiedRecoveryAnchorTrustRosterHistory => ({ status: 'REJECTED',
      currentBundleEpoch: 0, currentBundleHash: ZERO, verifiedRosterEpochs: 0, errors: [...new Set(errors)].sort(),
      resolveSignersForEvent: () => undefined });
    if (anchorDecision.status !== 'VERIFIED') return reject(anchorDecision.errors);
    const historyClient = await this.options.historyPool.connect();
    let anchorClient: PoolClient | undefined; let historyDestroy = false; let anchorDestroy = false;
    try {
      anchorClient = await this.options.independentAnchorPool.connect();
      await readOnlySnapshot(historyClient); await readOnlySnapshot(anchorClient);
      const [historyEndpoint, anchorEndpoint] = await Promise.all([endpoint(historyClient), endpoint(anchorClient)]);
      if (historyEndpoint === anchorEndpoint) throw new Error('roster_history_and_terminal_anchor_endpoints_must_differ');
      const [bundleResult, bundleHeadResult, anchorResult, anchorHeadResult] = await Promise.all([
        historyClient.query<BundleRow>(`SELECT authority_id, epoch::text, bundle_hash, previous_bundle_hash, bundle_payload
          FROM recovery_governance_roster_bundles WHERE authority_id = $1 ORDER BY epoch ASC LIMIT $2`,
          [this.options.authority.authorityId, MAX_BUNDLES + 1]),
        historyClient.query<{ epoch: string; bundle_hash: string }>(`SELECT epoch::text, bundle_hash
          FROM recovery_governance_roster_heads WHERE authority_id = $1`, [this.options.authority.authorityId]),
        anchorClient.query<AnchorRow>(`SELECT authority_id, epoch::text, bundle_hash, previous_anchor_hash, anchor_hash, anchor_payload
          FROM recovery_governance_roster_terminal_anchors WHERE authority_id = $1 ORDER BY epoch ASC LIMIT $2`,
          [this.options.authority.authorityId, MAX_BUNDLES + 1]),
        anchorClient.query<{ epoch: string; anchor_hash: string }>(`SELECT epoch::text, anchor_hash
          FROM recovery_governance_roster_terminal_anchor_heads WHERE authority_id = $1`, [this.options.authority.authorityId]),
      ]);
      if (bundleResult.rows.length < 1 || bundleResult.rows.length > MAX_BUNDLES
        || anchorResult.rows.length < 1 || anchorResult.rows.length > MAX_BUNDLES)
        throw new Error('roster_history_or_anchor_history_size_invalid');
      let previousBundleHash = ZERO;
      const rosterHistory = bundleResult.rows.map((row, index) => {
        const bundle = row.bundle_payload;
        const actualHash = hashRecoveryGovernanceSignerBundle(bundle);
        if (row.authority_id !== this.options.authority.authorityId || Number(row.epoch) !== index + 1
          || bundle.epoch !== index + 1 || bundle.authorityId !== row.authority_id
          || row.previous_bundle_hash !== previousBundleHash || bundle.previousBundleHash !== previousBundleHash
          || actualHash !== row.bundle_hash) throw new Error('persisted_roster_bundle_row_payload_or_chain_mismatch');
        previousBundleHash = actualHash;
        return { bundle };
      });
      const bundleHead = bundleHeadResult.rows[0];
      if (!bundleHead || Number(bundleHead.epoch) !== rosterHistory.length || bundleHead.bundle_hash !== previousBundleHash)
        throw new Error('persisted_roster_bundle_head_mismatch');
      let previousAnchorHash = ZERO;
      let previousAnchorEpoch = 0;
      for (const row of anchorResult.rows) {
        const decision = verifyRecoveryGovernanceRosterTerminalAnchor({ anchor: row.anchor_payload,
          authority: this.options.authority, pinnedRootKeyId: this.options.pinnedRootKeyId,
          pinnedRootPublicKeyPem: this.options.pinnedRootPublicKeyPem, now: this.options.now });
        if (decision.status !== 'VERIFIED' || row.authority_id !== this.options.authority.authorityId
          || Number(row.epoch) !== previousAnchorEpoch + 1 || row.anchor_payload.epoch !== Number(row.epoch)
          || row.bundle_hash !== row.anchor_payload.bundleHash || row.previous_anchor_hash !== previousAnchorHash
          || row.anchor_payload.previousAnchorHash !== previousAnchorHash || row.anchor_hash !== decision.anchorHash
          || row.bundle_hash !== hashRecoveryGovernanceSignerBundle(rosterHistory[Number(row.epoch) - 1]?.bundle))
          throw new Error('persisted_roster_terminal_anchor_chain_invalid');
        previousAnchorEpoch = Number(row.epoch); previousAnchorHash = decision.anchorHash;
      }
      const terminal = anchorResult.rows[anchorResult.rows.length - 1];
      const persistedAnchorHead = anchorHeadResult.rows[0];
      if (!terminal || !persistedAnchorHead || Number(persistedAnchorHead.epoch) !== previousAnchorEpoch
        || persistedAnchorHead.anchor_hash !== previousAnchorHash
        || terminal.anchor_hash !== anchorDecision.anchorHash
        || terminal.anchor_payload.epoch !== this.options.expectedTerminalAnchor.epoch
        || terminal.bundle_hash !== this.options.expectedTerminalAnchor.bundleHash
        || bundleHead.bundle_hash !== this.options.expectedTerminalAnchor.bundleHash
        || Number(bundleHead.epoch) !== this.options.expectedTerminalAnchor.epoch)
        throw new Error('independent_roster_terminal_anchor_mismatch');
      await Promise.all([historyClient.query('COMMIT'), anchorClient.query('COMMIT')]);
      return verifyRecoveryAnchorTrustRosterHistory({ ...this.options, rosterHistory,
        expectedCurrentBundleEpoch: this.options.expectedTerminalAnchor.epoch,
        expectedCurrentBundleHash: this.options.expectedTerminalAnchor.bundleHash });
    } catch (error) {
      try { await historyClient.query('ROLLBACK'); } catch { historyDestroy = true; }
      if (anchorClient) { try { await anchorClient.query('ROLLBACK'); } catch { anchorDestroy = true; } }
      throw error;
    } finally {
      historyClient.release(historyDestroy);
      anchorClient?.release(anchorDestroy);
    }
  }

  /** Read-only confirmation after an ambiguous store COMMIT. It never repeats either append. */
  async reconcileAmbiguousCommit(input: RecoveryGovernanceRosterHistoryPersistInput): Promise<'APPLIED' | 'CONFLICT'> {
    const reader = new RecoveryGovernanceRosterHistoryPostgresReader({ ...this.options,
      expectedTerminalAnchor: input.terminalAnchor });
    try {
      const result = await reader.loadVerifiedRosterHistory();
      if (result.status === 'VERIFIED' && result.currentBundleEpoch === input.terminalAnchor.epoch
        && result.currentBundleHash === input.terminalAnchor.bundleHash
        && result.verifiedRosterEpochs === input.rosterHistory.length) return 'APPLIED';
    } catch { /* Any incomplete or conflicting cross-store state remains unresolved. */ }
    return 'CONFLICT';
  }
}


export interface RecoveryGovernanceRosterHistoryPostgresWriterOptions extends Omit<RecoveryGovernanceRosterHistoryPostgresOptions, 'expectedTerminalAnchor'> {
  now: string;
}
export interface RecoveryGovernanceRosterHistoryPersistInput {
  rosterHistory: readonly { bundle: SignedRecoveryGovernanceSignerBundle }[];
  terminalAnchor: SignedRecoveryGovernanceRosterTerminalAnchor;
  expectedPreviousBundleEpoch: number;
  expectedPreviousBundleHash: string;
  expectedPreviousAnchorEpoch: number;
  expectedPreviousAnchorHash: string;
}
export class RecoveryGovernanceRosterHistoryCommitOutcomeUnknownError extends Error {
  constructor(readonly store: 'HISTORY' | 'ANCHOR', readonly authorityId: string, readonly epoch: number, options?: ErrorOptions) {
    super(`Governance roster ${store.toLowerCase()} COMMIT outcome is unknown; perform read-only reconciliation before retrying.`, options);
    this.name = 'RecoveryGovernanceRosterHistoryCommitOutcomeUnknownError';
  }
}

async function beginDurableWrite(client: PoolClient): Promise<void> {
  await client.query('BEGIN');
  await client.query("SET LOCAL synchronous_commit = 'remote_apply'");
  const config = await client.query<{ synchronous_commit: string; archive_mode: string; archive_command: string; wal_level: string; synchronous_standby_names: string }>(
    `SELECT current_setting('synchronous_commit') AS synchronous_commit, current_setting('archive_mode') AS archive_mode,
      current_setting('archive_command') AS archive_command, current_setting('wal_level') AS wal_level,
      current_setting('synchronous_standby_names') AS synchronous_standby_names`);
  const row = config.rows[0];
  if (!row || row.synchronous_commit !== 'remote_apply' || row.archive_mode === 'off' || !row.archive_command.trim()
    || !['replica', 'logical'].includes(row.wal_level) || !row.synchronous_standby_names.trim())
    throw new Error('roster_history_durability_configuration_unsafe');
  const replicas = await client.query<{ state: string; sync_state: string }>(
    `SELECT state, sync_state FROM pg_stat_replication`);
  if (!replicas.rows.some((item) => item.state === 'streaming' && item.sync_state === 'sync'))
    throw new Error('roster_history_synchronous_standby_unavailable');
  const primary = await client.query<{ in_recovery: boolean }>('SELECT pg_is_in_recovery() AS in_recovery');
  if (primary.rows[0]?.in_recovery !== false) throw new Error('roster_history_write_requires_primary');
}

/** Two-store append: persist the complete signed roster chain first, then its offline-root-signed terminal anchor. */
export class RecoveryGovernanceRosterHistoryPostgresWriter {
  constructor(private readonly options: RecoveryGovernanceRosterHistoryPostgresWriterOptions) {}

  async persist(input: RecoveryGovernanceRosterHistoryPersistInput): Promise<'ADVANCED' | 'IDEMPOTENT_REPLAY'> {
    const anchor = input.terminalAnchor;
    const anchorDecision = verifyRecoveryGovernanceRosterTerminalAnchor({ anchor, authority: this.options.authority,
      pinnedRootKeyId: this.options.pinnedRootKeyId, pinnedRootPublicKeyPem: this.options.pinnedRootPublicKeyPem, now: this.options.now });
    if (anchorDecision.status !== 'VERIFIED' || anchor.epoch !== input.rosterHistory.length
      || anchor.epoch !== input.expectedPreviousBundleEpoch + 1
      || anchor.bundleHash !== hashRecoveryGovernanceSignerBundle(input.rosterHistory[input.rosterHistory.length - 1]?.bundle)
      || anchor.previousAnchorHash !== input.expectedPreviousAnchorHash
      || Date.parse(anchor.issuedAt) < Date.parse(input.rosterHistory[input.rosterHistory.length - 1]?.bundle.issuedAt ?? '')
      || input.expectedPreviousAnchorEpoch !== input.expectedPreviousBundleEpoch
      || !HASH.test(input.expectedPreviousBundleHash) || !HASH.test(input.expectedPreviousAnchorHash))
      throw new Error(`roster_history_persist_input_invalid:${anchorDecision.errors.join(',')}`);
    const verified = verifyRecoveryAnchorTrustRosterHistory({ ...this.options, rosterHistory: input.rosterHistory,
      expectedCurrentBundleEpoch: anchor.epoch, expectedCurrentBundleHash: anchor.bundleHash });
    if (verified.status !== 'VERIFIED') throw new Error(`roster_history_persist_chain_rejected:${verified.errors.join(',')}`);
    const historyClient = await this.options.historyPool.connect(); let historyDestroy = false; let historyCommitAttempted = false;
    let anchorClient: PoolClient | undefined; let anchorDestroy = false; let anchorCommitAttempted = false;
    try {
      anchorClient = await this.options.independentAnchorPool.connect();
      if (await endpoint(historyClient) === await endpoint(anchorClient))
        throw new Error('roster_history_and_terminal_anchor_endpoints_must_differ');
      await beginDurableWrite(historyClient);
      const [bundleRows, bundleHeadRows] = await Promise.all([
        historyClient.query<{ epoch: string; bundle_hash: string; previous_bundle_hash: string; bundle_payload: SignedRecoveryGovernanceSignerBundle }>(
          `SELECT epoch::text, bundle_hash, previous_bundle_hash, bundle_payload FROM recovery_governance_roster_bundles WHERE authority_id = $1 ORDER BY epoch ASC`,
          [this.options.authority.authorityId]),
        historyClient.query<{ epoch: string; bundle_hash: string }>(
          `SELECT epoch::text, bundle_hash FROM recovery_governance_roster_heads WHERE authority_id = $1`, [this.options.authority.authorityId]),
      ]);
      const prefixMatches = bundleRows.rows.length === input.expectedPreviousBundleEpoch
        && bundleRows.rows.every((row, index) => Number(row.epoch) === index + 1
          && row.bundle_payload.epoch === index + 1
          && row.bundle_hash === hashRecoveryGovernanceSignerBundle(row.bundle_payload)
          && row.bundle_hash === hashRecoveryGovernanceSignerBundle(input.rosterHistory[index]?.bundle)
          && row.previous_bundle_hash === input.rosterHistory[index]?.bundle.previousBundleHash);
      const currentBundleHead = bundleHeadRows.rows[0];
      const currentBundleEpoch = currentBundleHead ? Number(currentBundleHead.epoch) : 0;
      const currentBundleHash = currentBundleHead?.bundle_hash ?? ZERO;
      const exactFullHistory = bundleRows.rows.length === input.rosterHistory.length
        && bundleRows.rows.every((row, index) => Number(row.epoch) === index + 1
          && row.bundle_payload.epoch === index + 1
          && row.bundle_hash === hashRecoveryGovernanceSignerBundle(row.bundle_payload)
          && row.bundle_hash === hashRecoveryGovernanceSignerBundle(input.rosterHistory[index]?.bundle)
          && row.previous_bundle_hash === input.rosterHistory[index]?.bundle.previousBundleHash)
        && currentBundleEpoch === anchor.epoch && currentBundleHash === anchor.bundleHash;
      if (!exactFullHistory) {
        if (!prefixMatches || currentBundleEpoch !== input.expectedPreviousBundleEpoch
          || currentBundleHash !== input.expectedPreviousBundleHash) throw new Error('roster_history_persist_prefix_conflict');
        for (const proof of input.rosterHistory.slice(input.expectedPreviousBundleEpoch)) {
          const bundle = proof.bundle;
          await historyClient.query(`SELECT append_recovery_governance_roster_bundle($1::varchar, $2::bigint,
            $3::varchar, $4::varchar, $5::jsonb, $6::bigint, $7::varchar)`,
            [bundle.authorityId, bundle.epoch, hashRecoveryGovernanceSignerBundle(bundle), bundle.previousBundleHash,
              JSON.stringify(bundle), input.expectedPreviousBundleEpoch + (input.rosterHistory.indexOf(proof) - input.expectedPreviousBundleEpoch),
              input.rosterHistory[input.rosterHistory.indexOf(proof) - 1]?.bundle
                ? hashRecoveryGovernanceSignerBundle(input.rosterHistory[input.rosterHistory.indexOf(proof) - 1].bundle) : ZERO]);
        }
      }
      historyCommitAttempted = true;
      await historyClient.query('COMMIT');
    } catch (error) {
      if (historyCommitAttempted) { historyDestroy = true; throw new RecoveryGovernanceRosterHistoryCommitOutcomeUnknownError('HISTORY', this.options.authority.authorityId, anchor.epoch, { cause: error }); }
      try { await historyClient.query('ROLLBACK'); } catch { historyDestroy = true; }
      throw error;
    } finally { historyClient.release(historyDestroy); }

    try {
      await beginDurableWrite(anchorClient!);
      const [anchorRows, anchorHeadRows] = await Promise.all([
        anchorClient!.query<{ epoch: string; bundle_hash: string; previous_anchor_hash: string; anchor_hash: string; anchor_payload: SignedRecoveryGovernanceRosterTerminalAnchor }>(
          `SELECT epoch::text, bundle_hash, previous_anchor_hash, anchor_hash, anchor_payload FROM recovery_governance_roster_terminal_anchors WHERE authority_id = $1 ORDER BY epoch ASC`,
          [this.options.authority.authorityId]),
        anchorClient!.query<{ epoch: string; anchor_hash: string }>(
          `SELECT epoch::text, anchor_hash FROM recovery_governance_roster_terminal_anchor_heads WHERE authority_id = $1`,
          [this.options.authority.authorityId]),
      ]);
      let previousAnchorHash = ZERO;
      let anchorHistoryValid = true;
      for (const [index, row] of anchorRows.rows.entries()) {
        const persistedDecision = verifyRecoveryGovernanceRosterTerminalAnchor({ anchor: row.anchor_payload,
          authority: this.options.authority, pinnedRootKeyId: this.options.pinnedRootKeyId,
          pinnedRootPublicKeyPem: this.options.pinnedRootPublicKeyPem, now: this.options.now });
        if (Number(row.epoch) !== index + 1 || row.anchor_payload.epoch !== Number(row.epoch)
          || row.anchor_payload.previousAnchorHash !== previousAnchorHash
          || row.previous_anchor_hash !== previousAnchorHash
          || row.anchor_payload.bundleHash !== row.bundle_hash
          || row.anchor_hash !== persistedDecision.anchorHash || persistedDecision.status !== 'VERIFIED'
          || row.bundle_hash !== hashRecoveryGovernanceSignerBundle(input.rosterHistory[index]?.bundle)) {
          anchorHistoryValid = false; break;
        }
        previousAnchorHash = persistedDecision.anchorHash;
      }
      if (!anchorHistoryValid) throw new Error('persisted_roster_terminal_anchor_chain_invalid');
      const exact = anchorRows.rows.length === anchor.epoch
        && anchorRows.rows.every((row, index) => Number(row.epoch) === index + 1
          && row.anchor_hash === hashRecoveryGovernanceRosterTerminalAnchor(row.anchor_payload));
      const currentAnchorHead = anchorHeadRows.rows[0];
      if (!(exact && Number(currentAnchorHead?.epoch ?? 0) === anchor.epoch
        && currentAnchorHead?.anchor_hash === anchorDecision.anchorHash)) {
        if (Number(currentAnchorHead?.epoch ?? 0) !== input.expectedPreviousAnchorEpoch
          || (currentAnchorHead?.anchor_hash ?? ZERO) !== input.expectedPreviousAnchorHash
          || anchorRows.rows.length !== input.expectedPreviousAnchorEpoch)
          throw new Error('roster_terminal_anchor_persist_prefix_conflict');
        await anchorClient!.query(`SELECT append_recovery_governance_roster_terminal_anchor($1::varchar, $2::bigint,
          $3::varchar, $4::varchar, $5::varchar, $6::jsonb, $7::bigint, $8::varchar)`,
          [anchor.authorityId, anchor.epoch, anchor.bundleHash, anchor.previousAnchorHash, anchorDecision.anchorHash,
            JSON.stringify(anchor), input.expectedPreviousAnchorEpoch, input.expectedPreviousAnchorHash]);
      }
      anchorCommitAttempted = true;
      await anchorClient!.query('COMMIT');
      return exact ? 'IDEMPOTENT_REPLAY' : 'ADVANCED';
    } catch (error) {
      if (anchorCommitAttempted) { anchorDestroy = true; throw new RecoveryGovernanceRosterHistoryCommitOutcomeUnknownError('ANCHOR', this.options.authority.authorityId, anchor.epoch, { cause: error }); }
      try { await anchorClient!.query('ROLLBACK'); } catch { anchorDestroy = true; }
      throw error;
    } finally { anchorClient?.release(anchorDestroy); }
  }
}
