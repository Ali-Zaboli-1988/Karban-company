BEGIN;

CREATE TABLE saved_searches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name varchar(100) NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 100),
  filters jsonb NOT NULL CHECK (jsonb_typeof(filters) = 'object'),
  email_enabled boolean NOT NULL DEFAULT true,
  last_notified_at timestamptz NOT NULL DEFAULT now(),
  last_notified_job_id uuid,
  notification_lease_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX saved_searches_user_name_uq
  ON saved_searches (user_id, name);

CREATE INDEX saved_searches_user_created_idx
  ON saved_searches (user_id, created_at);

CREATE INDEX saved_searches_notification_due_idx
  ON saved_searches (email_enabled, notification_lease_until, last_notified_at);

COMMIT;
