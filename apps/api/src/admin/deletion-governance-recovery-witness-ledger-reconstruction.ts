import { createHash } from 'node:crypto';
import { evaluateRecoveryWitnessLifecycleGovernance, hashRecoveryWitnessLifecycleEvent,
  type RecoveryWitnessLifecycleEvent, type RecoveryWitnessLifecycleGovernanceDecision,
  type TrustedRecoveryWitnessGovernanceSigner } from './deletion-governance-recovery-witness-lifecycle-governance.js';
import type { RecoveryAuthorityContract } from './deletion-governance-recovery-authority-contract.js';
import type { RecoveryWitnessRegistryPolicy } from './deletion-governance-recovery-witness-registry.js';

const GENESIS = '0'.repeat(64);
const HASH = /^[a-f0-9]{64}$/;
const MAX_EVENTS = 256;
const SNAPSHOT_DOMAIN = 'KARBANCO:RECOVERY-WITNESS-REGISTRY-GENESIS:V1\\n';
const AUDIT_DOMAIN = 'KARBANCO:RECOVERY-WITNESS-LEDGER-RECONSTRUCTION:V1\\n';

export interface RecoveryWitnessLedgerPersistedEvent {
  eventId: string;
  authorityId: string;
  generation: number;
  witnessId: string;
  action: RecoveryWitnessLifecycleEvent['action'];
  previousEventHash: string;
  eventHash: string;
  occurredAt: string;
  eventPayload: RecoveryWitnessLifecycleEvent;
}
export interface RecoveryWitnessLedgerHeadAnchor {
  authorityId: string;
  generation: number;
  eventId: string;
  eventHash: string;
}
export type RecoveryWitnessLedgerReconstructionStatus =
  | 'VERIFIED' | 'CHAIN_EMPTY' | 'CHAIN_TOO_LARGE' | 'AUTHORITY_MISMATCH'
  | 'GENESIS_SNAPSHOT_MISMATCH' | 'MALFORMED_EVENT' | 'DUPLICATE_EVENT'
  | 'GENERATION_GAP' | 'PARENT_HASH_MISMATCH' | 'EVENT_HASH_MISMATCH'
  | 'GOVERNANCE_INVALID' | 'ANCHOR_MISSING' | 'CHAIN_BEHIND_ANCHOR'
  | 'CHAIN_AHEAD_OF_ANCHOR' | 'ANCHOR_HASH_MISMATCH' | 'ANCHOR_EVENT_MISMATCH' | 'DATABASE_HEAD_MISSING';

export interface RecoveryWitnessLedgerReconstructionInput {
  authority: RecoveryAuthorityContract;
  genesisRegistry: RecoveryWitnessRegistryPolicy;
  expectedGenesisRegistryHash: string;
  events: readonly RecoveryWitnessLedgerPersistedEvent[];
  trustedSigners: readonly TrustedRecoveryWitnessGovernanceSigner[];
  minimumApprovals: number;
  now: string;
  anchor: RecoveryWitnessLedgerHeadAnchor | null;
}
export interface RecoveryWitnessLedgerReconstructionResult {
  status: RecoveryWitnessLedgerReconstructionStatus;
  authorityId: string;
  generation: number;
  headHash: string;
  headEventId: string | null;
  registry: RecoveryWitnessRegistryPolicy | null;
  acceptedEventIds: string[];
  auditEventId: string;
  auditRecordHash: string;
  governanceDecision: RecoveryWitnessLifecycleGovernanceDecision | null;
  errors: string[];
  automaticMutationAllowed: false;
  replayAllowed: false;
  deletionAllowed: false;
  releaseAllowed: false;
}

