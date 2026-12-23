BEGIN;

ALTER TABLE reports
  DROP CONSTRAINT reports_job_id_fkey,
  ADD CONSTRAINT reports_job_id_fkey
    FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE RESTRICT;

COMMIT;
