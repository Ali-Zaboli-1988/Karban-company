import { describe, expect, it } from 'vitest';
import {
  buildCanonicalDeletionLedgerSnapshot,
  hashCanonicalDeletionLedgerSnapshot,
  readCanonicalDeletionLedgerSnapshot,
} from './deletion-governance-canonical-ledger-snapshot.js';

const timestamp = '2026-12-26T00:00:00.123456Z';
function row(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    reservation_id: '00000000-0000-4000-8000-000000000001',
    deletion_request_id: '00000000-0000-4000-8000-000000000002',
    approval_id: '00000000-0000-4000-8000-000000000003',
    request_version: 1,
    approval_hash: 'a'.repeat(64),
    nonce_hash: 'b'.repeat(64),
    reserved_at: timestamp,
    created_at: timestamp,
    ...overrides,
  };
}

describe('canonical deletion replay ledger snapshot — Stage 208', () => {
  it('produces stable canonical JSON and SHA-256 for identical ordered rows', () => {
    const first = buildCanonicalDeletionLedgerSnapshot([row('00000000-0000-4000-8000-000000000004')]);
    const second = buildCanonicalDeletionLedgerSnapshot([row('00000000-0000-4000-8000-000000000004')]);
    expect(second.canonicalJson).toBe(first.canonicalJson);
    expect(second.snapshotHash).toBe(first.snapshotHash);
    expect(first.snapshotHash).toBe(hashCanonicalDeletionLedgerSnapshot(first.canonicalJson));
  });

  it('preserves PostgreSQL microsecond timestamp precision', () => {
    const snapshot = buildCanonicalDeletionLedgerSnapshot([row('00000000-0000-4000-8000-000000000004')]);
    expect(snapshot.records[0]?.reservedAt).toBe(timestamp);
  });

  it('rejects malformed digests, request versions and noncanonical timestamps', () => {
    expect(() => buildCanonicalDeletionLedgerSnapshot([row('x', { approval_hash: 'bad' })])).toThrow('malformed SHA-256');
    expect(() => buildCanonicalDeletionLedgerSnapshot([row('x', { request_version: 0 })])).toThrow('invalid request version');
    expect(() => buildCanonicalDeletionLedgerSnapshot([row('x', { reserved_at: '2026-12-26T00:00:00.123Z' })])).toThrow('canonical UTC microsecond');
  });

  it('changes the snapshot hash when any ledger field changes', () => {
    const first = buildCanonicalDeletionLedgerSnapshot([row('00000000-0000-4000-8000-000000000004')]);
    const changed = buildCanonicalDeletionLedgerSnapshot([row('00000000-0000-4000-8000-000000000004', { approval_hash: 'c'.repeat(64) })]);
    expect(changed.snapshotHash).not.toBe(first.snapshotHash);
  });

  it('returns a deterministic empty-ledger snapshot', () => {
    const snapshot = buildCanonicalDeletionLedgerSnapshot([]);
    expect(snapshot.recordCount).toBe(0);
    expect(snapshot.records).toEqual([]);
    expect(snapshot.snapshotHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it('reads in one repeatable-read read-only transaction and releases its client', async () => {
    const calls: string[] = [];
    let released = false;
    const client = {
      query: async (sql: string) => {
        calls.push(sql);
        if (sql.startsWith('SELECT')) return { rows: [row('00000000-0000-4000-8000-000000000004')] };
        return { rows: [] };
      },
      release: () => { released = true; },
    };
    const pool = { connect: async () => client };
    const snapshot = await readCanonicalDeletionLedgerSnapshot(pool as never);
    expect(snapshot.recordCount).toBe(1);
    expect(calls[0]).toBe('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    expect(calls[1]).toMatch(/^SELECT/);
    expect(calls[2]).toBe('COMMIT');
    expect(released).toBe(true);
  });

  it('rolls back and releases the client when the read fails', async () => {
    const calls: string[] = [];
    let released = false;
    const client = {
      query: async (sql: string) => {
        calls.push(sql);
        if (sql.startsWith('SELECT')) throw new Error('read failed');
        return { rows: [] };
      },
      release: () => { released = true; },
    };
    await expect(readCanonicalDeletionLedgerSnapshot({ connect: async () => client } as never)).rejects.toThrow('read failed');
    expect(calls).toContain('ROLLBACK');
    expect(released).toBe(true);
  });

  it('never enables mutation, replay, deletion or release', () => {
    expect(buildCanonicalDeletionLedgerSnapshot([])).toMatchObject({
      automaticMutationAllowed: false,
      replayAllowed: false,
      deletionAllowed: false,
      releaseAllowed: false,
    });
  });
});