import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import type { RecoveryAuthorityContract } from './deletion-governance-recovery-authority-contract.js';
import { recoveryWitnessPublicKeyFingerprint } from './deletion-governance-recovery-witness-registry.js';
import type { Pool, PoolClient, QueryResultRow } from 'pg';

const EVENT_DOMAIN = 'KARBANCO:RECOVERY-ANCHOR-TRUST-EVENT:V1\\n';
const HASH_DOMAIN = 'KARBANCO:RECOVERY-ANCHOR-TRUST-HASH:V1\\n';
const MAX_EVENTS = 10_000; const MAX_KEYS = 256; const MAX_APPROVALS = 16;
const ZERO = '0'.repeat(64); const HASH = /^[a-f0-9]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type RecoveryAnchorTrustAction = 'REGISTER' | 'SUSPEND' | 'REINSTATE' | 'ROTATE' | 'REVOKE';
export interface RecoveryAnchorTrustApproval { signerKeyId: string; signatureBase64: string }
export interface RecoveryAnchorTrustEvent {
  version: 1 | 2; eventId: string; authorityId: string; generation: number; previousEventHash: string;
  governanceBundleEpoch?: number; governanceBundleHash?: string;
  action: RecoveryAnchorTrustAction; keyId: string; occurredAt: string; reasonCode: string;
  previousKeyFingerprint: string | null; nextKeyId: string | null; nextPublicKeyPem: string | null;
  approvals: readonly RecoveryAnchorTrustApproval[];
}
export interface RecoveryAnchorTrustGovernanceSigner { keyId: string; publicKeyPem: string; active: boolean }
export interface RecoveryAnchorTrustKeyRecord {
  keyId: string; publicKeyPem: string; fingerprint: string; registeredAt: string;
  status: 'ACTIVE' | 'SUSPENDED' | 'REVOKED'; revokedAt: string | null;
  validityIntervals: Array<{ from: string; until: string | null }>;
}
export interface RecoveryAnchorTrustRegistrySnapshot {
  authorityId: string; generation: number; headHash: string; evaluatedAt: string;
  keys: readonly RecoveryAnchorTrustKeyRecord[];
}
export interface RecoveryAnchorTrustRegistryInput {
  authority: RecoveryAuthorityContract; events: readonly RecoveryAnchorTrustEvent[];
  governanceSigners: readonly RecoveryAnchorTrustGovernanceSigner[];
  governanceSignersForEvent?: (event: RecoveryAnchorTrustEvent) => readonly RecoveryAnchorTrustGovernanceSigner[] | undefined;
  minimumApprovals: number;
  expectedGeneration: number; expectedHeadHash: string; now: string;
}
export interface RecoveryAnchorTrustRegistryDecision {
  status: 'VERIFIED' | 'REJECTED'; registry: RecoveryAnchorTrustRegistrySnapshot | null;
  historicalSigners: Array<{ keyId: string; publicKeyPem: string }>; // Verification only; not authorization for new anchors.
  activeSigners: Array<{ keyId: string; publicKeyPem: string; active: true }>;
  acceptedEventIds: string[]; errors: string[]; auditEventId: string; auditRecordHash: string;
  automaticMutationAllowed: false; replayAllowed: false; deletionAllowed: false; releaseAllowed: false;
}
function canonical(event: RecoveryAnchorTrustEvent): string {
  return JSON.stringify({ version: event.version, eventId: event.eventId, authorityId: event.authorityId,
    generation: event.generation, previousEventHash: event.previousEventHash, action: event.action,
    keyId: event.keyId, occurredAt: new Date(event.occurredAt).toISOString(), reasonCode: event.reasonCode,
    previousKeyFingerprint: event.previousKeyFingerprint, nextKeyId: event.nextKeyId,
    ...(event.version === 2 ? { governanceBundleEpoch: event.governanceBundleEpoch, governanceBundleHash: event.governanceBundleHash } : {}),
    nextPublicKeyFingerprint: event.nextPublicKeyPem ? recoveryWitnessPublicKeyFingerprint(event.nextPublicKeyPem) : null });
}
export function signableRecoveryAnchorTrustEvent(event: RecoveryAnchorTrustEvent): string { return EVENT_DOMAIN + canonical(event); }
export function hashRecoveryAnchorTrustEvent(event: RecoveryAnchorTrustEvent): string {
  const approvals = [...event.approvals].map((item) => ({ signerKeyId: item.signerKeyId,
    signatureBase64: item.signatureBase64 })).sort((a, b) => a.signerKeyId.localeCompare(b.signerKeyId));
  return createHash('sha256').update(HASH_DOMAIN).update(JSON.stringify({ event: canonical(event), approvals })).digest('hex');
}
export function createRecoveryAnchorTrustApproval(event: RecoveryAnchorTrustEvent, signerKeyId: string, privateKeyPem: string): RecoveryAnchorTrustApproval {
  return { signerKeyId, signatureBase64: sign(null, Buffer.from(signableRecoveryAnchorTrustEvent(event)), createPrivateKey(privateKeyPem)).toString('base64') };
}
function rejected(errors: string[]): RecoveryAnchorTrustRegistryDecision {
  const stable = [...new Set(errors)].sort(); const audit = { status: 'REJECTED', errors: stable };
  const auditEventId = createHash('sha256').update(HASH_DOMAIN).update(JSON.stringify(audit)).digest('hex');
  return { status: 'REJECTED', registry: null, historicalSigners: [], activeSigners: [], acceptedEventIds: [], errors: stable,
    auditEventId, auditRecordHash: createHash('sha256').update(HASH_DOMAIN).update(auditEventId).update(JSON.stringify(audit)).digest('hex'),
    automaticMutationAllowed: false, replayAllowed: false, deletionAllowed: false, releaseAllowed: false };
}
/** Reconstructs the anchor-key trust registry from its signed, quorum-approved append-only event chain. */
export function evaluateRecoveryAnchorTrustRegistry(input: RecoveryAnchorTrustRegistryInput): RecoveryAnchorTrustRegistryDecision {
  const errors: string[] = []; const keys = new Map<string, RecoveryAnchorTrustKeyRecord>();
  const governanceFingerprints = new Set<string>();
  const seenIds = new Set<string>(); const seenHashes = new Set<string>(); const signerIds = new Set<string>();
  if (!input?.authority?.active || input.authority.contractVersion !== 1) errors.push('authority_inactive_or_invalid');
  if (!Array.isArray(input?.events) || input.events.length > MAX_EVENTS) errors.push('trust_event_count_invalid');
  if (!Array.isArray(input?.governanceSigners) || input.governanceSigners.length > MAX_APPROVALS) errors.push('governance_signer_set_invalid');
  if (!Number.isSafeInteger(input?.minimumApprovals) || input.minimumApprovals < 2 || input.minimumApprovals > MAX_APPROVALS
    || !Number.isSafeInteger(input?.expectedGeneration) || input.expectedGeneration < 0
    || !HASH.test(input?.expectedHeadHash ?? '') || !Number.isFinite(Date.parse(input?.now ?? ''))) errors.push('trust_policy_invalid');
  for (const signer of input?.governanceSigners ?? []) {
    if (!signer?.active || !signer.keyId?.trim() || signerIds.has(signer.keyId)) { errors.push('governance_signer_identity_invalid'); continue; }
    signerIds.add(signer.keyId);
    if (!input.authority.allowedSignerKeyIds.includes(signer.keyId)) errors.push('governance_signer_not_authorized');
    try {
      if (createPublicKey(signer.publicKeyPem).asymmetricKeyType !== 'ed25519') errors.push('governance_signer_key_invalid');
      const fingerprint = recoveryWitnessPublicKeyFingerprint(signer.publicKeyPem);
      if (governanceFingerprints.has(fingerprint)) errors.push('governance_signer_public_key_reused');
      governanceFingerprints.add(fingerprint);
    } catch { errors.push('governance_signer_key_invalid'); }
  }
  if (errors.length) return rejected(errors);
  let generation = 0; let headHash = ZERO; let previousTime = Number.NEGATIVE_INFINITY;
  for (const event of input.events) {
    try {
      if (!event || ![1, 2].includes(event.version) || (event.version === 2 && (!Number.isSafeInteger(event.governanceBundleEpoch)
        || (event.governanceBundleEpoch ?? 0) < 1 || !HASH.test(event.governanceBundleHash ?? ''))) || !UUID.test(event.eventId) || !/^[a-zA-Z0-9._:-]{1,128}$/.test(event.keyId)
        || (event.nextKeyId !== null && !/^[a-zA-Z0-9._:-]{1,128}$/.test(event.nextKeyId))
        || event.authorityId !== input.authority.authorityId
        || !Number.isSafeInteger(event.generation) || event.generation !== generation + 1
        || event.previousEventHash !== headHash || !Number.isFinite(Date.parse(event.occurredAt))
        || Date.parse(event.occurredAt) < previousTime || Date.parse(event.occurredAt) > Date.parse(input.now)
        || !/^[a-z0-9._-]{1,160}$/.test(event.reasonCode) || !Array.isArray(event.approvals)
        || event.approvals.length < input.minimumApprovals || event.approvals.length > MAX_APPROVALS
        || seenIds.has(event.eventId)) { errors.push('trust_event_structure_or_chain_invalid'); break; }
      const unsigned = { ...event, approvals: [] } as RecoveryAnchorTrustEvent;
      const signed = new Set<string>(); const usedKeys = new Set<string>();
      const eventSignerRoster = input.governanceSignersForEvent?.(event) ?? (event.version === 1 ? input.governanceSigners : undefined);
      if (!eventSignerRoster || eventSignerRoster.length < input.minimumApprovals || eventSignerRoster.length > MAX_APPROVALS) {
        errors.push('trust_event_roster_epoch_unavailable'); break;
      }
      for (const approval of event.approvals) {
        const trusted = eventSignerRoster.find((item) => item.keyId === approval.signerKeyId && item.active);
        if (!trusted || signed.has(approval.signerKeyId)) { errors.push('trust_event_approval_identity_invalid'); break; }
        const fingerprint = recoveryWitnessPublicKeyFingerprint(trusted.publicKeyPem);
        if (usedKeys.has(fingerprint)) { errors.push('trust_event_approval_key_reused'); break; }
        const signature = Buffer.from(approval.signatureBase64, 'base64');
        if (signature.length !== 64 || !verify(null, Buffer.from(signableRecoveryAnchorTrustEvent(unsigned)),
          createPublicKey(trusted.publicKeyPem), signature)) { errors.push('trust_event_approval_signature_invalid'); break; }
        signed.add(approval.signerKeyId); usedKeys.add(fingerprint);
      }
      if (errors.length) break;
      const eventHash = hashRecoveryAnchorTrustEvent(event);
      if (!HASH.test(eventHash) || seenHashes.has(eventHash)) { errors.push('trust_event_hash_invalid_or_duplicate'); break; }
      const current = keys.get(event.keyId);
      if (event.action === 'REGISTER') {
        if (current || !event.nextKeyId || event.nextKeyId !== event.keyId || !event.nextPublicKeyPem
          || event.previousKeyFingerprint !== null || keys.size >= MAX_KEYS) { errors.push('anchor_key_registration_invalid'); break; }
        const fingerprint = recoveryWitnessPublicKeyFingerprint(event.nextPublicKeyPem);
        if ([...keys.values()].some((key) => key.fingerprint === fingerprint)) { errors.push('anchor_key_public_key_reused'); break; }
        keys.set(event.keyId, { keyId: event.keyId, publicKeyPem: event.nextPublicKeyPem, fingerprint,
          registeredAt: event.occurredAt, status: 'ACTIVE', revokedAt: null, validityIntervals: [{ from: event.occurredAt, until: null }] });
      } else if (!current || current.status === 'REVOKED') { errors.push('anchor_key_transition_target_invalid'); break; }
      else if (event.action === 'SUSPEND') {
        if (current.status !== 'ACTIVE' || event.nextKeyId !== null || event.nextPublicKeyPem !== null
          || event.previousKeyFingerprint !== current.fingerprint) { errors.push('anchor_key_suspend_invalid'); break; }
        current.status = 'SUSPENDED'; const interval = current.validityIntervals[current.validityIntervals.length - 1];
        if (interval.until !== null) { errors.push('anchor_key_interval_invalid'); break; } interval.until = event.occurredAt;
      } else if (event.action === 'REINSTATE') {
        if (current.status !== 'SUSPENDED' || event.nextKeyId !== null || event.nextPublicKeyPem !== null
          || event.previousKeyFingerprint !== current.fingerprint) { errors.push('anchor_key_reinstate_invalid'); break; }
        current.status = 'ACTIVE'; current.validityIntervals.push({ from: event.occurredAt, until: null });
      } else if (event.action === 'ROTATE') {
        if (current.status !== 'ACTIVE' || !event.nextKeyId || !event.nextPublicKeyPem || event.nextKeyId === event.keyId
          || event.previousKeyFingerprint !== current.fingerprint || keys.has(event.nextKeyId) || keys.size >= MAX_KEYS) {
          errors.push('anchor_key_rotation_invalid'); break;
        }
        const fingerprint = recoveryWitnessPublicKeyFingerprint(event.nextPublicKeyPem);
        if ([...keys.values()].some((key) => key.fingerprint === fingerprint)) { errors.push('anchor_key_public_key_reused'); break; }
        const interval = current.validityIntervals[current.validityIntervals.length - 1];
        if (interval.until !== null) { errors.push('anchor_key_interval_invalid'); break; } interval.until = event.occurredAt;
        current.status = 'REVOKED'; current.revokedAt = event.occurredAt;
        keys.set(event.nextKeyId, { keyId: event.nextKeyId, publicKeyPem: event.nextPublicKeyPem, fingerprint,
          registeredAt: event.occurredAt, status: 'ACTIVE', revokedAt: null, validityIntervals: [{ from: event.occurredAt, until: null }] });
      } else if (event.action === 'REVOKE') {
        if (event.nextKeyId !== null || event.nextPublicKeyPem !== null || event.previousKeyFingerprint !== current.fingerprint) {
          errors.push('anchor_key_revocation_invalid'); break;
        }
        current.status = 'REVOKED'; current.revokedAt = event.occurredAt;
        const interval = current.validityIntervals[current.validityIntervals.length - 1];
        if (interval.until === null) interval.until = event.occurredAt;
      } else { errors.push('anchor_key_action_invalid'); break; }
      generation = event.generation; headHash = eventHash; previousTime = Date.parse(event.occurredAt);
      seenIds.add(event.eventId); seenHashes.add(eventHash);
    } catch { errors.push('trust_event_cryptographic_validation_failed'); break; }
  }
  if (generation !== input.expectedGeneration || headHash !== input.expectedHeadHash) errors.push('trust_registry_head_anchor_mismatch');
  if (errors.length) return rejected(errors);
  const registry: RecoveryAnchorTrustRegistrySnapshot = { authorityId: input.authority.authorityId, generation, headHash,
    evaluatedAt: new Date(input.now).toISOString(), keys: [...keys.values()].sort((a, b) => a.keyId.localeCompare(b.keyId)) };
  const historicalSigners = registry.keys.map((key) => ({ keyId: key.keyId, publicKeyPem: key.publicKeyPem }));
  const activeSigners = registry.keys.filter((key) => key.status === 'ACTIVE').map((key) => ({ keyId: key.keyId, publicKeyPem: key.publicKeyPem, active: true as const }));
  const audit = { authorityId: registry.authorityId, generation, headHash, keys: registry.keys.map(({ keyId, fingerprint, status, revokedAt }) => ({ keyId, fingerprint, status, revokedAt })) };
  const auditEventId = createHash('sha256').update(HASH_DOMAIN).update(JSON.stringify(audit)).digest('hex');
  return { status: 'VERIFIED', registry, historicalSigners, activeSigners, acceptedEventIds: input.events.map((event) => event.eventId), errors: [],
    auditEventId, auditRecordHash: createHash('sha256').update(HASH_DOMAIN).update(auditEventId).update(JSON.stringify(audit)).digest('hex'),
    automaticMutationAllowed: false, replayAllowed: false, deletionAllowed: false, releaseAllowed: false };
}

