import pg from 'pg';

const { Pool } = pg;
const email = process.env.KARBAN_MFA_RESET_EMAIL?.trim().toLowerCase();
const confirmation = process.env.KARBAN_MFA_RESET_CONFIRM;

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
  throw new Error('KARBAN_MFA_RESET_EMAIL must be a valid account email.');
}
if (confirmation !== 'RESET_MFA') {
  throw new Error(
    'Set KARBAN_MFA_RESET_CONFIRM=RESET_MFA to confirm this one-time operation.',
  );
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 1,
  connectionTimeoutMillis: 5_000,
  statement_timeout: 15_000,
  application_name: 'karban-privileged-mfa-reset',
});

async function main() {
  const client = await pool.connect();
  let inTransaction = false;
  try {
    await client.query('BEGIN');
    inTransaction = true;

    const account = await client.query(
      'SELECT id, status FROM users WHERE email = $1 FOR UPDATE',
      [email],
    );
    if (account.rowCount !== 1) {
      throw new Error(
        'No account matched the requested email; no data was changed.',
      );
    }

    const user = account.rows[0];
    const roles = await client.query(
      "SELECT role FROM user_roles WHERE user_id = $1 AND role IN ('admin', 'support')",
      [user.id],
    );
    if (roles.rowCount === 0) {
      throw new Error(
        'The requested account has no privileged role; no data was changed.',
      );
    }

    const challenges = await client.query(
      'DELETE FROM mfa_login_challenges WHERE user_id = $1',
      [user.id],
    );
    const recovery = await client.query(
      'DELETE FROM mfa_recovery_codes WHERE user_id = $1',
      [user.id],
    );
    const mfa = await client.query('DELETE FROM user_mfa WHERE user_id = $1', [
      user.id,
    ]);
    const sessions = await client.query(
      'UPDATE refresh_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL',
      [user.id],
    );

    await client.query(
      `INSERT INTO audit_logs
        (actor_user_id, action, entity_type, entity_id, metadata)
       VALUES
        (NULL, 'auth.mfa_emergency_reset', 'user', $1, $2::jsonb)`,
      [
        user.id,
        JSON.stringify({
          operatorInitiated: true,
          privilegedRoles: roles.rows.map((row) => row.role),
          mfaRowsDeleted: mfa.rowCount ?? 0,
          recoveryCodesDeleted: recovery.rowCount ?? 0,
          challengesDeleted: challenges.rowCount ?? 0,
          sessionsRevoked: sessions.rowCount ?? 0,
        }),
      ],
    );

    await client.query('COMMIT');
    inTransaction = false;
    process.stdout.write(
      'Privileged MFA reset completed. All sessions were revoked; MFA enrollment is required at the next login. No secret or recovery code was displayed.\n',
    );
  } catch (error) {
    if (inTransaction) {
      await client.query('ROLLBACK').catch(() => undefined);
    }
    throw error;
  } finally {
    client.release();
  }
}

main()
  .catch((error) => {
    process.stderr.write(
      'Privileged MFA reset failed: ' + String(error) + '\n',
    );
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
