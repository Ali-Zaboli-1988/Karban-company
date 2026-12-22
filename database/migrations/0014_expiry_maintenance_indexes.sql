BEGIN;

-- Publication lifetime starts when moderation approves the job, not when it is submitted.
UPDATE jobs
SET expires_at = NULL
WHERE status = 'pending_review';

UPDATE jobs
SET expires_at = COALESCE(published_at, created_at) + INTERVAL '30 days'
WHERE status = 'published'
  AND expires_at IS NULL
  AND is_demo = false;

CREATE INDEX jobs_status_expires_idx
  ON jobs (status, expires_at);

CREATE INDEX refresh_sessions_expires_idx
  ON refresh_sessions (expires_at);

CREATE INDEX email_verification_tokens_expires_idx
  ON email_verification_tokens (expires_at);

CREATE INDEX mfa_login_challenges_expires_idx
  ON mfa_login_challenges (expires_at);

COMMIT;