/** Only permits a newly issued anchor when its key is currently ACTIVE and the issuance time is inside an active interval. */
export function isRecoveryAnchorKeyValidAt(registry: RecoveryAnchorTrustRegistrySnapshot, keyId: string, issuedAt: string): boolean {
  const key = registry.keys.find((item) => item.keyId === keyId); const at = Date.parse(issuedAt);
  return Boolean(key && Number.isFinite(at) && key.validityIntervals.some((interval) => at >= Date.parse(interval.from)
    && (interval.until === null || at < Date.parse(interval.until))));
}

export interface RecoveryAnchorTrustRosterHistoryProvider {
  loadVerifiedRosterHistory(): Promise<{
    status: 'VERIFIED' | 'REJECTED';
    errors: string[];
    resolveSignersForEvent: (event: RecoveryAnchorTrustEvent) => readonly RecoveryAnchorTrustGovernanceSigner[] | undefined;
  }>;
}

export interface RecoveryAnchorTrustPostgresReaderOptions {
  pool: Pool; authority: RecoveryAuthorityContract; governanceSigners: readonly RecoveryAnchorTrustGovernanceSigner[];
  rosterHistoryProvider: RecoveryAnchorTrustRosterHistoryProvider;
  minimumApprovals: number; expectedGeneration: number; expectedHeadHash: string; now: string;
}
interface TrustEventRow extends QueryResultRow {
  event_id: string; authority_id: string; generation: string; previous_event_hash: string;
  event_hash: string; action: string; key_id: string; occurred_at: string; event_payload: RecoveryAnchorTrustEvent;
  governance_bundle_epoch: string | null; governance_bundle_hash: string | null;
}
/** Reads the durable trust ledger from a primary using a read-only repeatable-read snapshot and an external head anchor. */
export class RecoveryAnchorTrustPostgresReader {
  constructor(private readonly options: RecoveryAnchorTrustPostgresReaderOptions) {}
  async loadAndVerify(): Promise<RecoveryAnchorTrustRegistryDecision> {
    const rosterTrust = await this.options.rosterHistoryProvider.loadVerifiedRosterHistory();
    if (rosterTrust.status !== 'VERIFIED') throw new Error(`anchor_trust_roster_history_unavailable:${rosterTrust.errors.join(',')}`);
    const client: PoolClient = await this.options.pool.connect(); let destroy = false;
    try {
      const primary = await client.query<{ in_recovery: boolean }>('SELECT pg_is_in_recovery() AS in_recovery');
      if (primary.rows[0]?.in_recovery !== false) throw new Error('anchor_trust_registry_requires_primary');
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const confirmedPrimary = await client.query<{ in_recovery: boolean }>('SELECT pg_is_in_recovery() AS in_recovery');
      if (confirmedPrimary.rows[0]?.in_recovery !== false) throw new Error('anchor_trust_registry_primary_changed');
      const [eventsResult, headResult] = await Promise.all([
        client.query<TrustEventRow>(`SELECT event_id::text, authority_id, generation::text, previous_event_hash,
          event_hash, action, key_id, occurred_at::text, event_payload, governance_bundle_epoch::text, governance_bundle_hash
          FROM recovery_anchor_trust_events
          WHERE authority_id = $1 ORDER BY generation ASC LIMIT 10001`, [this.options.authority.authorityId]),
        client.query<{ generation: string; event_id: string; event_hash: string }>(`SELECT generation::text, event_id::text, event_hash
          FROM recovery_anchor_trust_heads WHERE authority_id = $1`, [this.options.authority.authorityId]),
      ]);
      if (eventsResult.rows.length > MAX_EVENTS) throw new Error('anchor_trust_registry_history_limit_exceeded');
      const events: RecoveryAnchorTrustEvent[] = eventsResult.rows.map((row) => {
        const event = row.event_payload;
        if (event.eventId !== row.event_id || event.authorityId !== row.authority_id
          || event.generation !== Number(row.generation) || event.previousEventHash !== row.previous_event_hash
          || event.action !== row.action || event.keyId !== row.key_id
          || Date.parse(event.occurredAt) !== Date.parse(row.occurred_at)
          || (event.version === 2 && (Number(row.governance_bundle_epoch) !== event.governanceBundleEpoch
            || row.governance_bundle_hash !== event.governanceBundleHash))
          || (event.version === 1 && (row.governance_bundle_epoch !== null || row.governance_bundle_hash !== null))
          || hashRecoveryAnchorTrustEvent(event) !== row.event_hash)
          throw new Error('anchor_trust_registry_row_payload_mismatch');
        return event;
      });
      const head = headResult.rows[0];
      const actualGeneration = head ? Number(head.generation) : 0;
      const actualHash = head?.event_hash ?? ZERO;
      if (actualGeneration !== this.options.expectedGeneration || actualHash !== this.options.expectedHeadHash
        || (events.length > 0 && (events[events.length - 1].eventId !== head?.event_id
          || events[events.length - 1].generation !== actualGeneration))
        || (events.length === 0 && head)) throw new Error('anchor_trust_registry_external_head_mismatch');
      await client.query('COMMIT');
      return evaluateRecoveryAnchorTrustRegistry({ authority: this.options.authority, events,
        governanceSigners: this.options.governanceSigners, governanceSignersForEvent: rosterTrust.resolveSignersForEvent,
        minimumApprovals: this.options.minimumApprovals,
        expectedGeneration: this.options.expectedGeneration, expectedHeadHash: this.options.expectedHeadHash, now: this.options.now });
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch { destroy = true; }
      throw error;
    } finally { client.release(destroy); }
  }
}

