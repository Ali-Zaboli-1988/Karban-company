import pg from "pg";

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 1,
  connectionTimeoutMillis: 5_000,
  statement_timeout: 10_000,
  application_name: "karban-company-ownership-preflight",
});

async function main() {
  const client = await pool.connect();
  let transactionOpen = false;

  try {
    await client.query("BEGIN READ ONLY");
    transactionOpen = true;

    const result = await client.query(`
      WITH owner_counts AS (
        SELECT
          c.id,
          count(cm.user_id) FILTER (WHERE cm.member_role = 'owner')::int AS owners,
          count(cm.user_id)::int AS members
        FROM companies c
        LEFT JOIN company_members cm ON cm.company_id = c.id
        GROUP BY c.id
      ),
      role_counts AS (
        SELECT
          count(*) FILTER (WHERE member_role = 'owner')::int AS owner,
          count(*) FILTER (WHERE member_role = 'recruiter')::int AS recruiter,
          count(*) FILTER (WHERE member_role = 'viewer')::int AS viewer,
          count(*) FILTER (WHERE member_role NOT IN ('owner', 'recruiter', 'viewer'))::int AS invalid
        FROM company_members
      ),
      duplicate_memberships AS (
        SELECT count(*)::int AS users_with_multiple_companies
        FROM (
          SELECT user_id
          FROM company_members
          GROUP BY user_id
          HAVING count(*) > 1
        ) duplicates
      )
      SELECT
        (SELECT count(*)::int FROM companies) AS total_companies,
        (SELECT count(*)::int FROM owner_counts WHERE owners = 0) AS companies_without_owner,
        (SELECT count(*)::int FROM owner_counts WHERE owners > 1) AS companies_with_multiple_owners,
        (SELECT count(*)::int FROM owner_counts WHERE members = 0) AS companies_without_members,
        (SELECT owner FROM role_counts) AS owner_memberships,
        (SELECT recruiter FROM role_counts) AS recruiter_memberships,
        (SELECT viewer FROM role_counts) AS viewer_memberships,
        (SELECT invalid FROM role_counts) AS invalid_role_memberships,
        (
          SELECT count(*)::int
          FROM company_members cm
          INNER JOIN companies c ON c.id = cm.company_id
          INNER JOIN users u ON u.id = cm.user_id
          WHERE cm.member_role = 'owner' AND NOT c.is_demo AND u.status <> 'active'
        ) AS inactive_owner_memberships,
        (
          SELECT count(*)::int
          FROM company_members cm
          INNER JOIN companies c ON c.id = cm.company_id
          INNER JOIN users u ON u.id = cm.user_id
          WHERE cm.member_role = 'owner' AND NOT c.is_demo AND u.email_verified_at IS NULL
        ) AS unverified_owner_memberships,
        (
          SELECT count(*)::int
          FROM company_members cm
          WHERE cm.member_role = 'owner'
            AND NOT EXISTS (
              SELECT 1 FROM user_roles ur
              WHERE ur.user_id = cm.user_id AND ur.role = 'employer'
            )
        ) AS owners_without_employer_role,
        (SELECT users_with_multiple_companies FROM duplicate_memberships) AS users_with_multiple_companies
    `);

    const summary = result.rows[0];
    const anomalies = [
      "companies_without_owner",
      "companies_with_multiple_owners",
      "companies_without_members",
      "invalid_role_memberships",
      "inactive_owner_memberships",
      "unverified_owner_memberships",
      "owners_without_employer_role",
      "users_with_multiple_companies",
    ].filter((key) => Number(summary[key]) > 0);

    process.stdout.write(JSON.stringify({
      audit: "company-ownership-preflight",
      readOnly: true,
      piiIncluded: false,
      summary,
      safeForOwnershipOperations: anomalies.length === 0,
      anomalies,
    }, null, 2) + "\n");

    if (anomalies.length > 0) process.exitCode = 2;
  } finally {
    if (transactionOpen) await client.query("ROLLBACK").catch(() => undefined);
    client.release();
  }
}

main()
  .catch((error) => {
    process.stderr.write("Company ownership preflight failed: " + String(error) + "\n");
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
