import { readdir, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const { Pool } = pg;
const MIGRATION_LOCK_NAMESPACE = 1_312_902_466;
const MIGRATION_LOCK_ID = 1;

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 1,
  connectionTimeoutMillis: 5_000,
  statement_timeout: 120_000,
  application_name: "karban-migrations",
});
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const migrationDirectory = resolve(root, "database/migrations");

async function main() {
  const client = await pool.connect();
  let lockAcquired = false;
  let discardClient = false;

  try {
    await client.query("SET lock_timeout = '60s'");
    await client.query(
      "SELECT pg_advisory_lock($1, $2)",
      [MIGRATION_LOCK_NAMESPACE, MIGRATION_LOCK_ID],
    );
    lockAcquired = true;

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id bigserial PRIMARY KEY,
        filename varchar(255) NOT NULL UNIQUE,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    const files = (await readdir(migrationDirectory))
      .filter((file) => file.endsWith(".sql"))
      .sort();

    for (const filename of files) {
      const applied = await client.query(
        "SELECT 1 FROM schema_migrations WHERE filename = $1",
        [filename],
      );
      if (applied.rowCount) {
        process.stdout.write("skip " + filename + "\n");
        continue;
      }

      const sql = await readFile(resolve(migrationDirectory, filename), "utf8");
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query(
          "INSERT INTO schema_migrations (filename) VALUES ($1)",
          [filename],
        );
        await client.query("COMMIT");
        process.stdout.write("applied " + filename + "\n");
      } catch (error) {
        try {
          await client.query("ROLLBACK");
        } catch {
          discardClient = true;
        }
        throw error;
      }
    }
  } finally {
    if (lockAcquired && !discardClient) {
      try {
        const result = await client.query(
          "SELECT pg_advisory_unlock($1, $2) AS unlocked",
          [MIGRATION_LOCK_NAMESPACE, MIGRATION_LOCK_ID],
        );
        if (result.rows[0]?.unlocked !== true) discardClient = true;
      } catch {
        discardClient = true;
      }
    }
    client.release(discardClient);
  }
}

main()
  .catch((error) => {
    process.stderr.write("Migration failed: " + String(error) + "\n");
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
