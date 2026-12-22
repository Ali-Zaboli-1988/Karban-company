CREATE TYPE private_file_purpose AS ENUM ('candidate_resume', 'company_verification');
CREATE TYPE private_file_status AS ENUM ('upload_pending', 'quarantined', 'approved', 'rejected', 'deleted');
CREATE TYPE private_file_scan_status AS ENUM ('pending', 'clean', 'infected', 'failed');

CREATE TABLE private_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  company_id uuid REFERENCES companies(id) ON DELETE CASCADE,
  purpose private_file_purpose NOT NULL,
  staging_object_key text NOT NULL UNIQUE,
  object_key text UNIQUE,
  original_filename varchar(255) NOT NULL,
  content_type varchar(100) NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes BETWEEN 1 AND 10485760),
  sha256 varchar(64),
  status private_file_status NOT NULL DEFAULT 'upload_pending',
  scan_status private_file_scan_status NOT NULL DEFAULT 'pending',
  scan_completed_at timestamptz,
  reviewed_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at timestamptz,
  review_note varchar(1000),
  upload_expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT private_files_purpose_owner_scope_check CHECK (
    (purpose = 'candidate_resume' AND company_id IS NULL) OR
    (purpose = 'company_verification' AND company_id IS NOT NULL)
  )
);

CREATE INDEX private_files_owner_purpose_created_idx
  ON private_files (owner_user_id, purpose, created_at DESC);

CREATE INDEX private_files_company_status_created_idx
  ON private_files (company_id, status, created_at DESC);

CREATE INDEX private_files_scan_queue_idx
  ON private_files (scan_status, created_at)
  WHERE scan_status IN ('pending', 'failed');

CREATE INDEX private_files_status_created_idx
  ON private_files (status, created_at DESC);
