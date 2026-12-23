CREATE TABLE company_ownership_transfers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  from_owner_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  to_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  target_email varchar(254) NOT NULL,
  former_owner_role varchar(30) NOT NULL,
  token_hash varchar(64) NOT NULL,
  status varchar(30) NOT NULL DEFAULT 'pending',
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  revoked_at timestamptz,
  delivery_failed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT company_ownership_transfers_email_normalized_check
    CHECK (target_email = lower(btrim(target_email))),
  CONSTRAINT company_ownership_transfers_former_role_check
    CHECK (former_owner_role IN ('recruiter', 'viewer')),
  CONSTRAINT company_ownership_transfers_token_hash_check
    CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT company_ownership_transfers_status_check
    CHECK (status IN ('pending', 'accepted', 'revoked', 'expired', 'delivery_failed')),
  CONSTRAINT company_ownership_transfers_expiry_check
    CHECK (expires_at > created_at),
  CONSTRAINT company_ownership_transfers_terminal_timestamps_check
    CHECK (
      (status = 'accepted') = (accepted_at IS NOT NULL)
      AND (status = 'revoked') = (revoked_at IS NOT NULL)
      AND (status = 'delivery_failed') = (delivery_failed_at IS NOT NULL)
    )
);

CREATE UNIQUE INDEX company_ownership_transfers_token_hash_uq
  ON company_ownership_transfers(token_hash);

CREATE UNIQUE INDEX company_ownership_transfers_one_pending_per_company_uq
  ON company_ownership_transfers(company_id)
  WHERE status = 'pending';

CREATE UNIQUE INDEX company_ownership_transfers_one_pending_per_target_uq
  ON company_ownership_transfers(to_user_id)
  WHERE status = 'pending' AND to_user_id IS NOT NULL;

CREATE INDEX company_ownership_transfers_company_created_idx
  ON company_ownership_transfers(company_id, created_at);

CREATE INDEX company_ownership_transfers_pending_expiry_idx
  ON company_ownership_transfers(expires_at)
  WHERE status = 'pending';
