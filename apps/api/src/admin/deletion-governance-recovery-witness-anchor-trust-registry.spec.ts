import { generateKeyPairSync, randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import type { RecoveryAuthorityContract } from './deletion-governance-recovery-authority-contract.js';
import { createRecoveryAnchorTrustApproval, evaluateRecoveryAnchorTrustRegistry,
  hashRecoveryAnchorTrustEvent, isRecoveryAnchorKeyValidAt, RecoveryAnchorTrustPostgresReader,
  RecoveryAnchorTrustPostgresWriter, RecoveryAnchorTrustCommitOutcomeUnknownError,
  type RecoveryAnchorTrustEvent, type RecoveryAnchorTrustGovernanceSigner } from './deletion-governance-recovery-witness-anchor-trust-registry.js';
import { recoveryWitnessPublicKeyFingerprint } from './deletion-governance-recovery-witness-registry.js';

const authority: RecoveryAuthorityContract = { authorityId: 'anchor-trust-stage-226', contractVersion: 1,
  active: true, minimumWitnesses: 1, allowedWitnessIds: ['witness-a'],
  allowedSignerKeyIds: ['gov-a', 'gov-b', 'gov-c'], createdAt: '2026-12-20T00:00:00.000Z' };
const pairs = [generateKeyPairSync('ed25519'), generateKeyPairSync('ed25519'), generateKeyPairSync('ed25519')];
const governanceSigners: RecoveryAnchorTrustGovernanceSigner[] = pairs.map((pair, index) => ({ keyId: `gov-${String.fromCharCode(97 + index)}`,
  publicKeyPem: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString(), active: true }));
const rosterHistoryProvider = { loadVerifiedRosterHistory: async () => ({ status: 'VERIFIED' as const, errors: [],
  resolveSignersForEvent: () => undefined }) };
const anchorA = generateKeyPairSync('ed25519'); const anchorB = generateKeyPairSync('ed25519');
const pem = (pair: ReturnType<typeof generateKeyPairSync>) => pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
function event(action: RecoveryAnchorTrustEvent['action'], keyId: string, generation: number, previousEventHash: string,
  occurredAt: string, previousKeyFingerprint: string | null, nextKeyId: string | null, nextPublicKeyPem: string | null): RecoveryAnchorTrustEvent {
  return { version: 1, eventId: randomUUID(), authorityId: authority.authorityId, generation, previousEventHash,
    action, keyId, occurredAt, reasonCode: `trust.${action.toLowerCase()}`, previousKeyFingerprint,
    nextKeyId, nextPublicKeyPem, approvals: [] };
}
function signEvent(value: RecoveryAnchorTrustEvent): RecoveryAnchorTrustEvent {
  value.approvals = pairs.slice(0, 2).map((pair, index) => createRecoveryAnchorTrustApproval(value, `gov-${index ? 'b' : 'a'}`,
    pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()));
  return value;
}
type ActionSpec = [RecoveryAnchorTrustEvent['action'], string, string, string | null, string | null, string | null];
function chain(actions: ActionSpec[]) {
  const events: RecoveryAnchorTrustEvent[] = []; let previous = '0'.repeat(64);
  for (const [action, keyId, occurredAt, previousFingerprint, nextKeyId, nextPublicKeyPem] of actions) {
    const next = signEvent(event(action, keyId, events.length + 1, previous, occurredAt, previousFingerprint, nextKeyId, nextPublicKeyPem));
    events.push(next); previous = hashRecoveryAnchorTrustEvent(next);
  }
  return { events, headHash: previous };
}
function evaluate(events: RecoveryAnchorTrustEvent[], headHash: string) {
  return evaluateRecoveryAnchorTrustRegistry({ authority, events, governanceSigners, minimumApprovals: 2,
    expectedGeneration: events.length, expectedHeadHash: headHash, now: '2026-12-26T00:00:00.000Z' });
}
const registerA: ActionSpec = ['REGISTER', 'anchor-a', '2026-12-21T00:00:00.000Z', null, 'anchor-a', pem(anchorA)];

describe('independent anchor trust registry — Stage 226', () => {
  it('registers a key through a two-of-three governance quorum and verifies trust snapshot', () => {
    const c = chain([registerA]); const result = evaluate(c.events, c.headHash);
    expect(result.status).toBe('VERIFIED'); expect(result.activeSigners.map((x) => x.keyId)).toEqual(['anchor-a']);
    expect(result.registry?.keys[0]).toMatchObject({ status: 'ACTIVE', keyId: 'anchor-a' });
    expect(result.automaticMutationAllowed).toBe(false);
  });
  it('supports suspend and reinstate while preserving separate validity intervals', () => {
    const c = chain([registerA,
      ['SUSPEND', 'anchor-a', '2026-12-22T00:00:00.000Z', null, null, null],
      ['REINSTATE', 'anchor-a', '2026-12-23T00:00:00.000Z', null, null, null]]);
    c.events[1].previousKeyFingerprint = c.events[0].nextPublicKeyPem ? (awaitFingerprint(c.events[0].nextPublicKeyPem)) : null;
    c.events[2].previousKeyFingerprint = c.events[1].previousKeyFingerprint;
    resignChain(c.events);
    const result = evaluate(c.events, hashRecoveryAnchorTrustEvent(c.events[2]));
    expect(result.status).toBe('VERIFIED'); expect(result.registry?.keys[0].validityIntervals).toHaveLength(2);
    expect(isRecoveryAnchorKeyValidAt(result.registry!, 'anchor-a', '2026-12-22T12:00:00.000Z')).toBe(false);
    expect(isRecoveryAnchorKeyValidAt(result.registry!, 'anchor-a', '2026-12-23T12:00:00.000Z')).toBe(true);
  });
  it('rotates keys and preserves the retired key validity interval for historical signatures', () => {
    const c = chain([registerA,
      ['ROTATE', 'anchor-a', '2026-12-22T00:00:00.000Z', null, 'anchor-b', pem(anchorB)]]);
    c.events[1].previousKeyFingerprint = awaitFingerprint(pem(anchorA)); resignChain(c.events);
    const result = evaluate(c.events, hashRecoveryAnchorTrustEvent(c.events[1]));
    expect(result.status).toBe('VERIFIED'); expect(result.activeSigners.map((x) => x.keyId)).toEqual(['anchor-b']);
    expect(isRecoveryAnchorKeyValidAt(result.registry!, 'anchor-a', '2026-12-21T12:00:00.000Z')).toBe(true);
    expect(isRecoveryAnchorKeyValidAt(result.registry!, 'anchor-a', '2026-12-23T00:00:00.000Z')).toBe(false);
  });
  it('makes revocation permanent and disallows later reinstatement', () => {
    const c = chain([registerA, ['REVOKE', 'anchor-a', '2026-12-22T00:00:00.000Z', null, null, null],
      ['REINSTATE', 'anchor-a', '2026-12-23T00:00:00.000Z', null, null, null]]);
    c.events[1].previousKeyFingerprint = awaitFingerprint(pem(anchorA)); c.events[2].previousKeyFingerprint = awaitFingerprint(pem(anchorA)); resignChain(c.events);
    expect(evaluate(c.events, hashRecoveryAnchorTrustEvent(c.events[2])).status).toBe('REJECTED');
  });
  it('rejects a forged quorum signature', () => {
    const c = chain([registerA]); c.events[0].approvals = [{ ...c.events[0].approvals[0], signatureBase64: 'A'.repeat(88) }, c.events[0].approvals[1]];
    expect(evaluate(c.events, hashRecoveryAnchorTrustEvent(c.events[0])).status).toBe('REJECTED');
  });
  it('rejects reused public keys and duplicate event generations', () => {
    const c = chain([registerA, ['REGISTER', 'anchor-c', '2026-12-22T00:00:00.000Z', null, 'anchor-c', pem(anchorA)]]);
    expect(evaluate(c.events, hashRecoveryAnchorTrustEvent(c.events[1])).status).toBe('REJECTED');
    const duplicate = chain([registerA]); duplicate.events.push({ ...duplicate.events[0] });
    expect(evaluate(duplicate.events, hashRecoveryAnchorTrustEvent(duplicate.events[0])).status).toBe('REJECTED');
  });
  it('rejects a trust registry rollback or a stale expected head', () => {
    const c = chain([registerA]); expect(evaluate(c.events, 'f'.repeat(64)).status).toBe('REJECTED');
    expect(evaluate([], '0'.repeat(64)).status).toBe('VERIFIED');
  });
  it('rejects a governance quorum with duplicate signing keys', () => {
    const c = chain([registerA]); c.events[0].approvals = [c.events[0].approvals[0],
      { ...c.events[0].approvals[0], signerKeyId: 'gov-c' }];
    const duplicateGovernance = [...governanceSigners.slice(0, 2), { ...governanceSigners[2], publicKeyPem: governanceSigners[0].publicKeyPem }];
    const result = evaluateRecoveryAnchorTrustRegistry({ authority, events: c.events, governanceSigners: duplicateGovernance,
      minimumApprovals: 2, expectedGeneration: 1, expectedHeadHash: hashRecoveryAnchorTrustEvent(c.events[0]), now: '2026-12-26T00:00:00.000Z' });
    expect(result.status).toBe('REJECTED');
  });
  it('validates historical signatures against the key active interval, not current key status', () => {
    const c = chain([registerA, ['REVOKE', 'anchor-a', '2026-12-22T00:00:00.000Z', null, null, null]]);
    c.events[1].previousKeyFingerprint = awaitFingerprint(pem(anchorA)); resignChain(c.events);
    const result = evaluate(c.events, hashRecoveryAnchorTrustEvent(c.events[1]));
    expect(result.status).toBe('VERIFIED');
    expect(isRecoveryAnchorKeyValidAt(result.registry!, 'anchor-a', '2026-12-21T12:00:00.000Z')).toBe(true);
    expect(isRecoveryAnchorKeyValidAt(result.registry!, 'anchor-a', '2026-12-23T00:00:00.000Z')).toBe(false);
  });

  it('fails before database access when the mandatory durable roster provider rejects', async () => {
    const c = chain([registerA]); const connect = vi.fn();
    const unavailableProvider = { loadVerifiedRosterHistory: async () => ({ status: 'REJECTED' as const,
      errors: ['external_roster_anchor_missing'], resolveSignersForEvent: () => undefined }) };
    const pool = { connect } as unknown as Pool;
    const reader = new RecoveryAnchorTrustPostgresReader({ pool, authority, governanceSigners,
      rosterHistoryProvider: unavailableProvider, minimumApprovals: 2, expectedGeneration: 0,
      expectedHeadHash: '0'.repeat(64), now: '2026-12-26T00:00:00.000Z' });
    await expect(reader.loadAndVerify()).rejects.toThrow('roster_history_unavailable');
    const writer = new RecoveryAnchorTrustPostgresWriter({ pool, governanceSigners,
      rosterHistoryProvider: unavailableProvider, minimumApprovals: 2, now: '2026-12-26T00:00:00.000Z' });
    await expect(writer.append({ authority, events: c.events, expectedGeneration: 0,
      expectedHeadHash: '0'.repeat(64) })).rejects.toThrow('roster_history_unavailable');
    expect(connect).not.toHaveBeenCalled();
  });

  it('persists a fully verified batch through the append-only CAS function with synchronous durability', async () => {
    const c = chain([registerA]); const queries: string[] = []; const release = vi.fn();
    const client = { query: vi.fn(async (sql: string) => {
      queries.push(sql);
      if (sql.includes('pg_is_in_recovery')) return { rows: [{ in_recovery: false }] };
      if (sql.includes('current_setting')) return { rows: [{ synchronous_commit: 'remote_apply', archive_mode: 'on',
        wal_level: 'replica', synchronous_standby_names: 'ANY 1 (standby)' }] };
      if (sql.includes('pg_stat_replication')) return { rows: [{ state: 'streaming', sync_state: 'sync' }] };
      if (sql.includes('recovery_anchor_trust_heads')) return { rows: [] };
      if (sql.includes('recovery_anchor_trust_events')) return { rows: [] };
      return { rows: [] };
    }), release };
    const writer = new RecoveryAnchorTrustPostgresWriter({ pool: { connect: async () => client } as unknown as Pool,
      governanceSigners, rosterHistoryProvider, minimumApprovals: 2, now: '2026-12-26T00:00:00.000Z' });
    await expect(writer.append({ authority, events: c.events, expectedGeneration: 0, expectedHeadHash: '0'.repeat(64) })).resolves.toBe('ADVANCED');
    expect(queries).toContain("SET LOCAL synchronous_commit = 'remote_apply'");
    expect(queries.some((sql) => sql.includes('append_recovery_anchor_trust_event'))).toBe(true);
    expect(queries).toContain('COMMIT'); expect(release).toHaveBeenCalledWith(false);
  });

  it('appends only the suffix of a fully verified history after matching the persisted prefix anchor', async () => {
    const c = chain([registerA, ['SUSPEND', 'anchor-a', '2026-12-22T00:00:00.000Z', null, null, null]]);
    c.events[1].previousKeyFingerprint = awaitFingerprint(pem(anchorA)); resignChain(c.events);
    const firstHash = hashRecoveryAnchorTrustEvent(c.events[0]); const queries: string[] = []; const release = vi.fn();
    const client = { query: vi.fn(async (sql: string) => {
      queries.push(sql);
      if (sql.includes('pg_is_in_recovery')) return { rows: [{ in_recovery: false }] };
      if (sql.includes('current_setting')) return { rows: [{ synchronous_commit: 'remote_apply', archive_mode: 'on',
        wal_level: 'replica', synchronous_standby_names: 'ANY 1 (standby)' }] };
      if (sql.includes('pg_stat_replication')) return { rows: [{ state: 'streaming', sync_state: 'sync' }] };
      if (sql.includes('recovery_anchor_trust_heads')) return { rows: [{ generation: '1', event_hash: firstHash }] };
      if (sql.includes('recovery_anchor_trust_events')) return { rows: [{ event_id: c.events[0].eventId, generation: '1', event_hash: firstHash }] };
      return { rows: [] };
    }), release };
    const writer = new RecoveryAnchorTrustPostgresWriter({ pool: { connect: async () => client } as unknown as Pool,
      governanceSigners, rosterHistoryProvider, minimumApprovals: 2, now: '2026-12-26T00:00:00.000Z' });
    await expect(writer.append({ authority, events: c.events, expectedGeneration: 1, expectedHeadHash: firstHash })).resolves.toBe('ADVANCED');
    expect(queries.filter((sql) => sql.includes('append_recovery_anchor_trust_event'))).toHaveLength(1);
    expect(release).toHaveBeenCalledWith(false);
  });
  it('accepts exact full-history replay only when all rows and the persisted terminal head match', async () => {
    const c = chain([registerA]); const eventHash = hashRecoveryAnchorTrustEvent(c.events[0]); const release = vi.fn();
    const client = { query: vi.fn(async (sql: string) => {
      if (sql.includes('pg_is_in_recovery')) return { rows: [{ in_recovery: false }] };
      if (sql.includes('current_setting')) return { rows: [{ synchronous_commit: 'remote_apply', archive_mode: 'on',
        wal_level: 'replica', synchronous_standby_names: 'ANY 1 (standby)' }] };
      if (sql.includes('pg_stat_replication')) return { rows: [{ state: 'streaming', sync_state: 'sync' }] };
      if (sql.includes('recovery_anchor_trust_heads')) return { rows: [{ generation: '1', event_hash: eventHash }] };
      if (sql.includes('recovery_anchor_trust_events')) return { rows: [{ event_id: c.events[0].eventId, generation: '1', event_hash: eventHash }] };
      return { rows: [] };
    }), release };
    const writer = new RecoveryAnchorTrustPostgresWriter({ pool: { connect: async () => client } as unknown as Pool,
      governanceSigners, rosterHistoryProvider, minimumApprovals: 2, now: '2026-12-26T00:00:00.000Z' });
    await expect(writer.append({ authority, events: c.events, expectedGeneration: 0, expectedHeadHash: '0'.repeat(64) }))
      .resolves.toBe('IDEMPOTENT_REPLAY');
    expect(release).toHaveBeenCalledWith(false);
  });

  it('reconciles an ambiguous COMMIT as APPLIED using the authoritative read-only ledger', async () => {
    const c = chain([registerA]); const row = c.events[0]; const eventHash = hashRecoveryAnchorTrustEvent(row); const release = vi.fn();
    const client = { query: vi.fn(async (sql: string) => {
      if (sql.includes('pg_is_in_recovery')) return { rows: [{ in_recovery: false }] };
      if (sql.includes('FROM recovery_anchor_trust_events')) return { rows: [{ event_id: row.eventId,
        authority_id: row.authorityId, generation: '1', previous_event_hash: row.previousEventHash,
        event_hash: eventHash, action: row.action, key_id: row.keyId, occurred_at: row.occurredAt, event_payload: row, governance_bundle_epoch: null, governance_bundle_hash: null }] };
      if (sql.includes('FROM recovery_anchor_trust_heads')) return { rows: [{ generation: '1', event_id: row.eventId, event_hash: eventHash }] };
      return { rows: [] };
    }), release };
    const writer = new RecoveryAnchorTrustPostgresWriter({ pool: { connect: async () => client } as unknown as Pool,
      governanceSigners, rosterHistoryProvider, minimumApprovals: 2, now: '2026-12-26T00:00:00.000Z' });
    await expect(writer.reconcileAmbiguousCommit({ authority, events: c.events, expectedGeneration: 0,
      expectedHeadHash: '0'.repeat(64) })).resolves.toBe('APPLIED');
    expect(release).toHaveBeenCalledWith(false);
  });
  it('reconciles an ambiguous COMMIT as NOT_APPLIED only when the exact prior head remains', async () => {
    const c = chain([registerA]); const releases = [vi.fn(), vi.fn()]; let connection = 0;
    const pool = { connect: async () => {
      const release = releases[connection++];
      return { query: vi.fn(async (sql: string) => {
        if (sql.includes('pg_is_in_recovery')) return { rows: [{ in_recovery: false }] };
        if (sql.includes('FROM recovery_anchor_trust_events')) return { rows: [] };
        if (sql.includes('FROM recovery_anchor_trust_heads')) return { rows: [] };
        return { rows: [] };
      }), release };
    } };
    const writer = new RecoveryAnchorTrustPostgresWriter({ pool: pool as unknown as Pool,
      governanceSigners, rosterHistoryProvider, minimumApprovals: 2, now: '2026-12-26T00:00:00.000Z' });
    await expect(writer.reconcileAmbiguousCommit({ authority, events: c.events, expectedGeneration: 0,
      expectedHeadHash: '0'.repeat(64) })).resolves.toBe('NOT_APPLIED');
    expect(connection).toBe(2); expect(releases[0]).toHaveBeenCalledWith(false); expect(releases[1]).toHaveBeenCalledWith(false);
  });
  it('fails closed without a proven synchronous standby and rolls back', async () => {
    const c = chain([registerA]); const queries: string[] = []; const release = vi.fn();
    const client = { query: vi.fn(async (sql: string) => {
      queries.push(sql);
      if (sql.includes('pg_is_in_recovery')) return { rows: [{ in_recovery: false }] };
      if (sql.includes('current_setting')) return { rows: [{ synchronous_commit: 'remote_apply', archive_mode: 'on',
        wal_level: 'replica', synchronous_standby_names: 'ANY 1 (standby)' }] };
      if (sql.includes('pg_stat_replication')) return { rows: [] };
      return { rows: [] };
    }), release };
    const writer = new RecoveryAnchorTrustPostgresWriter({ pool: { connect: async () => client } as unknown as Pool,
      governanceSigners, rosterHistoryProvider, minimumApprovals: 2, now: '2026-12-26T00:00:00.000Z' });
    await expect(writer.append({ authority, events: c.events, expectedGeneration: 0, expectedHeadHash: '0'.repeat(64) }))
      .rejects.toThrow('synchronous_standby_unavailable');
    expect(queries).toContain('ROLLBACK'); expect(release).toHaveBeenCalledWith(false);
  });
  it('destroys the client and reports unknown outcome if COMMIT acknowledgement is lost', async () => {
    const c = chain([registerA]); const queries: string[] = []; const release = vi.fn();
    const client = { query: vi.fn(async (sql: string) => {
      queries.push(sql);
      if (sql.includes('pg_is_in_recovery')) return { rows: [{ in_recovery: false }] };
      if (sql.includes('current_setting')) return { rows: [{ synchronous_commit: 'remote_apply', archive_mode: 'on',
        wal_level: 'replica', synchronous_standby_names: 'ANY 1 (standby)' }] };
      if (sql.includes('pg_stat_replication')) return { rows: [{ state: 'streaming', sync_state: 'sync' }] };
      if (sql.includes('recovery_anchor_trust_heads')) return { rows: [] };
      if (sql.includes('recovery_anchor_trust_events')) return { rows: [] };
      if (sql === 'COMMIT') throw new Error('connection_lost_during_commit');
      return { rows: [] };
    }), release };
    const writer = new RecoveryAnchorTrustPostgresWriter({ pool: { connect: async () => client } as unknown as Pool,
      governanceSigners, rosterHistoryProvider, minimumApprovals: 2, now: '2026-12-26T00:00:00.000Z' });
    await expect(writer.append({ authority, events: c.events, expectedGeneration: 0, expectedHeadHash: '0'.repeat(64) }))
      .rejects.toBeInstanceOf(RecoveryAnchorTrustCommitOutcomeUnknownError);
    expect(queries).not.toContain('ROLLBACK'); expect(release).toHaveBeenCalledWith(true);
  });
  it('loads and verifies the durable ledger in a primary read-only repeatable-read snapshot', async () => {
    const c = chain([registerA]); const row = c.events[0]; const queries: string[] = []; const release = vi.fn();
    const client = { query: vi.fn(async (sql: string) => {
      queries.push(sql);
      if (sql.includes('pg_is_in_recovery')) return { rows: [{ in_recovery: false }] };
      if (sql.includes('FROM recovery_anchor_trust_events')) return { rows: [{ event_id: row.eventId,
        authority_id: row.authorityId, generation: String(row.generation), previous_event_hash: row.previousEventHash,
        event_hash: hashRecoveryAnchorTrustEvent(row), action: row.action, key_id: row.keyId,
        occurred_at: row.occurredAt, event_payload: row, governance_bundle_epoch: null, governance_bundle_hash: null }] };
      if (sql.includes('FROM recovery_anchor_trust_heads')) return { rows: [{ generation: '1', event_id: row.eventId,
        event_hash: hashRecoveryAnchorTrustEvent(row) }] };
      return { rows: [] };
    }), release };
    const reader = new RecoveryAnchorTrustPostgresReader({ pool: { connect: async () => client } as unknown as Pool,
      authority, governanceSigners, rosterHistoryProvider, minimumApprovals: 2, expectedGeneration: 1,
      expectedHeadHash: hashRecoveryAnchorTrustEvent(row), now: '2026-12-26T00:00:00.000Z' });
    const result = await reader.loadAndVerify();
    expect(result.status).toBe('VERIFIED'); expect(result.activeSigners[0].keyId).toBe('anchor-a');
    expect(queries).toContain('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'); expect(queries).toContain('COMMIT');
    expect(queries.some((sql) => /\b(INSERT|UPDATE|DELETE|TRUNCATE)\b/i.test(sql))).toBe(false);
    expect(release).toHaveBeenCalledWith(false);
  });
  it('rejects a stale external high-water anchor when reading the persisted trust ledger', async () => {
    const c = chain([registerA]); const row = c.events[0]; const release = vi.fn(); const queries: string[] = [];
    const client = { query: vi.fn(async (sql: string) => {
      queries.push(sql);
      if (sql.includes('pg_is_in_recovery')) return { rows: [{ in_recovery: false }] };
      if (sql.includes('FROM recovery_anchor_trust_events')) return { rows: [{ event_id: row.eventId,
        authority_id: row.authorityId, generation: '1', previous_event_hash: row.previousEventHash,
        event_hash: hashRecoveryAnchorTrustEvent(row), action: row.action, key_id: row.keyId,
        occurred_at: row.occurredAt, event_payload: row, governance_bundle_epoch: null, governance_bundle_hash: null }] };
      if (sql.includes('FROM recovery_anchor_trust_heads')) return { rows: [{ generation: '1', event_id: row.eventId,
        event_hash: hashRecoveryAnchorTrustEvent(row) }] };
      return { rows: [] };
    }), release };
    const reader = new RecoveryAnchorTrustPostgresReader({ pool: { connect: async () => client } as unknown as Pool,
      authority, governanceSigners, rosterHistoryProvider, minimumApprovals: 2, expectedGeneration: 0,
      expectedHeadHash: '0'.repeat(64), now: '2026-12-26T00:00:00.000Z' });
    await expect(reader.loadAndVerify()).rejects.toThrow('external_head_mismatch');
    expect(queries).toContain('ROLLBACK'); expect(release).toHaveBeenCalledWith(false);
  });
});

function awaitFingerprint(key: string): string { return recoveryWitnessPublicKeyFingerprint(key); }
function resignChain(events: RecoveryAnchorTrustEvent[]): void {
  let previous = '0'.repeat(64);
  events.forEach((item, index) => {
    item.generation = index + 1; item.previousEventHash = previous; item.approvals = [];
    item.approvals = pairs.slice(0, 2).map((pair, approvalIndex) => createRecoveryAnchorTrustApproval(item,
      `gov-${approvalIndex ? 'b' : 'a'}`, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()));
    previous = hashRecoveryAnchorTrustEvent(item);
  });
}
