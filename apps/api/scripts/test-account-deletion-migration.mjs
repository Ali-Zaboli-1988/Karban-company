import { randomUUID } from "node:crypto";
import pg from "pg";

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 1,
  connectionTimeoutMillis: 5_000,
  application_name: "karban-account-deletion-migration-test",
});

async function main() {
  const client = await pool.connect();
  let transactionOpen = false;

  try {
    await client.query("BEGIN");
    transactionOpen = true;

    const email = `deletion-migration-${randomUUID()}@ci.invalid`;
    const user = await client.query(
      "INSERT INTO users (email, password_hash, role, status, email_verified_at) VALUES ($1, 'ci-dummy-hash', 'candidate', 'active', now()) RETURNING id",
      [email],
    );
    const userId = user.rows[0]?.id;
    if (typeof userId !== "string") throw new Error("Could not create deletion-migration user.");

    await client.query(
      "INSERT INTO candidate_profiles (user_id, full_name, is_public) VALUES ($1, 'CI Deletion Fixture', true)",
      [userId],
    );
    await client.query("UPDATE users SET status = 'deletion_pending' WHERE id = $1", [userId]);
    await client.query("UPDATE candidate_profiles SET is_public = false WHERE user_id = $1", [userId]);
    const pendingAccount = await client.query(
      "SELECT u.status, p.is_public FROM users u JOIN candidate_profiles p ON p.user_id = u.id WHERE u.id = $1",
      [userId],
    );
    if (pendingAccount.rows[0]?.status !== "deletion_pending" || pendingAccount.rows[0]?.is_public !== false) {
      throw new Error("The deletion_pending account state or candidate privacy gate failed.");
    }
    await client.query("UPDATE users SET status = 'active' WHERE id = $1", [userId]);
    const cancelledAccount = await client.query("SELECT is_public FROM candidate_profiles WHERE user_id = $1", [userId]);
    if (cancelledAccount.rows[0]?.is_public !== false) {
      throw new Error("Restoring an account must not automatically republish its candidate profile.");
    }

    const request = await client.query(
      `INSERT INTO deletion_requests (subject_type, subject_id, requested_by_user_id, status, reason_code, scheduled_for)
       VALUES ('user', $1, $1, 'cooling_off', 'user_requested', now())
       RETURNING id, status, requested_at, scheduled_for`,
      [userId],
    );
    if (request.rowCount !== 1 || request.rows[0]?.status !== "cooling_off") {
      throw new Error("A valid user deletion request could not be recorded.");
    }

    await client.query("SAVEPOINT duplicate_active_request_probe");
    let duplicateRejected = false;
    try {
      await client.query(
        `INSERT INTO deletion_requests (subject_type, subject_id, requested_by_user_id, status, scheduled_for)
         VALUES ('user', $1, $1, 'requested', now())`,
        [userId],
      );
    } catch (error) {
      duplicateRejected = typeof error === "object" && error !== null && "code" in error && error.code === "23505";
    }
    await client.query("ROLLBACK TO SAVEPOINT duplicate_active_request_probe");
    if (!duplicateRejected) throw new Error("The partial unique index did not reject a second active request.");

    await client.query(
      "UPDATE deletion_requests SET status = 'cancelled', cancelled_at = now(), updated_at = now() WHERE id = $1",
      [request.rows[0].id],
    );
    const cancelled = await client.query(
      "SELECT status, cancelled_at IS NOT NULL AS has_cancelled_at FROM deletion_requests WHERE id = $1",
      [request.rows[0].id],
    );
    if (cancelled.rows[0]?.status !== "cancelled" || cancelled.rows[0]?.has_cancelled_at !== true) {
      throw new Error("A cancellation with its audit timestamp was not persisted.");
    }

    const invalidSchedule = await client.query(
      "SELECT conname FROM pg_constraint WHERE conrelid = 'deletion_requests'::regclass AND conname = 'deletion_requests_schedule_check'",
    );
    if (invalidSchedule.rowCount !== 1) throw new Error("Deletion schedule constraint is missing.");

    process.stdout.write("Account deletion migration integration test passed: pending-account status, candidate privacy/no-auto-republish, request persistence, active-request uniqueness, cancellation consistency, and schedule constraint verified.\n");
  } finally {
    if (transactionOpen) await client.query("ROLLBACK").catch(() => undefined);
    client.release();
  }
}

main()
  .catch((error) => {
    process.stderr.write("Account deletion migration test failed: " + String(error) + "\n");
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
