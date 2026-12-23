import { randomUUID } from "node:crypto";
import pg from "pg";

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 1,
  connectionTimeoutMillis: 5_000,
  application_name: "karban-company-member-role-migration-test",
});

async function main() {
  const client = await pool.connect();
  let transactionOpen = false;

  try {
    await client.query("BEGIN");
    transactionOpen = true;

    const suffix = randomUUID();
    const companyUser = await client.query(
      "INSERT INTO users (email, password_hash, role, status, email_verified_at) VALUES ($1, 'ci-dummy-hash', 'employer', 'active', now()) RETURNING id",
      [`company-role-invalid-${suffix}@ci.invalid`],
    );
    const ownerId = companyUser.rows[0]?.id;
    if (typeof ownerId !== "string") throw new Error("Could not create company-role owner fixture.");

    const company = await client.query(
      "INSERT INTO companies (name, slug) VALUES ('CI Role Fixture', $1) RETURNING id",
      [`ci-company-role-${suffix}`],
    );
    const companyId = company.rows[0]?.id;
    if (typeof companyId !== "string") throw new Error("Could not create company-role fixture company.");

    for (const role of ["owner", "recruiter", "viewer"]) {
      const user = await client.query(
        "INSERT INTO users (email, password_hash, role, status, email_verified_at) VALUES ($1, 'ci-dummy-hash', 'employer', 'active', now()) RETURNING id",
        [`company-role-${role}-${suffix}@ci.invalid`],
      );
      const userId = user.rows[0]?.id;
      if (typeof userId !== "string") throw new Error(`Could not create ${role} fixture user.`);
      await client.query(
        "INSERT INTO company_members (company_id, user_id, member_role) VALUES ($1, $2, $3)",
        [companyId, userId, role],
      );
    }

    await client.query("SAVEPOINT invalid_role_probe");
    let invalidRoleRejected = false;
    try {
      await client.query(
        "INSERT INTO company_members (company_id, user_id, member_role) VALUES ($1, $2, 'member')",
        [companyId, ownerId],
      );
    } catch (error) {
      invalidRoleRejected = typeof error === "object" && error !== null && "code" in error && error.code === "23514";
    }
    await client.query("ROLLBACK TO SAVEPOINT invalid_role_probe");
    if (!invalidRoleRejected) throw new Error("The company member role constraint accepted an unsupported role.");

    const constraint = await client.query(
      `SELECT convalidated, pg_get_constraintdef(oid) AS definition
       FROM pg_constraint
       WHERE conrelid = 'company_members'::regclass AND conname = 'company_members_member_role_check'`,
    );
    if (constraint.rowCount !== 1 || constraint.rows[0]?.convalidated !== false) {
      throw new Error("The company member role constraint is missing or unexpectedly validated.");
    }
    if (!String(constraint.rows[0]?.definition).includes("'owner'")
      || !String(constraint.rows[0]?.definition).includes("'recruiter'")
      || !String(constraint.rows[0]?.definition).includes("'viewer'")) {
      throw new Error("The company member role constraint does not contain the complete role allowlist.");
    }

    process.stdout.write("Company member role migration test passed: owner/recruiter/viewer are accepted, unsupported roles are rejected, and historical rows remain pending validation.\n");
  } finally {
    if (transactionOpen) await client.query("ROLLBACK").catch(() => undefined);
    client.release();
  }
}

main()
  .catch((error) => {
    process.stderr.write("Company member role migration test failed: " + String(error) + "\n");
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
