BEGIN;

-- Install only on the separately administered anchor PostgreSQL service.
CREATE TABLE recovery_witness_segment_independent_anchors (
  anchor_id uuid PRIMARY KEY,
  authority_id varchar(128) NOT NULL CHECK (char_length(btrim(authority_id)) BETWEEN 1 AND 128),
  segment_count bigint NOT NULL CHECK (segment_count > 0),
  generation bigint NOT NULL CHECK (generation > 0),
  head_event_hash varchar(64) NOT NULL CHECK (head_event_hash ~ '^[0-9a-f]{64}$'),
  head_checkpoint_hash varchar(64) NOT NULL CHECK (head_checkpoint_hash ~ '^[0-9a-f]{64}$'),
  checkpoint_id uuid NOT NULL,
  previous_anchor_hash varchar(64) NOT NULL CHECK (previous_anchor_hash ~ '^[0-9a-f]{64}$'),
  anchor_hash varchar(64) NOT NULL CHECK (anchor_hash ~ '^[0-9a-f]{64}$'),
  key_id varchar(128) NOT NULL CHECK (char_length(btrim(key_id)) BETWEEN 1 AND 128),
  issued_at timestamptz NOT NULL,
  signature_base64 text NOT NULL CHECK (length(signature_base64) BETWEEN 80 AND 128),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT recovery_witness_segment_anchor_authority_generation_uq UNIQUE (authority_id, generation),
  CONSTRAINT recovery_witness_segment_anchor_authority_hash_uq UNIQUE (authority_id, anchor_hash)
);
CREATE TABLE recovery_witness_segment_independent_anchor_heads (
  authority_id varchar(128) PRIMARY KEY,
  segment_count bigint NOT NULL,
  generation bigint NOT NULL,
  anchor_id uuid NOT NULL REFERENCES recovery_witness_segment_independent_anchors(anchor_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  anchor_hash varchar(64) NOT NULL CHECK (anchor_hash ~ '^[0-9a-f]{64}$'),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE OR REPLACE FUNCTION reject_recovery_witness_segment_anchor_mutation()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN RAISE EXCEPTION 'Independent recovery anchors are permanent and append-only.' USING ERRCODE = '55000'; END
$$;
CREATE TRIGGER recovery_witness_segment_anchors_no_update_delete
  BEFORE UPDATE OR DELETE ON recovery_witness_segment_independent_anchors
  FOR EACH ROW EXECUTE FUNCTION reject_recovery_witness_segment_anchor_mutation();
CREATE TRIGGER recovery_witness_segment_anchors_no_truncate
  BEFORE TRUNCATE ON recovery_witness_segment_independent_anchors
  FOR EACH STATEMENT EXECUTE FUNCTION reject_recovery_witness_segment_anchor_mutation();

CREATE OR REPLACE FUNCTION append_recovery_witness_segment_independent_anchor(
  p_anchor_id uuid, p_authority_id varchar(128), p_segment_count bigint, p_generation bigint,
  p_head_event_hash varchar(64), p_head_checkpoint_hash varchar(64), p_checkpoint_id uuid,
  p_previous_anchor_hash varchar(64), p_anchor_hash varchar(64), p_key_id varchar(128),
  p_issued_at timestamptz, p_signature_base64 text,
  p_expected_segment_count bigint, p_expected_generation bigint, p_expected_anchor_hash varchar(64)
) RETURNS varchar(24)
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_head recovery_witness_segment_independent_anchor_heads%ROWTYPE;
        v_existing recovery_witness_segment_independent_anchors%ROWTYPE;
        v_zero constant varchar(64) := repeat('0', 64);
BEGIN
  IF p_anchor_id IS NULL OR p_authority_id IS NULL OR char_length(btrim(p_authority_id)) NOT BETWEEN 1 AND 128
    OR p_segment_count IS NULL OR p_segment_count < 1 OR p_generation IS NULL OR p_generation < 1
    OR p_head_event_hash IS NULL OR p_head_event_hash !~ '^[0-9a-f]{64}$'
    OR p_head_checkpoint_hash IS NULL OR p_head_checkpoint_hash !~ '^[0-9a-f]{64}$'
    OR p_checkpoint_id IS NULL OR p_previous_anchor_hash IS NULL OR p_previous_anchor_hash !~ '^[0-9a-f]{64}$'
    OR p_anchor_hash IS NULL OR p_anchor_hash !~ '^[0-9a-f]{64}$'
    OR p_key_id IS NULL OR char_length(btrim(p_key_id)) NOT BETWEEN 1 AND 128
    OR p_issued_at IS NULL OR p_signature_base64 IS NULL OR length(p_signature_base64) NOT BETWEEN 80 AND 128
    OR p_expected_segment_count IS NULL OR p_expected_segment_count < 0
    OR p_expected_generation IS NULL OR p_expected_generation < 0
    OR p_expected_anchor_hash IS NULL OR p_expected_anchor_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Invalid independent recovery anchor.' USING ERRCODE = '22023';
  END IF;
  IF (p_expected_generation = 0 AND (p_expected_segment_count <> 0 OR p_expected_anchor_hash <> v_zero))
    OR (p_expected_generation > 0 AND (p_expected_segment_count = 0 OR p_expected_anchor_hash = v_zero)) THEN
    RAISE EXCEPTION 'Invalid expected independent anchor head.' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('recovery-witness-segment-anchor:' || p_authority_id, 0));
  SELECT * INTO v_head FROM recovery_witness_segment_independent_anchor_heads WHERE authority_id = p_authority_id FOR UPDATE;
  SELECT * INTO v_existing FROM recovery_witness_segment_independent_anchors WHERE authority_id = p_authority_id AND anchor_id = p_anchor_id;
  IF FOUND THEN
    IF v_existing.anchor_hash = p_anchor_hash AND v_head.anchor_id = p_anchor_id
      AND v_head.anchor_hash = p_anchor_hash AND v_head.generation = p_generation THEN RETURN 'IDEMPOTENT_REPLAY'; END IF;
    RAISE EXCEPTION 'Independent anchor ID reused or no longer current head.' USING ERRCODE = '23505';
  END IF;
  IF v_head.authority_id IS NULL THEN
    IF p_expected_segment_count <> 0 OR p_expected_generation <> 0 OR p_expected_anchor_hash <> v_zero
      OR p_segment_count <> 1 OR p_previous_anchor_hash <> v_zero THEN
      RAISE EXCEPTION 'Independent anchor genesis CAS failed.' USING ERRCODE = '40001';
    END IF;
  ELSE
    IF v_head.segment_count <> p_expected_segment_count OR v_head.generation <> p_expected_generation
      OR v_head.anchor_hash <> p_expected_anchor_hash OR p_segment_count <> v_head.segment_count + 1
      OR p_generation <= v_head.generation OR p_previous_anchor_hash <> v_head.anchor_hash THEN
      RAISE EXCEPTION 'Independent anchor compare-and-swap or chain continuity failed.' USING ERRCODE = '40001';
    END IF;
  END IF;
  INSERT INTO recovery_witness_segment_independent_anchors (
    anchor_id, authority_id, segment_count, generation, head_event_hash, head_checkpoint_hash,
    checkpoint_id, previous_anchor_hash, anchor_hash, key_id, issued_at, signature_base64
  ) VALUES (p_anchor_id, p_authority_id, p_segment_count, p_generation, p_head_event_hash,
    p_head_checkpoint_hash, p_checkpoint_id, p_previous_anchor_hash, p_anchor_hash, p_key_id, p_issued_at, p_signature_base64);
  INSERT INTO recovery_witness_segment_independent_anchor_heads (
    authority_id, segment_count, generation, anchor_id, anchor_hash
  ) VALUES (p_authority_id, p_segment_count, p_generation, p_anchor_id, p_anchor_hash)
  ON CONFLICT (authority_id) DO UPDATE SET segment_count = EXCLUDED.segment_count,
    generation = EXCLUDED.generation, anchor_id = EXCLUDED.anchor_id,
    anchor_hash = EXCLUDED.anchor_hash, updated_at = clock_timestamp();
  RETURN 'ADVANCED';
END
$$;
REVOKE ALL ON recovery_witness_segment_independent_anchors, recovery_witness_segment_independent_anchor_heads FROM PUBLIC;
REVOKE ALL ON FUNCTION append_recovery_witness_segment_independent_anchor(
  uuid, varchar, bigint, bigint, varchar, varchar, uuid, varchar, varchar, varchar, timestamptz, text, bigint, bigint, varchar
) FROM PUBLIC;
COMMIT;