function canonicalRegistry(registry: RecoveryWitnessRegistryPolicy): string {
  return JSON.stringify({ authorityId: registry.authorityId, evaluatedAt: new Date(registry.evaluatedAt).toISOString(),
    entries: [...registry.entries].sort((a, b) => a.witness.witnessId.localeCompare(b.witness.witnessId)).map((entry) => ({
      witness: { active: entry.witness.active, authorityId: entry.witness.authorityId, keyId: entry.witness.keyId,
        publicKeyPem: entry.witness.publicKeyPem, witnessId: entry.witness.witnessId },
      status: entry.status, registeredAt: new Date(entry.registeredAt).toISOString(),
      expiresAt: entry.expiresAt === null ? null : new Date(entry.expiresAt).toISOString(),
      revokedAt: entry.revokedAt === null ? null : new Date(entry.revokedAt).toISOString(),
    })) });
}
export function hashRecoveryWitnessLedgerGenesisRegistry(registry: RecoveryWitnessRegistryPolicy): string {
  return createHash('sha256').update(SNAPSHOT_DOMAIN).update(canonicalRegistry(registry)).digest('hex');
}

function result(input: RecoveryWitnessLedgerReconstructionInput, status: RecoveryWitnessLedgerReconstructionStatus,
  errors: string[], generation = 0, headHash = GENESIS, headEventId: string | null = null,
  registry: RecoveryWitnessRegistryPolicy | null = null, acceptedEventIds: string[] = [],
  decision: RecoveryWitnessLifecycleGovernanceDecision | null = null): RecoveryWitnessLedgerReconstructionResult {
  const audit = { authorityId: input?.authority?.authorityId ?? '', status, generation, headHash, headEventId,
    errors: [...new Set(errors)].sort(), acceptedEventIds };
  const auditEventId = createHash('sha256').update(AUDIT_DOMAIN).update(JSON.stringify(audit)).digest('hex');
  const auditRecordHash = createHash('sha256').update(AUDIT_DOMAIN).update(auditEventId).update(JSON.stringify(audit)).digest('hex');
  return { status, authorityId: audit.authorityId, generation, headHash, headEventId, registry, acceptedEventIds,
    auditEventId, auditRecordHash, governanceDecision: decision, errors: audit.errors,
    automaticMutationAllowed: false, replayAllowed: false, deletionAllowed: false, releaseAllowed: false };
}

