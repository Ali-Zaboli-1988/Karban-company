BEGIN;

-- Independent cryptographic attestation of an immutable Stage 197 review.
-- This table stores evidence only; it does not release or mutate a hold.
CREATE TABLE deletion_hold_review_attestations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  review_id uuid NOT NULL
    REFERENCES deletion_hold_reviews(id) ON DELETE RESTRICT,
  deletion_request_id uuid NOT NULL
    REFERENCES deletion_requests(id) ON DELETE RESTRICT,
  attester_user_id uuid NOT NULL
    REFERENCES users(id) ON DELETE RESTRICT,
  attester_authority_id varchar(128) NOT NULL
    CHECK (char_length(btrim(attester_authority_id)) BETWEEN 1 AND 128),
  key_id varchar(128) NOT NULL
    CHECK (char_length(btrim(key_id)) BETWEEN 1 AND 128),
  review_record_sha256 char(64) NOT NULL
    CHECK (review_record_sha256 ~ '^[0-9a-f]{64}$'),
  signature_base64 text NOT NULL
    CHECK (char_length(signature_base64) BETWEEN 80 AND 128),
  attestation_hash char(64) NOT NULL
    CHECK (attestation_hash ~ '^[0-9a-f]{64}$'),
  attested_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT deletion_hold_review_attestations_review_attester_uq
    UNIQUE (review_id, attester_user_id)
);

CREATE INDEX deletion_hold_review_attestations_request_time_idx
  ON deletion_hold_review_attestations (deletion_request_id, attested_at DESC, id);
CREATE INDEX deletion_hold_review_attestations_attester_time_idx
  ON deletion_hold_review_attestations (attester_user_id, attested_at DESC);

CREATE OR REPLACE FUNCTION validate_deletion_hold_review_attestation_binding()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  source_review deletion_hold_reviews%ROWTYPE;
BEGIN
  SELECT * INTO source_review
  FROM deletion_hold_reviews
  WHERE id = NEW.review_id;

  IF NOT FOUND OR source_review.deletion_request_id <> NEW.deletion_request_id THEN
    RAISE EXCEPTION 'Attestation must reference the same deletion request as its review.'
      USING ERRCODE = '23514';
  END IF;
  IF source_review.reviewer_user_id = NEW.attester_user_id THEN
    RAISE EXCEPTION 'The original reviewer cannot independently attest their own review.'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER deletion_hold_review_attestations_binding
  BEFORE INSERT ON deletion_hold_review_attestations
  FOR EACH ROW
  EXECUTE FUNCTION validate_deletion_hold_review_attestation_binding();

CREATE OR REPLACE FUNCTION reject_deletion_hold_review_attestation_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'Deletion hold review attestations are append-only.'
    USING ERRCODE = '55000';
END
$$;

CREATE TRIGGER deletion_hold_review_attestations_append_only
  BEFORE UPDATE OR DELETE ON deletion_hold_review_attestations
  FOR EACH ROW
  EXECUTE FUNCTION reject_deletion_hold_review_attestation_mutation();

COMMIT;