export class RecoveryAnchorTrustCommitOutcomeUnknownError extends Error {
  readonly name = 'RecoveryAnchorTrustCommitOutcomeUnknownError';
  constructor(readonly authorityId: string, readonly finalGeneration: number, readonly finalHeadHash: string) {
    super('Anchor trust registry COMMIT outcome is unknown; reconcile the authoritative anchor database before any retry.');
  }
}
export interface RecoveryAnchorTrustPostgresWriterOptions {
  pool: Pool; governanceSigners: readonly RecoveryAnchorTrustGovernanceSigner[];
  rosterHistoryProvider: RecoveryAnchorTrustRosterHistoryProvider;
  minimumApprovals: number; now: string;
}
export interface RecoveryAnchorTrustAppendInput {
  authority: RecoveryAuthorityContract; events: readonly RecoveryAnchorTrustEvent[];
  expectedGeneration: number; expectedHeadHash: string;
}
/** Verifies a quorum-approved batch before opening a transaction, then atomically persists it with SQL CAS. */
export class RecoveryAnchorTrustPostgresWriter {
  constructor(private readonly options: RecoveryAnchorTrustPostgresWriterOptions) {}
  async append(input: RecoveryAnchorTrustAppendInput): Promise<'ADVANCED' | 'IDEMPOTENT_REPLAY'> {
    const rosterTrust = await this.options.rosterHistoryProvider.loadVerifiedRosterHistory();
    if (rosterTrust.status !== 'VERIFIED') throw new Error(`anchor_trust_roster_history_unavailable:${rosterTrust.errors.join(',')}`);
    if (!input.events.length || input.events.length > MAX_EVENTS || input.events.length <= input.expectedGeneration
      || input.expectedGeneration < 0 || !HASH.test(input.expectedHeadHash))
      throw new Error('anchor_trust_append_history_or_head_invalid');
    const finalGeneration = input.events.length;
    const finalHash = hashRecoveryAnchorTrustEvent(input.events[input.events.length - 1]);
    const prefixHash = input.expectedGeneration === 0 ? ZERO
      : hashRecoveryAnchorTrustEvent(input.events[input.expectedGeneration - 1]);
    if (prefixHash !== input.expectedHeadHash) throw new Error('anchor_trust_append_external_prefix_anchor_mismatch');
    const verification = evaluateRecoveryAnchorTrustRegistry({ authority: input.authority, events: input.events,
      governanceSigners: this.options.governanceSigners, governanceSignersForEvent: rosterTrust.resolveSignersForEvent,
      minimumApprovals: this.options.minimumApprovals,
      expectedGeneration: finalGeneration, expectedHeadHash: finalHash, now: this.options.now });
    if (verification.status !== 'VERIFIED') throw new Error(`anchor_trust_batch_rejected:${verification.errors.join(',')}`);
    const client = await this.options.pool.connect(); let destroy = false; let commitAttempted = false;
    try {
      const primary = await client.query<{ in_recovery: boolean }>('SELECT pg_is_in_recovery() AS in_recovery');
      if (primary.rows[0]?.in_recovery !== false) throw new Error('anchor_trust_writer_requires_primary');
      await client.query('BEGIN');
      await client.query("SET LOCAL synchronous_commit = 'remote_apply'");
      const readiness = await client.query<{ synchronous_commit: string; archive_mode: string; wal_level: string; synchronous_standby_names: string }>(
        `SELECT current_setting('synchronous_commit') AS synchronous_commit, current_setting('archive_mode') AS archive_mode,
          current_setting('wal_level') AS wal_level, current_setting('synchronous_standby_names') AS synchronous_standby_names`);
      const config = readiness.rows[0];
      if (config?.synchronous_commit !== 'remote_apply' || config.archive_mode !== 'on'
        || !['replica', 'logical'].includes(config.wal_level) || !config.synchronous_standby_names.trim())
        throw new Error('anchor_trust_writer_durability_configuration_unsafe');
      const replicas = await client.query<{ state: string; sync_state: string }>('SELECT state, sync_state FROM pg_stat_replication');
      if (!replicas.rows.some((replica) => replica.state === 'streaming' && ['sync', 'quorum'].includes(replica.sync_state)))
        throw new Error('anchor_trust_writer_synchronous_standby_unavailable');
      const headResult = await client.query<{ generation: string; event_hash: string }>(
        `SELECT generation::text, event_hash FROM recovery_anchor_trust_heads WHERE authority_id = $1 FOR UPDATE`, [input.authority.authorityId]);
      const head = headResult.rows[0]; const currentGeneration = head ? Number(head.generation) : 0;
      const currentHash = head?.event_hash ?? ZERO;
      const persisted = await client.query<{ event_id: string; generation: string; event_hash: string }>(
        `SELECT event_id::text, generation::text, event_hash FROM recovery_anchor_trust_events
          WHERE authority_id = $1 ORDER BY generation ASC`, [input.authority.authorityId]);
      const exactHistory = persisted.rows.length === input.events.length && persisted.rows.every((row, index) => {
        const event = input.events[index];
        return event && row.event_id === event.eventId && Number(row.generation) === event.generation
          && row.event_hash === hashRecoveryAnchorTrustEvent(event);
      });
      if (exactHistory && currentGeneration === finalGeneration && currentHash === finalHash) {
        commitAttempted = true; await client.query('COMMIT'); return 'IDEMPOTENT_REPLAY';
      }
      const exactPrefix = persisted.rows.length === input.expectedGeneration && persisted.rows.every((row, index) => {
        const event = input.events[index];
        return event && row.event_id === event.eventId && Number(row.generation) === event.generation
          && row.event_hash === hashRecoveryAnchorTrustEvent(event);
      });
      if (!exactPrefix || currentGeneration !== input.expectedGeneration || currentHash !== input.expectedHeadHash)
        throw new Error('anchor_trust_append_expected_head_or_history_conflict');
      let generation = currentGeneration; let previousHash = currentHash;
      for (const event of input.events.slice(input.expectedGeneration)) {
        const eventHash = hashRecoveryAnchorTrustEvent(event);
        await client.query(`SELECT append_recovery_anchor_trust_event($1::uuid, $2::varchar, $3::bigint,
          $4::varchar, $5::varchar, $6::varchar, $7::varchar, $8::timestamptz, $9::jsonb,
          $10::bigint, $11::varchar)`, [event.eventId, event.authorityId, event.generation, event.previousEventHash,
          eventHash, event.action, event.keyId, event.occurredAt, JSON.stringify(event), generation, previousHash]);
        generation = event.generation; previousHash = eventHash;
      }
      commitAttempted = true; await client.query('COMMIT'); return 'ADVANCED';
    } catch (error) {
      if (commitAttempted) {
        destroy = true;
        throw new RecoveryAnchorTrustCommitOutcomeUnknownError(input.authority.authorityId, finalGeneration, finalHash);
      }
      try { await client.query('ROLLBACK'); } catch { destroy = true; }
      throw error;
    } finally { client.release(destroy); }
  }

