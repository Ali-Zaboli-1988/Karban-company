import { Pool } from 'pg';

const REQUIRED_ACK = 'READ_ONLY_AUDIT';

export function assessDeletionReplayDurability(snapshot) {
  const errors = [];
  if (!snapshot || typeof snapshot !== 'object') {
    return report(false, ['snapshot_missing'], {});
  }
  const isPrimary = snapshot.inRecovery === false;
  const walLevelSufficient = ['replica', 'logical'].includes(snapshot.walLevel);
  const archiveConfigured = snapshot.archiveMode === 'on' && snapshot.archiveCommandConfigured === true;
  const connectedSyncStandby = Array.isArray(snapshot.replication)
    && snapshot.replication.some((peer) => peer.state === 'streaming'
      && peer.syncState === 'sync'
      && peer.applicationName
      && peer.flushLagKnown === true);
  const synchronousCommit = ['on', 'remote_write', 'remote_apply'].includes(snapshot.synchronousCommit);
  const walArchiverHealthy = snapshot.archiver && snapshot.archiver.failedCount === 0
    && snapshot.archiver.lastArchivedAt !== null;

  if (!isPrimary) errors.push('not_authoritative_primary');
  if (!walLevelSufficient) errors.push('wal_level_insufficient_or_unknown');
  if (!archiveConfigured) errors.push('wal_archive_not_proven_configured');
  if (!connectedSyncStandby) errors.push('synchronous_standby_not_proven');
  if (!synchronousCommit) errors.push('synchronous_commit_not_safe');
  if (!walArchiverHealthy) errors.push('wal_archiver_health_not_proven');
  // These are external operational proofs; SQL settings cannot establish them.
  errors.push('independent_failover_drill_not_attested');
  errors.push('independent_backup_restore_drill_not_attested');
  errors.push('permanent_tombstone_restore_integrity_not_attested');

  return report(errors.length === 0, errors, {
    primaryRoleObserved: isPrimary,
    walLevelSufficient,
    walArchiveConfigured: archiveConfigured,
    synchronousStandbyObserved: connectedSyncStandby,
    synchronousCommitSafe: synchronousCommit,
    walArchiverObservedHealthy: Boolean(walArchiverHealthy),
    independentFailoverDrillAttested: false,
    independentBackupRestoreDrillAttested: false,
    tombstoneRestoreIntegrityAttested: false,
  });
}

function report(go, errors, checks) {
  return {
    status: go ? 'GO' : 'NO_GO',
    generatedAt: new Date().toISOString(),
    checks,
    errors,
    automaticMutationAllowed: false,
    replayAllowed: false,
    deletionAllowed: false,
    releaseAllowed: false,
  };
}

export async function collectPostgresDurabilitySnapshot(pool) {
  const result = await pool.query(`
    SELECT
      pg_is_in_recovery() AS in_recovery,
      current_setting('wal_level', true) AS wal_level,
      current_setting('archive_mode', true) AS archive_mode,
      CASE WHEN current_setting('archive_command', true) IS NULL THEN false
           ELSE btrim(current_setting('archive_command', true)) NOT IN ('', '(disabled)') END AS archive_command_configured,
      current_setting('synchronous_commit', true) AS synchronous_commit,
      current_setting('synchronous_standby_names', true) AS synchronous_standby_names
  `);
  const peers = await pool.query(`
    SELECT application_name, state, sync_state,
      (flush_lag IS NOT NULL) AS flush_lag_known
    FROM pg_stat_replication
  `);
  const archiver = await pool.query(`
    SELECT failed_count, last_archived_time
    FROM pg_stat_archiver
  `);
  const row = result.rows[0] ?? {};
  const archiverRow = archiver.rows[0] ?? {};
  return {
    inRecovery: row.in_recovery === true,
    walLevel: row.wal_level ?? null,
    archiveMode: row.archive_mode ?? null,
    archiveCommandConfigured: row.archive_command_configured === true,
    synchronousCommit: row.synchronous_commit ?? null,
    synchronousStandbyNamesConfigured: Boolean(row.synchronous_standby_names),
    replication: peers.rows.map((peer) => ({
      applicationName: peer.application_name,
      state: peer.state,
      syncState: peer.sync_state,
      flushLagKnown: peer.flush_lag_known === true,
    })),
    archiver: {
      failedCount: Number(archiverRow.failed_count ?? -1),
      lastArchivedAt: archiverRow.last_archived_time ?? null,
    },
  };
}

async function main() {
  if (process.env.KARBAN_READINESS_AUDIT_CONFIRM !== REQUIRED_ACK) {
    throw new Error(`Read-only audit requires KARBAN_READINESS_AUDIT_CONFIRM=${REQUIRED_ACK}.`);
  }
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required.');
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 1,
    connectionTimeoutMillis: 5000,
    application_name: 'karban-deletion-durability-readiness-audit',
    options: '-c default_transaction_read_only=on',
  });
  try {
    await pool.query('SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY');
    const snapshot = await collectPostgresDurabilitySnapshot(pool);
    const result = assessDeletionReplayDurability(snapshot);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (result.status !== 'GO') process.exitCode = 2;
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  main().catch((error) => {
    process.stderr.write(`Durability readiness audit failed: ${error instanceof Error ? error.message : 'unknown error'}\n`);
    process.exitCode = 1;
  });
}