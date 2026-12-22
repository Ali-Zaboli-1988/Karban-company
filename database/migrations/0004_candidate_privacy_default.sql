ALTER TABLE candidate_profiles ALTER COLUMN is_public SET DEFAULT false;
UPDATE candidate_profiles SET is_public = false;