/** Read-only reconstruction from a trusted genesis registry snapshot and the complete ordered event chain. */
export function reconstructRecoveryWitnessRegistryFromLedger(
  input: RecoveryWitnessLedgerReconstructionInput,
): RecoveryWitnessLedgerReconstructionResult {
  if (!input?.authority?.active || input.authority.contractVersion !== 1
    || input.genesisRegistry?.authorityId !== input.authority.authorityId
    || !Array.isArray(input.events)) return result(input, 'AUTHORITY_MISMATCH', ['authority_or_input_invalid']);
  if (input.events.length === 0) return result(input, 'CHAIN_EMPTY', ['lifecycle_history_empty']);
  if (input.events.length > MAX_EVENTS) return result(input, 'CHAIN_TOO_LARGE', ['lifecycle_history_exceeds_bounded_reconstruction']);
  if (!HASH.test(input.expectedGenesisRegistryHash ?? '')
    || hashRecoveryWitnessLedgerGenesisRegistry(input.genesisRegistry) !== input.expectedGenesisRegistryHash.toLowerCase())
    return result(input, 'GENESIS_SNAPSHOT_MISMATCH', ['genesis_registry_snapshot_hash_mismatch']);

  const ids = new Set<string>(); const generations = new Set<number>(); const hashes = new Set<string>();
  let expectedGeneration = 1; let expectedParent = GENESIS;
  for (let index = 0; index < input.events.length; index += 1) {
    const row = input.events[index]; const event = row?.eventPayload;
    if (!row || !event || row.authorityId !== input.authority.authorityId || event.authorityId !== row.authorityId)
      return result(input, 'AUTHORITY_MISMATCH', [`event_${index}_authority_mismatch`], expectedGeneration - 1, expectedParent);
    if (ids.has(row.eventId) || generations.has(row.generation) || hashes.has(row.eventHash))
      return result(input, 'DUPLICATE_EVENT', [`event_${index}_duplicate_identity_generation_or_hash`], expectedGeneration - 1, expectedParent);
    if (!Number.isSafeInteger(row.generation) || row.generation !== expectedGeneration || event.generation !== row.generation)
      return result(input, 'GENERATION_GAP', [`event_${index}_generation_not_contiguous`], expectedGeneration - 1, expectedParent);
    if (row.previousEventHash !== expectedParent || event.previousEventHash.toLowerCase() !== expectedParent)
      return result(input, 'PARENT_HASH_MISMATCH', [`event_${index}_parent_hash_mismatch`], expectedGeneration - 1, expectedParent);
    if (row.eventId !== event.eventId || row.witnessId !== event.witnessId || row.action !== event.action
      || Date.parse(row.occurredAt) !== Date.parse(event.occurredAt))
      return result(input, 'MALFORMED_EVENT', [`event_${index}_column_payload_mismatch`], expectedGeneration - 1, expectedParent);
    let computedHash: string;
    try { computedHash = hashRecoveryWitnessLifecycleEvent(event); }
    catch { return result(input, 'MALFORMED_EVENT', [`event_${index}_payload_canonicalization_failed`], expectedGeneration - 1, expectedParent); }
    if (!HASH.test(row.eventHash) || computedHash !== row.eventHash)
      return result(input, 'EVENT_HASH_MISMATCH', [`event_${index}_event_hash_mismatch`], expectedGeneration - 1, expectedParent);
    ids.add(row.eventId); generations.add(row.generation); hashes.add(row.eventHash);
    expectedGeneration += 1; expectedParent = computedHash;
  }

  const governanceDecision = evaluateRecoveryWitnessLifecycleGovernance({ authority: input.authority,
    registry: input.genesisRegistry, events: input.events.map((row) => row.eventPayload), trustedSigners: input.trustedSigners,
    expectedGeneration: 0, expectedHeadHash: GENESIS, minimumApprovals: input.minimumApprovals, now: input.now });
  if (governanceDecision.status !== 'ACCEPTED' || !governanceDecision.registry)
    return result(input, 'GOVERNANCE_INVALID', governanceDecision.errors, input.events.length,
      expectedParent, input.events[input.events.length - 1]?.eventId ?? null, null, [], governanceDecision);

  const terminal = input.events[input.events.length - 1];
  if (!input.anchor) return result(input, 'ANCHOR_MISSING', ['independent_head_anchor_missing'], input.events.length,
    expectedParent, terminal.eventId, governanceDecision.registry, governanceDecision.acceptedEventIds, governanceDecision);
  if (input.anchor.authorityId !== input.authority.authorityId)
    return result(input, 'AUTHORITY_MISMATCH', ['anchor_authority_mismatch'], input.events.length, expectedParent,
      terminal.eventId, governanceDecision.registry, governanceDecision.acceptedEventIds, governanceDecision);
  if (input.anchor.generation > input.events.length)
    return result(input, 'CHAIN_BEHIND_ANCHOR', ['ledger_chain_behind_independent_anchor'], input.events.length,
      expectedParent, terminal.eventId, governanceDecision.registry, governanceDecision.acceptedEventIds, governanceDecision);
  if (input.anchor.generation < input.events.length)
    return result(input, 'CHAIN_AHEAD_OF_ANCHOR', ['ledger_chain_ahead_of_independent_anchor'], input.events.length,
      expectedParent, terminal.eventId, governanceDecision.registry, governanceDecision.acceptedEventIds, governanceDecision);
  if (input.anchor.eventHash !== expectedParent)
    return result(input, 'ANCHOR_HASH_MISMATCH', ['independent_anchor_hash_differs_from_ledger_head'], input.events.length,
      expectedParent, terminal.eventId, governanceDecision.registry, governanceDecision.acceptedEventIds, governanceDecision);
  if (input.anchor.eventId !== terminal.eventId)
    return result(input, 'ANCHOR_EVENT_MISMATCH', ['independent_anchor_event_id_differs_from_ledger_head'], input.events.length,
      expectedParent, terminal.eventId, governanceDecision.registry, governanceDecision.acceptedEventIds, governanceDecision);

  return result(input, 'VERIFIED', [], input.events.length, expectedParent, terminal.eventId,
    governanceDecision.registry, governanceDecision.acceptedEventIds, governanceDecision);
}

