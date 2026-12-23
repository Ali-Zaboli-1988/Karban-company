import { randomUUID } from "node:crypto";
import pg from "pg";

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 1,
  connectionTimeoutMillis: 5_000,
  application_name: "karban-company-invitations-migration-test",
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

async function main() {
  const client = await pool.connect();
  let transactionOpen = false;

  try {
    await client.query("BEGIN");
    transactionOpen = true;
    const suffix = randomUUID();

    const user = await client.query(
      "INSERT INTO users (email, password_hash, role, status, email_verified_at) VALUES ($1, 'ci-dummy-hash', 'employer', 'active', now()) RETURNING id",
      [`company-inviter-${suffix}@ci.invalid`],
    );
    const userId = user.rows[0]?.id;
    if (typeof userId !== "string") throw new Error("Could not create invitation fixture user.");

    const company = await client.query(
      "INSERT INTO companies (name, slug) VALUES ('CI Invitation Fixture', $1) RETURNING id",
      [`ci-company-invitation-${suffix}`],
    );
    const companyId = company.rows[0]?.id;
    if (typeof companyId !== "string") throw new Error("Could not create invitation fixture company.");

    const invitation = await client.query(
      `INSERT INTO company_invitations
        (company_id, invited_by_user_id, email, member_role, token_hash, expires_at)
       VALUES ($1, $2, $3, 'recruiter', $4, now() + interval '7 days')
       RETURNING id`,
      [companyId, userId, `member-${suffix}@ci.invalid`, "a".repeat(64)],
    );
    if (typeof invitation.rows[0]?.id !== "string") throw new Error("Could not create invitation fixture.");

    const acceptedUser = await client.query(
      "INSERT INTO users (email, password_hash, role, status, email_verified_at) VALUES ($1, 'ci-dummy-hash', 'employer', 'active', now()) RETURNING id",
      [`company-invitation-accepted-${suffix}@ci.invalid`],
    );
    const acceptedUserId = acceptedUser.rows[0]?.id;
    if (typeof acceptedUserId !== "string") throw new Error("Could not create accepted-invitation fixture user.");
    const acceptedInvitation = await client.query(
      `INSERT INTO company_invitations
        (company_id, accepted_by_user_id, email, member_role, token_hash, status, expires_at, accepted_at)
       VALUES ($1, $2, $3, 'viewer', $4, 'accepted', now() + interval '7 days', now())
       RETURNING id`,
      [companyId, acceptedUserId, `accepted-member-${suffix}@ci.invalid`, "9".repeat(64)],
    );
    const acceptedInvitationId = acceptedInvitation.rows[0]?.id;
    if (typeof acceptedInvitationId !== "string") throw new Error("Could not create accepted-invitation fixture.");
    await client.query("DELETE FROM users WHERE id = $1", [acceptedUserId]);
    const retainedAcceptedInvitation = await client.query(
      "SELECT accepted_by_user_id, accepted_at FROM company_invitations WHERE id = $1",
      [acceptedInvitationId],
    );
    if (retainedAcceptedInvitation.rows[0]?.accepted_by_user_id !== null
      || retainedAcceptedInvitation.rows[0]?.accepted_at == null) {
      throw new Error("Deleting an accepted invitee did not preserve the accepted invitation evidence safely.");
    }

    await expectConstraintViolation(
      client,
      "company_deletion_with_invitation_evidence",
      "DELETE FROM companies WHERE id = $1",
      [companyId],
      "23503",
    );

    await expectConstraintViolation(
      client,
      "duplicate_pending_invite",
      `INSERT INTO company_invitations
        (company_id, invited_by_user_id, email, member_role, token_hash, expires_at)
       VALUES ($1, $2, $3, 'viewer', $4, now() + interval '7 days')`,
      [companyId, userId, `member-${suffix}@ci.invalid`, "b".repeat(64)],
      "23505",
    );

    await expectConstraintViolation(
      client,
      "unsupported_invitation_role",
      `INSERT INTO company_invitations
        (company_id, email, member_role, token_hash, expires_at)
       VALUES ($1, $2, 'owner', $3, now() + interval '7 days')`,
      [companyId, `other-${suffix}@ci.invalid`, "c".repeat(64)],
      "23514",
    );

    await expectConstraintViolation(
      client,
      "non_normalized_invitation_email",
      `INSERT INTO company_invitations
        (company_id, email, member_role, token_hash, expires_at)
       VALUES ($1, $2, 'viewer', $3, now() + interval '7 days')`,
      [companyId, ` Upper-${suffix}@ci.invalid `, "d".repeat(64)],
      "23514",
    );

    await expectConstraintViolation(
      client,
      "invalid_invitation_token_hash",
      `INSERT INTO company_invitations
        (company_id, email, member_role, token_hash, expires_at)
       VALUES ($1, $2, 'viewer', $3, now() + interval '7 days')`,
      [companyId, `token-${suffix}@ci.invalid`, "not-a-sha256"],
      "23514",
    );

    await expectConstraintViolation(
      client,
      "accepted_invitation_missing_timestamp",
      `INSERT INTO company_invitations
        (company_id, email, member_role, token_hash, status, expires_at)
       VALUES ($1, $2, 'viewer', $3, 'accepted', now() + interval '7 days')`,
      [companyId, `accepted-${suffix}@ci.invalid`, "e".repeat(64)],
      "23514",
    );

    await expectConstraintViolation(
      client,
      "revoked_invitation_missing_timestamp",
      `INSERT INTO company_invitations
        (company_id, email, member_role, token_hash, status, expires_at)
       VALUES ($1, $2, 'viewer', $3, 'revoked', now() + interval '7 days')`,
      [companyId, `revoked-${suffix}@ci.invalid`, "f".repeat(64)],
      "23514",
    );

    await expectConstraintViolation(
      client,
      "delivery_failed_invitation_missing_timestamp",
      `INSERT INTO company_invitations
        (company_id, email, member_role, token_hash, status, expires_at)
       VALUES ($1, $2, 'viewer', $3, 'delivery_failed', now() + interval '7 days')`,
      [companyId, `failed-${suffix}@ci.invalid`, "0".repeat(64)],
      "23514",
    );

    const indexRows = await client.query(
      `SELECT indexname
       FROM pg_indexes
       WHERE schemaname = current_schema()
         AND tablename = 'company_invitations'`,
    );
    const indexes = new Set(indexRows.rows.map((row) => row.indexname));
    for (const required of [
      "company_invitations_token_hash_uq",
      "company_invitations_one_pending_per_email_uq",
      "company_invitations_company_created_idx",
      "company_invitations_pending_expiry_idx",
    ]) {
      if (!indexes.has(required)) throw new Error(`Missing company invitation index: ${required}`);
    }

    process.stdout.write("Company invitation migration test passed: pending uniqueness, role/email/token checks, and required indexes verified.\n");
  } finally {
    if (transactionOpen) await client.query("ROLLBACK").catch(() => undefined);
    client.release();
  }
}

main()
  .catch((error) => {
    process.stderr.write("Company invitation migration test failed: " + String(error) + "\n");
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
