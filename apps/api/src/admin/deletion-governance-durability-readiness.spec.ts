import { describe, expect, it } from 'vitest';
import {
  assessDeletionReplayDurability,
  collectPostgresDurabilitySnapshot,
} from '../../scripts/audit-deletion-replay-durability.mjs';

const fullyConfigured = {
  inRecovery: false,
  walLevel: 'replica',
  archiveMode: 'on',
  archiveCommandConfigured: true,
  synchronousCommit: 'remote_apply',
  synchronousStandbyNamesConfigured: true,
  replication: [{ applicationName: 'standby-a', state: 'streaming', syncState: 'sync', flushLagKnown: true }],
  archiver: { failedCount: 0, lastArchivedAt: '2026-12-26T00:00:00.000Z' },
};

describe('deletion replay durability readiness — Stage 206', () => {
  it('never declares GO from SQL configuration alone because independent drills are not attested', () => {
    const result = assessDeletionReplayDurability(fullyConfigured);
    expect(result.status).toBe('NO_GO');
    expect(result.errors).toContain('independent_failover_drill_not_attested');
    expect(result.errors).toContain('independent_backup_restore_drill_not_attested');
    expect(result.errors).toContain('permanent_tombstone_restore_integrity_not_attested');
  });

  it('fails closed when the server is a standby rather than the authoritative primary', () => {
    const result = assessDeletionReplayDurability({ ...fullyConfigured, inRecovery: true });
    expect(result.status).toBe('NO_GO');
    expect(result.errors).toContain('not_authoritative_primary');
  });

  it('requires WAL archiving and a configured archive command', () => {
    const result = assessDeletionReplayDurability({ ...fullyConfigured, archiveMode: 'off', archiveCommandConfigured: false });
    expect(result.errors).toContain('wal_archive_not_proven_configured');
  });

  it('requires a streaming synchronous standby and safe synchronous_commit', () => {
    const noStandby = assessDeletionReplayDurability({ ...fullyConfigured, replication: [] });
    const asyncCommit = assessDeletionReplayDurability({ ...fullyConfigured, synchronousCommit: 'off' });
    expect(noStandby.errors).toContain('synchronous_standby_not_proven');
    expect(asyncCommit.errors).toContain('synchronous_commit_not_safe');
  });

  it('requires healthy archiver evidence', () => {
    const result = assessDeletionReplayDurability({ ...fullyConfigured, archiver: { failedCount: 3, lastArchivedAt: null } });
    expect(result.errors).toContain('wal_archiver_health_not_proven');
  });

  it('keeps every destructive or replay capability disabled for all outcomes', () => {
    const result = assessDeletionReplayDurability(fullyConfigured);
    expect(result).toMatchObject({ automaticMutationAllowed: false, replayAllowed: false, deletionAllowed: false, releaseAllowed: false });
  });

  it('returns NO_GO for a missing snapshot', () => {
    expect(assessDeletionReplayDurability(null).status).toBe('NO_GO');
  });

  it('collects evidence only through SELECT statements and maps PostgreSQL rows', async () => {
    const queries: string[] = [];
    const fakePool = {
      query: async (sql: string) => {
        queries.push(sql);
        if (sql.includes('pg_is_in_recovery')) return { rows: [{ in_recovery: false, wal_level: 'replica', archive_mode: 'on', archive_command_configured: true, synchronous_commit: 'remote_apply', synchronous_standby_names: 'FIRST 1 (standby-a)' }] };
        if (sql.includes('pg_stat_replication')) return { rows: [{ application_name: 'standby-a', state: 'streaming', sync_state: 'sync', flush_lag_known: true }] };
        if (sql.includes('pg_stat_archiver')) return { rows: [{ failed_count: '0', last_archived_time: '2026-12-26T00:00:00.000Z' }] };
        throw new Error('unexpected query');
      },
    };
    const snapshot = await collectPostgresDurabilitySnapshot(fakePool as never);
    expect(snapshot.replication).toHaveLength(1);
    expect(snapshot.archiver.failedCount).toBe(0);
    expect(queries).toHaveLength(3);
    expect(queries.every((query) => /^\s*SELECT/i.test(query))).toBe(true);
  });
});