import { randomUUID } from "node:crypto";
import pg from "pg";

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 1,
  connectionTimeoutMillis: 5_000,
  application_name: "karban-company-ownership-transfer-migration-test",
});

async function expectConstraintViolation(client, savepoint, query, params, expectedCode) {
  await client.query(`SAVEPOINT ${savepoint}`);
  let rejected = false;
  try {
    await client.query(query, params);
  } catch (error) {
    rejected = typeof error === "object" && error !== null && "code" in error && error.code === expectedCode;
  }
  await client.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
  if (!rejected) throw new Error(`Expected constraint violation ${expectedCode} for ${savepoint}.`);
}

async function createUser(client, email) {
  const result = await client.query(
    "INSERT INTO users (email, password_hash, role, status, email_verified_at) VALUES ($1, 'ci-dummy-hash', 'employer', 'active', now()) RETURNING id",
    [email],
  );
  const id = result.rows[0]?.id;
  if (typeof id !== "string") throw new Error("Could not create ownership-transfer fixture user.");
  return id;
}

async function createCompany(client, slug) {
  const result = await client.query(
    "INSERT INTO companies (name, slug) VALUES ('CI Ownership Transfer Fixture', $1) RETURNING id",
    [slug],
  );
  const id = result.rows[0]?.id;
  if (typeof id !== "string") throw new Error("Could not create ownership-transfer fixture company.");
  return id;
}

