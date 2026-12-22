CREATE TABLE private_file_maintenance_state (
  prefix varchar(32) PRIMARY KEY,
  continuation_token text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT private_file_maintenance_state_prefix_check
    CHECK (prefix IN ('staging/', 'private/'))
);