import type { Pool, PoolClient, QueryResultRow } from 'pg';

interface PersistedLedgerRow extends QueryResultRow {
  event_id: string; authority_id: string; generation: string; witness_id: string; action: RecoveryWitnessLifecycleEvent['action'];
  previous_event_hash: string; event_hash: string; occurred_at: Date | string; event_payload: RecoveryWitnessLifecycleEvent;
}
interface PersistedLedgerHead extends QueryResultRow {
  authority_id: string; generation: string; event_id: string; event_hash: string;
}

/** Loads a bounded, consistent ledger snapshot in a read-only repeatable-read transaction, then reconstructs it. */
export async function readAndReconstructRecoveryWitnessLedger(pool: Pool,
  input: Omit<RecoveryWitnessLedgerReconstructionInput, 'events'>): Promise<RecoveryWitnessLedgerReconstructionResult> {
  const client: PoolClient = await pool.connect(); let transactionOpen = false; let destroy = false;
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'); transactionOpen = true;
    const headResult = await client.query<PersistedLedgerHead>(`SELECT authority_id, generation::text, event_id::text, event_hash
      FROM recovery_witness_lifecycle_heads WHERE authority_id = $1`, [input.authority.authorityId]);
    const eventResult = await client.query<PersistedLedgerRow>(`SELECT event_id::text, authority_id, generation::text,
      witness_id, action, previous_event_hash, event_hash, occurred_at, event_payload
      FROM recovery_witness_lifecycle_events WHERE authority_id = $1 ORDER BY generation ASC LIMIT $2`,
    [input.authority.authorityId, MAX_EVENTS + 1]);
    await client.query('COMMIT'); transactionOpen = false;

    const head = headResult.rows[0];
    if (!head && eventResult.rows.length > 0)
      return result({ ...input, events: [] }, 'DATABASE_HEAD_MISSING', ['ledger_events_exist_without_head_projection']);
    if (head && input.anchor && (head.authority_id !== input.anchor.authorityId
      || Number(head.generation) !== input.anchor.generation || head.event_id !== input.anchor.eventId
      || head.event_hash !== input.anchor.eventHash))
      return result({ ...input, events: [] }, 'ANCHOR_HASH_MISMATCH', ['database_head_differs_from_independent_anchor']);
    if (!head && input.anchor && input.anchor.generation > 0)
      return result({ ...input, events: [] }, 'CHAIN_BEHIND_ANCHOR', ['database_head_missing_but_independent_anchor_non_genesis']);

    const events: RecoveryWitnessLedgerPersistedEvent[] = eventResult.rows.map((row) => ({
      eventId: row.event_id, authorityId: row.authority_id, generation: Number(row.generation), witnessId: row.witness_id,
      action: row.action, previousEventHash: row.previous_event_hash, eventHash: row.event_hash,
      occurredAt: row.occurred_at instanceof Date ? row.occurred_at.toISOString() : new Date(row.occurred_at).toISOString(),
      eventPayload: row.event_payload,
    }));
    return reconstructRecoveryWitnessRegistryFromLedger({ ...input, events });
  } catch (error) {
    if (transactionOpen) { try { await client.query('ROLLBACK'); transactionOpen = false; } catch { destroy = true; } }
    throw error;
  } finally { client.release(destroy); }
}