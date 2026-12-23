import { randomUUID } from "node:crypto";
import pg from "pg";

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 1,
  connectionTimeoutMillis: 5_000,
  application_name: "karban-company-single-owner-migration-test",
});

async function createUser(client, email) {
  const result = await client.query(
    "INSERT INTO users (email, password_hash, role, status, email_verified_at) VALUES ($1, 'ci-dummy-hash', 'employer', 'active', now()) RETURNING id",
    [email],
  );
  const id = result.rows[0]?.id;
  if (typeof id !== "string") throw new Error("Could not create single-owner fixture user.");
  await client.query("INSERT INTO user_roles (user_id, role) VALUES ($1, 'employer')", [id]);
  return id;
}

async function createCompany(client, slug) {
  const result = await client.query(
    "INSERT INTO companies (name, slug) VALUES ('CI Single Owner Fixture', $1) RETURNING id",
    [slug],
  );
  const id = result.rows[0]?.id;
  if (typeof id !== "string") throw new Error("Could not create single-owner fixture company.");
  return id;
}

async function expectViolation(client, savepoint, operation, expectedCode) {
  await client.query(`SAVEPOINT ${savepoint}`);
  let rejected = false;
  try {
    await operation();
  } catch (error) {
    rejected = typeof error === "object" && error !== null && "code" in error && error.code === expectedCode;
  }
  await client.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
  await client.query("SET CONSTRAINTS ALL DEFERRED");
  if (!rejected) throw new Error(`Expected invariant violation ${expectedCode} for ${savepoint}.`);
}

async function main() {
  const client = await pool.connect();
  let transactionOpen = false;

  try {
    await client.query("BEGIN");
    transactionOpen = true;
    const suffix = randomUUID();
    const ownerId = await createUser(client, `single-owner-owner-${suffix}@ci.invalid`);
    const recruiterId = await createUser(client, `single-owner-recruiter-${suffix}@ci.invalid`);
    const viewerId = await createUser(client, `single-owner-viewer-${suffix}@ci.invalid`);
    const secondOwnerId = await createUser(client, `single-owner-second-owner-${suffix}@ci.invalid`);
    const cascadeOwnerId = await createUser(client, `single-owner-cascade-owner-${suffix}@ci.invalid`);
    const companyId = await createCompany(client, `ci-single-owner-${suffix}`);

    await client.query(
      "INSERT INTO company_members (company_id, user_id, member_role) VALUES ($1, $2, 'owner'), ($1, $3, 'recruiter'), ($1, $4, 'viewer')",
      [companyId, ownerId, recruiterId, viewerId],
    );
    await client.query("SET CONSTRAINTS ALL IMMEDIATE");
    await client.query("SET CONSTRAINTS ALL DEFERRED");

    await expectViolation(
      client,
      "second_owner_rejected",
      () => client.query(
        "INSERT INTO company_members (company_id, user_id, member_role) VALUES ($1, $2, 'owner')",
        [companyId, secondOwnerId],
      ),
      "23505",
    );

    await expectViolation(
      client,
      "owner_cannot_be_removed_without_replacement",
      async () => {
        await client.query("DELETE FROM company_members WHERE company_id = $1 AND user_id = $2", [companyId, ownerId]);
        await client.query("SET CONSTRAINTS ALL IMMEDIATE");
      },
      "23514",
    );

    await client.query(
      "UPDATE company_members SET member_role = 'recruiter' WHERE company_id = $1 AND user_id = $2",
      [companyId, ownerId],
    );
    await client.query(
      "UPDATE company_members SET member_role = 'owner' WHERE company_id = $1 AND user_id = $2",
      [companyId, recruiterId],
    );
    await client.query("SET CONSTRAINTS ALL IMMEDIATE");
    const ownerCount = await client.query(
      "SELECT count(*)::int AS count FROM company_members WHERE company_id = $1 AND member_role = 'owner'",
      [companyId],
    );
    if (ownerCount.rows[0]?.count !== 1) throw new Error("Atomic owner transfer did not leave exactly one owner.");
    await client.query("SET CONSTRAINTS ALL DEFERRED");

    await expectViolation(
      client,
      "company_cannot_be_created_without_owner",
      async () => {
        await createCompany(client, `ci-no-owner-${suffix}`);
        await client.query("SET CONSTRAINTS ALL IMMEDIATE");
      },
      "23514",
    );

    const cascadeCompanyId = await createCompany(client, `ci-single-owner-cascade-${suffix}`);
    await client.query(
      "INSERT INTO company_members (company_id, user_id, member_role) VALUES ($1, $2, 'owner')",
      [cascadeCompanyId, cascadeOwnerId],
    );
    await client.query("DELETE FROM companies WHERE id = $1", [cascadeCompanyId]);
    await client.query("SET CONSTRAINTS ALL IMMEDIATE");
    await client.query("SET CONSTRAINTS ALL DEFERRED");

    const index = await client.query(
      `SELECT indexname FROM pg_indexes
       WHERE schemaname = current_schema()
         AND tablename = 'company_members'
         AND indexname = 'company_members_one_owner_per_company_uq'`,
    );
    if (index.rowCount !== 1) throw new Error("The one-owner partial unique index is missing.");

    const triggers = await client.query(
      `SELECT tgname, tgdeferrable, tginitdeferred
       FROM pg_trigger
       WHERE tgrelid IN ('companies'::regclass, 'company_members'::regclass)
         AND NOT tgisinternal
         AND tgname IN ('companies_require_single_owner', 'company_members_require_single_owner')`,
    );
    if (triggers.rowCount !== 2 || triggers.rows.some((row) => !row.tgdeferrable || !row.tginitdeferred)) {
      throw new Error("The exactly-one-owner constraint triggers are missing or not initially deferred.");
    }

    process.stdout.write("Company single-owner migration test passed: unique owner index, deferred owner-presence invariant, atomic transfer, and company deletion cascade verified.\n");
  } finally {
    if (transactionOpen) await client.query("ROLLBACK").catch(() => undefined);
    client.release();
  }
}

main()
  .catch((error) => {
    process.stderr.write("Company single-owner migration test failed: " + String(error) + "\n");
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
