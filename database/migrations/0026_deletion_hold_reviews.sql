BEGIN;

-- Append-only review evidence. A review may confirm an existing hold or
-- escalate it; it cannot release the hold or authorize deletion.
CREATE TABLE deletion_hold_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  deletion_request_id uuid NOT NULL
    REFERENCES deletion_requests(id) ON DELETE RESTRICT,
  reviewer_user_id uuid NOT NULL
    REFERENCES users(id) ON DELETE RESTRICT,
  action varchar(16) NOT NULL
    CHECK (action IN ('confirm_hold', 'escalate')),
  hold_code varchar(32) NOT NULL
    CHECK (hold_code IN ('legal_review', 'open_case', 'ownership_conflict', 'retention_review', 'manual_review')),
  rationale text NOT NULL
    CHECK (char_length(btrim(rationale)) BETWEEN 20 AND 4000),
  evidence_reference varchar(512) NOT NULL
    CHECK (char_length(btrim(evidence_reference)) BETWEEN 1 AND 512),
  reviewed_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX deletion_hold_reviews_request_time_idx
  ON deletion_hold_reviews (deletion_request_id, reviewed_at DESC, id);
CREATE INDEX deletion_hold_reviews_reviewer_time_idx
  ON deletion_hold_reviews (reviewer_user_id, reviewed_at DESC);

CREATE OR REPLACE FUNCTION reject_deletion_hold_review_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'Deletion hold review records are append-only.'
    USING ERRCODE = '55000';
END
$$;

CREATE TRIGGER deletion_hold_reviews_append_only
  BEFORE UPDATE OR DELETE ON deletion_hold_reviews
  FOR EACH ROW
  EXECUTE FUNCTION reject_deletion_hold_review_mutation();

COMMIT;
