BEGIN;

ALTER TABLE reports
  ADD COLUMN target_type varchar(20),
  ADD COLUMN target_id uuid,
  ADD COLUMN moderation_action varchar(30),
  ADD COLUMN moderation_previous_state jsonb,
  ADD COLUMN resolution_note varchar(2000);

UPDATE reports
SET target_type = CASE WHEN job_id IS NOT NULL THEN 'job' ELSE 'company' END,
    target_id = COALESCE(job_id, company_id);

ALTER TABLE reports
  DROP CONSTRAINT reports_target_required,
  ALTER COLUMN target_type SET NOT NULL,
  ALTER COLUMN target_id SET NOT NULL,
  ADD CONSTRAINT reports_target_type_check CHECK (target_type IN ('job', 'company', 'profile', 'message', 'user')),
  ADD CONSTRAINT reports_target_reference_check CHECK (
    (target_type = 'job' AND job_id = target_id AND company_id IS NULL)
    OR (target_type = 'company' AND company_id = target_id AND job_id IS NULL)
    OR (target_type IN ('profile', 'message', 'user') AND job_id IS NULL AND company_id IS NULL)
  ),
  ADD CONSTRAINT reports_moderation_action_check CHECK (moderation_action IS NULL OR moderation_action IN ('hide_content', 'suspend_user'));

CREATE INDEX reports_target_created_idx ON reports (target_type, target_id, created_at);

CREATE TABLE report_appeals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id uuid NOT NULL REFERENCES reports(id) ON DELETE RESTRICT,
  appellant_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  reason varchar(2000) NOT NULL CHECK (length(btrim(reason)) BETWEEN 10 AND 2000),
  status varchar(20) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'accepted', 'rejected')),
  decision_note varchar(2000),
  reviewed_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX report_appeals_one_open_per_report_uq
  ON report_appeals (report_id)
  WHERE status = 'open';
CREATE INDEX report_appeals_status_created_idx ON report_appeals (status, created_at);

ALTER TABLE messages
  ADD COLUMN moderation_hidden_at timestamptz,
  ADD COLUMN moderation_hidden_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE candidate_profiles
  ADD COLUMN moderation_hidden_at timestamptz,
  ADD COLUMN moderation_hidden_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL;

COMMIT;
