ALTER TABLE refresh_sessions
  ADD COLUMN mfa_verified_at timestamptz;

CREATE TABLE user_mfa (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  secret_ciphertext text,
  pending_secret_ciphertext text,
  enabled_at timestamptz,
  last_totp_counter bigint NOT NULL DEFAULT -1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT user_mfa_enabled_secret_check
    CHECK (enabled_at IS NULL OR secret_ciphertext IS NOT NULL),
  CONSTRAINT user_mfa_counter_check
    CHECK (last_totp_counter >= -1)
);

CREATE INDEX user_mfa_enabled_idx ON user_mfa (enabled_at);

CREATE TABLE mfa_login_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  active_role user_role NOT NULL,
  purpose varchar(16) NOT NULL CHECK (purpose IN ('setup', 'login')),
  token_hash varchar(64) NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  user_agent text,
  ip_address varchar(64),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX mfa_login_challenges_user_expiry_idx
  ON mfa_login_challenges (user_id, expires_at);

CREATE TABLE mfa_recovery_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash varchar(64) NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mfa_recovery_codes_user_hash_uq UNIQUE (user_id, code_hash)
);

CREATE INDEX mfa_recovery_codes_user_used_idx
  ON mfa_recovery_codes (user_id, used_at);