  /** Read-only reconciliation after an ambiguous COMMIT. It never retries the append. */
  async reconcileAmbiguousCommit(input: RecoveryAnchorTrustAppendInput): Promise<'APPLIED' | 'NOT_APPLIED' | 'CONFLICT'> {
    if (!input.events.length) return 'CONFLICT';
    const finalGeneration = input.events.length;
    const finalHash = hashRecoveryAnchorTrustEvent(input.events[input.events.length - 1]);
    const readerFor = (expectedGeneration: number, expectedHeadHash: string) => new RecoveryAnchorTrustPostgresReader({
      pool: this.options.pool, authority: input.authority, governanceSigners: this.options.governanceSigners,
      rosterHistoryProvider: this.options.rosterHistoryProvider, minimumApprovals: this.options.minimumApprovals, expectedGeneration, expectedHeadHash, now: this.options.now });
    try {
      const final = await readerFor(finalGeneration, finalHash).loadAndVerify();
      if (final.status === 'VERIFIED' && final.acceptedEventIds.length === input.events.length
        && final.acceptedEventIds.every((id, index) => id === input.events[index].eventId)) return 'APPLIED';
    } catch { /* Try the exact pre-append head; no writes or retries are performed. */ }
    try {
      const prefix = await readerFor(input.expectedGeneration, input.expectedHeadHash).loadAndVerify();
      if (prefix.status === 'VERIFIED' && prefix.registry?.generation === input.expectedGeneration
        && prefix.registry.headHash === input.expectedHeadHash) return 'NOT_APPLIED';
    } catch { /* Neither exact state is present; report conflict. */ }
    return 'CONFLICT';
  }

}