async function main() {
  const client = await pool.connect();
  let transactionOpen = false;

  try {
    await client.query("BEGIN");
    transactionOpen = true;
    const suffix = randomUUID();
    const ownerId = await createUser(client, `ownership-owner-${suffix}@ci.invalid`);
    const targetId = await createUser(client, `ownership-target-${suffix}@ci.invalid`);
    const secondTargetId = await createUser(client, `ownership-target-two-${suffix}@ci.invalid`);
    const acceptedTargetId = await createUser(client, `ownership-accepted-${suffix}@ci.invalid`);
    const companyId = await createCompany(client, `ci-ownership-transfer-${suffix}`);
    const secondCompanyId = await createCompany(client, `ci-ownership-transfer-two-${suffix}`);

    await client.query(
      `INSERT INTO company_ownership_transfers
        (company_id, from_owner_user_id, to_user_id, target_email, former_owner_role, token_hash, expires_at)
       VALUES ($1, $2, $3, $4, 'recruiter', $5, now() + interval '24 hours')`,
      [companyId, ownerId, targetId, `ownership-target-${suffix}@ci.invalid`, "a".repeat(64)],
    );

    await expectConstraintViolation(
      client,
      "one_pending_transfer_per_company",
      `INSERT INTO company_ownership_transfers
        (company_id, from_owner_user_id, to_user_id, target_email, former_owner_role, token_hash, expires_at)
       VALUES ($1, $2, $3, $4, 'viewer', $5, now() + interval '24 hours')`,
      [companyId, ownerId, secondTargetId, `ownership-second-${suffix}@ci.invalid`, "b".repeat(64)],
      "23505",
    );

    await expectConstraintViolation(
      client,
      "one_pending_transfer_per_target",
      `INSERT INTO company_ownership_transfers
        (company_id, from_owner_user_id, to_user_id, target_email, former_owner_role, token_hash, expires_at)
       VALUES ($1, $2, $3, $4, 'viewer', $5, now() + interval '24 hours')`,
      [secondCompanyId, ownerId, targetId, `ownership-target-${suffix}@ci.invalid`, "c".repeat(64)],
      "23505",
    );

    await expectConstraintViolation(
      client,
      "invalid_former_owner_role",
      `INSERT INTO company_ownership_transfers
        (company_id, target_email, former_owner_role, token_hash, expires_at)
       VALUES ($1, $2, 'owner', $3, now() + interval '24 hours')`,
      [secondCompanyId, `invalid-role-${suffix}@ci.invalid`, "d".repeat(64)],
      "23514",
    );

    await expectConstraintViolation(
      client,
      "non_normalized_target_email",
      `INSERT INTO company_ownership_transfers
        (company_id, target_email, former_owner_role, token_hash, expires_at)
       VALUES ($1, $2, 'viewer', $3, now() + interval '24 hours')`,
      [secondCompanyId, ` Target-${suffix}@ci.invalid `, "e".repeat(64)],
      "23514",
    );

    await expectConstraintViolation(
      client,
      "invalid_transfer_token_hash",
      `INSERT INTO company_ownership_transfers
        (company_id, target_email, former_owner_role, token_hash, expires_at)
       VALUES ($1, $2, 'viewer', $3, now() + interval '24 hours')`,
      [secondCompanyId, `invalid-token-${suffix}@ci.invalid`, "not-a-sha256"],
      "23514",
    );

    for (const [savepoint, status, token] of [
      ["accepted_missing_timestamp", "accepted", "f"],
      ["revoked_missing_timestamp", "revoked", "0"],
      ["delivery_failed_missing_timestamp", "delivery_failed", "1"],
    ]) {
      await expectConstraintViolation(
        client,
        savepoint,
        `INSERT INTO company_ownership_transfers
          (company_id, target_email, former_owner_role, token_hash, status, expires_at)
         VALUES ($1, $2, 'viewer', $3, $4, now() + interval '24 hours')`,
        [secondCompanyId, `${savepoint}-${suffix}@ci.invalid`, token.repeat(64), status],
        "23514",
      );
    }

    const accepted = await client.query(
      `INSERT INTO company_ownership_transfers
        (company_id, from_owner_user_id, to_user_id, target_email, former_owner_role, token_hash, status, expires_at, accepted_at)
       VALUES ($1, $2, $3, $4, 'viewer', $5, 'accepted', now() + interval '24 hours', now())
       RETURNING id`,
      [secondCompanyId, ownerId, acceptedTargetId, `ownership-accepted-${suffix}@ci.invalid`, "9".repeat(64)],
    );
    const acceptedId = accepted.rows[0]?.id;
    if (typeof acceptedId !== "string") throw new Error("Could not create accepted ownership-transfer fixture.");
    await client.query("DELETE FROM users WHERE id = $1", [acceptedTargetId]);
    const retained = await client.query(
      "SELECT to_user_id, accepted_at FROM company_ownership_transfers WHERE id = $1",
      [acceptedId],
    );
    if (retained.rows[0]?.to_user_id !== null || retained.rows[0]?.accepted_at == null) {
      throw new Error("Deleting a transferred owner did not preserve accepted transfer evidence safely.");
    }

    await expectConstraintViolation(
      client,
      "company_deletion_with_transfer_evidence",
      "DELETE FROM companies WHERE id = $1",
      [companyId],
      "23503",
    );

    const indexRows = await client.query(
      `SELECT indexname FROM pg_indexes
       WHERE schemaname = current_schema()
         AND tablename = 'company_ownership_transfers'`,
    );
    const indexes = new Set(indexRows.rows.map((row) => row.indexname));
    for (const required of [
      "company_ownership_transfers_token_hash_uq",
      "company_ownership_transfers_one_pending_per_company_uq",
      "company_ownership_transfers_one_pending_per_target_uq",
      "company_ownership_transfers_company_created_idx",
      "company_ownership_transfers_pending_expiry_idx",
    ]) {
      if (!indexes.has(required)) throw new Error(`Missing ownership-transfer index: ${required}`);
    }

    process.stdout.write("Company ownership-transfer migration test passed: single pending transfer constraints, role/email/token checks, terminal timestamps, retention, and indexes verified.\n");
  } finally {
    if (transactionOpen) await client.query("ROLLBACK").catch(() => undefined);
    client.release();
  }
}

main()
  .catch((error) => {
    process.stderr.write("Company ownership-transfer migration test failed: " + String(error) + "\n");
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
