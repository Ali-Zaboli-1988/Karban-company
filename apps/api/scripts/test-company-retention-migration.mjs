import { randomUUID } from "node:crypto";
import pg from "pg";

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 1,
  connectionTimeoutMillis: 5_000,
  application_name: "karban-company-retention-migration-test",
});

async function main() {
  const client = await pool.connect();
  let transactionOpen = false;

  try {
    await client.query("BEGIN");
    transactionOpen = true;

    const suffix = randomUUID();
    const user = await client.query(
      "INSERT INTO users (email, password_hash, role, status, email_verified_at) VALUES ($1, 'ci-dummy-hash', 'candidate', 'active', now()) RETURNING id",
      [`company-retention-${suffix}@ci.invalid`],
    );
    const userId = user.rows[0]?.id;
    if (typeof userId !== "string") throw new Error("Could not create company-retention fixture user.");

    const company = await client.query(
      "INSERT INTO companies (name, slug) VALUES ('CI Retention Fixture', $1) RETURNING id",
      [`ci-retention-${suffix}`],
    );
    const companyId = company.rows[0]?.id;
    if (typeof companyId !== "string") throw new Error("Could not create company-retention fixture company.");

    const report = await client.query(
      `INSERT INTO reports (reporter_id, company_id, target_type, target_id, reason)
       VALUES ($1, $2, 'company', $2, 'ci_retention_probe') RETURNING id`,
      [userId, companyId],
    );
    const reportId = report.rows[0]?.id;
    if (typeof reportId !== "string") throw new Error("Could not create company moderation report fixture.");

    await client.query("SAVEPOINT company_delete_probe");
    let deletionRestricted = false;
    try {
      await client.query("DELETE FROM companies WHERE id = $1", [companyId]);
    } catch (error) {
      deletionRestricted = typeof error === "object" && error !== null && "code" in error && error.code === "23503";
    }
    await client.query("ROLLBACK TO SAVEPOINT company_delete_probe");
    if (!deletionRestricted) throw new Error("Deleting a company with a retained moderation report was not blocked by its foreign key.");

    const preserved = await client.query(
      "SELECT r.id, r.target_type, r.target_id, r.company_id FROM reports r WHERE r.id = $1",
      [reportId],
    );
    if (
      preserved.rowCount !== 1 ||
      preserved.rows[0]?.target_type !== "company" ||
      preserved.rows[0]?.target_id !== companyId ||
      preserved.rows[0]?.company_id !== companyId
    ) {
      throw new Error("The company moderation report was not preserved after the rejected deletion.");
    }

    const constraint = await client.query(
      `SELECT confdeltype FROM pg_constraint
       WHERE conrelid = 'reports'::regclass AND conname = 'reports_company_id_fkey'`,
    );
    if (constraint.rows[0]?.confdeltype !== "r") {
      throw new Error("reports_company_id_fkey is not configured with ON DELETE RESTRICT.");
    }


    const job = await client.query(
      `INSERT INTO jobs (
        company_id, created_by_user_id, title, slug, normalized_search,
        description, requirements, employment_type, workplace_mode, status
      ) VALUES ($1, $2, 'CI Retention Job', $3, 'ci retention job',
        'Fixture description', 'Fixture requirements', 'full_time', 'remote', 'draft')
       RETURNING id`,
      [companyId, userId, `ci-retention-job-${suffix}`],
    );
    const jobId = job.rows[0]?.id;
    if (typeof jobId !== "string") throw new Error("Could not create company-retention fixture job.");

    const jobReport = await client.query(
      `INSERT INTO reports (reporter_id, job_id, target_type, target_id, reason)
       VALUES ($1, $2, 'job', $2, 'ci_retention_probe') RETURNING id`,
      [userId, jobId],
    );
    const jobReportId = jobReport.rows[0]?.id;
    if (typeof jobReportId !== "string") throw new Error("Could not create job moderation report fixture.");

    await client.query("SAVEPOINT job_delete_probe");
    let jobDeletionRestricted = false;
    try {
      await client.query("DELETE FROM jobs WHERE id = $1", [jobId]);
    } catch (error) {
      jobDeletionRestricted = typeof error === "object" && error !== null && "code" in error && error.code === "23503";
    }
    await client.query("ROLLBACK TO SAVEPOINT job_delete_probe");
    if (!jobDeletionRestricted) throw new Error("Deleting a job with a retained moderation report was not blocked by its foreign key.");

    const preservedJobReport = await client.query(
      "SELECT r.id, r.target_type, r.target_id, r.job_id FROM reports r WHERE r.id = $1",
      [jobReportId],
    );
    if (
      preservedJobReport.rowCount !== 1 ||
      preservedJobReport.rows[0]?.target_type !== "job" ||
      preservedJobReport.rows[0]?.target_id !== jobId ||
      preservedJobReport.rows[0]?.job_id !== jobId
    ) {
      throw new Error("The job moderation report was not preserved after the rejected deletion.");
    }

    const jobConstraint = await client.query(
      `SELECT confdeltype FROM pg_constraint
       WHERE conrelid = 'reports'::regclass AND conname = 'reports_job_id_fkey'`,
    );
    if (jobConstraint.rows[0]?.confdeltype !== "r") {
      throw new Error("reports_job_id_fkey is not configured with ON DELETE RESTRICT.");
    }

    process.stdout.write("Company/job retention migration integration test passed: companies and jobs with moderation reports cannot be deleted, and both reports remain intact.\n");
  } finally {
    if (transactionOpen) await client.query("ROLLBACK").catch(() => undefined);
    client.release();
  }
}

main()
  .catch((error) => {
    process.stderr.write("Company retention migration test failed: " + String(error) + "\n");
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
