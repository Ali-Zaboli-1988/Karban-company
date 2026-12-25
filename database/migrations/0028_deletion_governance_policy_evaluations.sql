BEGIN;

-- Append-only evidence of policy evaluations. This table is not wired to a
-- runtime endpoint in Stage 199 and grants no application or database rights.
CREATE TABLE deletion_governance_policy_evaluations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  deletion_request_id uuid NOT NULL
    REFERENCES deletion_requests(id) ON DELETE RESTRICT,
  actor_user_id uuid NOT NULL
    REFERENCES users(id) ON DELETE RESTRICT,
  actor_governance_role varchar(64) NOT NULL,
  action varchar(64) NOT NULL,
  decision varchar(8) NOT NULL CHECK (decision IN ('allow', 'deny')),
  reason_codes jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(reason_codes) = 'array'),
  policy_version varchar(64) NOT NULL
    CHECK (char_length(btrim(policy_version)) BETWEEN 1 AND 64),
  actor_mfa_verified boolean NOT NULL,
  evaluated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT deletion_governance_policy_evaluations_reason_codes_size_check
    CHECK (pg_column_size(reason_codes) <= 8192)
);

CREATE INDEX deletion_governance_policy_evaluations_request_time_idx
  ON deletion_governance_policy_evaluations (deletion_request_id, evaluated_at DESC, id);
CREATE INDEX deletion_governance_policy_evaluations_actor_time_idx
  ON deletion_governance_policy_evaluations (actor_user_id, evaluated_at DESC);
CREATE INDEX deletion_governance_policy_evaluations_decision_time_idx
  ON deletion_governance_policy_evaluations (decision, evaluated_at DESC);

CREATE OR REPLACE FUNCTION reject_deletion_governance_policy_evaluation_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'Deletion governance policy evaluations are append-only.'
    USING ERRCODE = '55000';
END
$$;

CREATE TRIGGER deletion_governance_policy_evaluations_append_only
  BEFORE UPDATE OR DELETE ON deletion_governance_policy_evaluations
  FOR EACH ROW
  EXECUTE FUNCTION reject_deletion_governance_policy_evaluation_mutation();

COMMIT;
{Ͳ֭ڍ