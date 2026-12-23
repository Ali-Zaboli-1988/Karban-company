CREATE TABLE company_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  invited_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  accepted_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  email varchar(254) NOT NULL,
  member_role varchar(30) NOT NULL,
  token_hash varchar(64) NOT NULL,
  status varchar(30) NOT NULL DEFAULT 'pending',
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  revoked_at timestamptz,
  delivery_failed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT company_invitations_email_normalized_check
    CHECK (email = lower(btrim(email))),
  CONSTRAINT company_invitations_member_role_check
    CHECK (member_role IN ('recruiter', 'viewer')),
  CONSTRAINT company_invitations_token_hash_check
    CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT company_invitations_status_check
    CHECK (status IN ('pending', 'accepted', 'revoked', 'expired', 'delivery_failed')),
  CONSTRAINT company_invitations_expiry_check
    CHECK (expires_at > created_at),
  CONSTRAINT company_invitations_terminal_timestamps_check
    CHECK (
      (status = 'accepted') = (accepted_at IS NOT NULL)
      AND (status = 'revoked') = (revoked_at IS NOT NULL)
      AND (status = 'delivery_failed') = (delivery_failed_at IS NOT NULL)
    )
);

CREATE UNIQUE INDEX company_invitations_token_hash_uq
  ON company_invitations(token_hash);

CREATE UNIQUE INDEX company_invitations_one_pending_per_email_uq
  ON company_invitations(company_id, email)
  WHERE status = 'pending';

CREATE INDEX company_invitations_company_created_idx
  ON company_invitations(company_id, created_at);

CREATE INDEX company_invitations_pending_expiry_idx
  ON company_invitations(expires_at)
  WHERE status = 'pending';
