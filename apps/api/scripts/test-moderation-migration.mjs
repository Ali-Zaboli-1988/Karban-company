import { randomUUID } from "node:crypto";
import pg from "pg";

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 1,
  connectionTimeoutMillis: 5_000,
  application_name: "karban-moderation-migration-test",
});

async function main() {
  const client = await pool.connect();
  let transactionOpen = false;

  try {
    await client.query("BEGIN");
    transactionOpen = true;

    const email = `moderation-migration-${randomUUID()}@ci.invalid`;
    const user = await client.query(
      "INSERT INTO users (email, password_hash, role, status, email_verified_at) VALUES ($1, 'ci-dummy-hash', 'candidate', 'active', now()) RETURNING id",
      [email],
    );
    const reporterId = user.rows[0]?.id;
    if (typeof reporterId !== "string") throw new Error("Could not create migration-test reporter.");

    await client.query(
      `INSERT INTO reports (reporter_id, target_type, target_id, reason)
       VALUES ($1, 'profile', $2, 'privacy'), ($1, 'message', $3, 'harassment'), ($1, 'user', $4, 'impersonation')`,
      [reporterId, randomUUID(), randomUUID(), randomUUID()],
    );

    const legacyConstraint = await client.query(
      "SELECT 1 FROM pg_constraint WHERE conrelid = 'reports'::regclass AND conname = 'reports_target_required'",
    );
    if (legacyConstraint.rowCount !== 0) {
      throw new Error("Legacy reports_target_required constraint still blocks polymorphic targets.");
    }

    process.stdout.write("Moderation migration integration test passed: profile, message and user reports are insertable.\n");
  } finally {
    if (transactionOpen) await client.query("ROLLBACK").catch(() => undefined);
    client.release();
  }
}

main()
  .catch((error) => {
    process.stderr.write("Moderation migration test failed: " + String(error) + "\n");
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
