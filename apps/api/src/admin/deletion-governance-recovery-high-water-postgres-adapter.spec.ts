import { generateKeyPairSync, sign } from 'node:crypto';
import type { Pool, QueryResult, QueryResultRow } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { hashRecoveryCheckpoint, type RecoveryCheckpoint, type TrustedRecoverySigner } from './deletion-governance-recovery-checkpoint-verifier.js';
import {
  RecoveryHighWaterCommitOutcomeUnknownError,
  RecoveryHighWaterNotReadyError,
  RecoveryHighWaterPostgresAdapter,
  type RecoveryHighWaterReconciliation,
} from './deletion-governance-recovery-high-water-postgres-adapter.js';

const pair = generateKeyPairSync('ed25519');
const publicKeyPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const signers: Readonly<Record<string, TrustedRecoverySigner>> = {
  'recovery-key-a': { authorityId: 'authority-a', publicKeyPem, active: true },
};
const genesis = '0'.repeat(64);
function checkpoint(): RecoveryCheckpoint {
  const value: RecoveryCheckpoint = {
    checkpointId: '11111111-1111-4111-8111-111111111111', authorityId: 'authority-a',
    generation: 1, parentHash: genesis, ledgerHash: 'a'.repeat(64),
    createdAt: '2026-12-26T00:01:00.000Z', keyId: 'recovery-key-a', signatureBase64: '',
  };
  const canonical = JSON.stringify({ authorityId: value.authorityId, checkpointId: value.checkpointId,
    createdAt: new Date(value.createdAt).toISOString(), generation: value.generation,
    keyId: value.keyId, ledgerHash: value.ledgerHash, parentHash: value.parentHash, version: 1 });
  value.signatureBase64 = sign(null, Buffer.from(`KARBANCO:RECOVERY-CHECKPOINT:V1\n${canonical}`), pair.privateKey).toString('base64');
  return value;
}
function input(value = checkpoint()) {
  return {
    checkpoint: value, trustedSigners: signers,
    observation: { observationId: '22222222-2222-4222-8222-222222222222', sourceId: 'witness-a',
      authorityId: value.authorityId, generation: value.generation,
      checkpointHash: hashRecoveryCheckpoint(value), observedAt: '2026-12-26T00:02:00.000Z' },
    currentHead: null, expectedHead: { generation: 0, checkpointHash: genesis }, history: [],
  };
}
const ready = {
  in_recovery: false, wal_level: 'replica', archive_mode: 'on', archive_command_configured: true,
  synchronous_commit: 'remote_apply', synchronous_standby_names: 'FIRST 1 (standby-a)',
  synchronous_streaming_standby_count: '1',
};
type Reply = { rows?: QueryResultRow[] };
function fakePool(handler: (sql: string, values?: unknown[]) => Promise<Reply> | Reply) {
  const queries: string[] = [];
  const client = {
    query: vi.fn(async (sql: string, values?: unknown[]) => {
      queries.push(sql);
      return await handler(sql, values) as QueryResult;
    }),
    release: vi.fn(),
  };
  const pool = { connect: vi.fn(async () => client) };
  return { adapter: new RecoveryHighWaterPostgresAdapter(pool as unknown as Pool), client, pool, queries };
}

