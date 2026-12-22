ALTER TABLE companies ADD COLUMN is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE jobs ADD COLUMN is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE jobs ADD COLUMN normalized_search text NOT NULL DEFAULT '';
CREATE INDEX jobs_normalized_search_trgm_idx ON jobs USING gin (normalized_search gin_trgm_ops);
CREATE UNIQUE INDEX company_members_single_company_uq ON company_members (user_id);
