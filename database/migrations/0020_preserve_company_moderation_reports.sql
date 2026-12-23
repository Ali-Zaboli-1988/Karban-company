BEGIN;

ALTER TABLE reports
  DROP CONSTRAINT reports_company_id_fkey,
  ADD CONSTRAINT reports_company_id_fkey
    FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE RESTRICT;

COMMIT;