describe('PostgreSQL recovery high-water adapter — Stage 214', () => {
  it('uses one transaction, remote_apply, primary/standby checks, append function and COMMIT', async () => {
    const fake = fakePool((sql) => {
      if (sql === 'SELECT current_setting(\'synchronous_commit\') AS synchronous_commit') return { rows: [{ synchronous_commit: 'remote_apply' }] };
      if (sql.includes('pg_is_in_recovery')) return { rows: [ready] };
      if (sql.includes('recovery_high_water_heads')) return { rows: [] };
      if (sql.includes('recovery_high_water_events')) return { rows: [] };
      if (sql.includes('append_recovery_high_water_event')) return { rows: [{ append_status: 'ADVANCED' }] };
      return { rows: [] };
    });
    const result = await fake.adapter.append(input());
    expect(result.status).toBe('ADVANCED');
    expect(fake.queries[0]).toBe('BEGIN');
    expect(fake.queries).toContain("SET LOCAL synchronous_commit = 'remote_apply'");
    expect(fake.queries.some((sql) => sql.includes('pg_stat_replication'))).toBe(true);
    expect(fake.queries.at(-1)).toBe('COMMIT');
    expect(fake.client.release).toHaveBeenCalledWith(false);
  });

  it('fails closed on a standby and never calls the append function', async () => {
    const fake = fakePool((sql) => {
      if (sql.includes('pg_is_in_recovery')) return { rows: [{ ...ready, in_recovery: true }] };
      if (sql.includes('current_setting')) return { rows: [{ synchronous_commit: 'remote_apply' }] };
      return { rows: [] };
    });
    await expect(fake.adapter.append(input())).rejects.toMatchObject({
      name: 'RecoveryHighWaterNotReadyError', reasons: ['not_authoritative_primary'],
    });
    expect(fake.queries.some((sql) => sql.includes('append_recovery_high_water_event'))).toBe(false);
    expect(fake.queries.at(-1)).toBe('ROLLBACK');
  });

  it('fails closed when synchronous replication is unavailable', async () => {
    const fake = fakePool((sql) => {
      if (sql.includes('pg_is_in_recovery')) return { rows: [{ ...ready, synchronous_streaming_standby_count: '0' }] };
      if (sql.includes('current_setting')) return { rows: [{ synchronous_commit: 'remote_apply' }] };
      return { rows: [] };
    });
    await expect(fake.adapter.append(input())).rejects.toMatchObject({
      name: 'RecoveryHighWaterNotReadyError', reasons: ['synchronous_streaming_standby_not_proven'],
    });
  });

  it('rejects an unsafe synchronous_commit setting before attempting a write', async () => {
    const fake = fakePool((sql) => {
      if (sql.includes('current_setting')) return { rows: [{ synchronous_commit: 'on' }] };
      return { rows: [] };
    });
    await expect(fake.adapter.append(input())).rejects.toBeInstanceOf(RecoveryHighWaterNotReadyError);
    expect(fake.queries.some((sql) => sql.includes('append_recovery_high_water_event'))).toBe(false);
  });

  it('destroys the connection and raises a dedicated error when COMMIT acknowledgement is lost', async () => {
    const fake = fakePool((sql) => {
      if (sql.includes('pg_is_in_recovery')) return { rows: [ready] };
      if (sql.includes('current_setting')) return { rows: [{ synchronous_commit: 'remote_apply' }] };
      if (sql.includes('recovery_high_water_heads') || sql.includes('recovery_high_water_events')) return { rows: [] };
      if (sql.includes('append_recovery_high_water_event')) return { rows: [{ append_status: 'ADVANCED' }] };
      if (sql === 'COMMIT') throw new Error('socket closed while waiting for commit acknowledgement');
      return { rows: [] };
    });
    let unknown: RecoveryHighWaterCommitOutcomeUnknownError | undefined;
    try { await fake.adapter.append(input()); } catch (error) { unknown = error as RecoveryHighWaterCommitOutcomeUnknownError; }
    expect(unknown).toBeInstanceOf(RecoveryHighWaterCommitOutcomeUnknownError);
    expect(unknown).toMatchObject({ authorityId: 'authority-a', generation: 1, checkpointId: input().checkpoint.checkpointId });
    expect(fake.client.release).toHaveBeenCalledWith(true);
    expect(fake.queries).not.toContain('ROLLBACK');
  });

  it('reconciles an ambiguous commit by reading the authoritative primary without retrying', async () => {
    const value = input().checkpoint;
    const hash = hashRecoveryCheckpoint(value);
    const fake = fakePool((sql) => {
      if (sql.includes('pg_is_in_recovery')) return { rows: [{ in_recovery: false }] };
      if (sql.includes('recovery_high_water_events')) return { rows: [{ authority_id: value.authorityId, generation: '1', checkpoint_id: value.checkpointId, checkpoint_hash: hash }] };
      if (sql.includes('recovery_high_water_heads')) return { rows: [{ authority_id: value.authorityId, generation: '1', checkpoint_id: value.checkpointId, checkpoint_hash: hash }] };
      return { rows: [] };
    });
    const error = new RecoveryHighWaterCommitOutcomeUnknownError(value.authorityId, value.checkpointId, 1, hash);
    const result: RecoveryHighWaterReconciliation = await fake.adapter.reconcileAmbiguousCommit(error);
    expect(result).toMatchObject({ status: 'APPLIED', head: { generation: 1, checkpointId: value.checkpointId, checkpointHash: hash } });
    expect(fake.queries.some((sql) => sql.includes('append_recovery_high_water_event'))).toBe(false);
  });

  it('returns NOT_APPLIED only when no event and no equal-or-newer head exist', async () => {
    const fake = fakePool((sql) => {
      if (sql.includes('pg_is_in_recovery')) return { rows: [{ in_recovery: false }] };
      return { rows: [] };
    });
    const value = input().checkpoint;
    const result = await fake.adapter.reconcileAmbiguousCommit(new RecoveryHighWaterCommitOutcomeUnknownError(
      value.authorityId, value.checkpointId, value.generation, hashRecoveryCheckpoint(value),
    ));
    expect(result.status).toBe('NOT_APPLIED');
  });
});