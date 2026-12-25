BEGIN;

CREATE TABLE recovery_witness_segment_checkpoints (
  checkpoint_id uuid PRIMARY KEY,
  authority_id varchar(128) NOT NULL CHECK (char_length(btrim(authority_id)) BETWEEN 1 AND 128),
  segment_index bigint NOT NULL CHECK (segment_index >= 0),
  start_generation bigint NOT NULL CHECK (start_generation > 0),
  end_generation bigint NOT NULL CHECK (end_generation >= start_generation),
  event_count integer NOT NULL CHECK (event_count BETWEEN 1 AND 256),
  parent_event_hash varchar(64) NOT NULL CHECK (parent_event_hash ~ '^[0-9a-f]{64}$'),
  segment_hash varchar(64) NOT NULL CHECK (segment_hash ~ '^[0-9a-f]{64}$'),
  start_registry_hash varchar(64) NOT NULL CHECK (start_registry_hash ~ '^[0-9a-f]{64}$'),
  end_registry_hash varchar(64) NOT NULL CHECK (end_registry_hash ~ '^[0-9a-f]{64}$'),
  previous_checkpoint_hash varchar(64) NOT NULL CHECK (previous_checkpoint_hash ~ '^[0-9a-f]{64}$'),
  checkpoint_hash varchar(64) NOT NULL CHECK (checkpoint_hash ~ '^[0-9a-f]{64}$'),
  checkpoint_payload jsonb NOT NULL CHECK (jsonb_typeof(checkpoint_payload) = 'object'),
  start_registry_snapshot jsonb NOT NULL CHECK (jsonb_typeof(start_registry_snapshot) = 'object'),
  created_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT recovery_witness_segment_authority_index_uq UNIQUE (authority_id, segment_index),
  CONSTRAINT recovery_witness_segment_authority_generation_uq UNIQUE (authority_id, end_generation),
  CONSTRAINT recovery_witness_segment_authority_hash_uq UNIQUE (authority_id, checkpoint_hash),
  CONSTRAINT recovery_witness_segment_range_ck CHECK (end_generation - start_generation + 1 = event_count)
);
CREATE INDEX recovery_witness_segment_archive_time_idx
  ON recovery_witness_segment_checkpoints (authority_id, recorded_at DESC, segment_index DESC);

CREATE TABLE recovery_witness_segment_checkpoint_heads (
  authority_id varchar(128) PRIMARY KEY,
  segment_index bigint NOT NULL CHECK (segment_index >= 0),
  generation bigint NOT NULL CHECK (generation > 0),
  checkpoint_id uuid NOT NULL,
  checkpoint_hash varchar(64) NOT NULL CHECK (checkpoint_hash ~ '^[0-9a-f]{64}$'),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT recovery_witness_segment_head_fk FOREIGN KEY (checkpoint_id)
    REFERENCES recovery_witness_segment_checkpoints (checkpoint_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);

CREATE OR REPLACE FUNCTION reject_recovery_witness_segment_checkpoint_mutation()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'Recovery witness segment checkpoints are immutable and append-only.' USING ERRCODE = '55000';
END
$$;
CREATE TRIGGER recovery_witness_segment_checkpoints_no_update_delete
  BEFORE UPDATE OR DELETE ON recovery_witness_segment_checkpoints
  FOR EACH ROW EXECUTE FUNCTION reject_recovery_witness_segment_checkpoint_mutation();
CREATE TRIGGER recovery_witness_segment_checkpoints_no_truncate
  BEFORE TRUNCATE ON recovery_witness_segment_checkpoints
  FOR EACH STATEMENT EXECUTE FUNCTION reject_recovery_witness_segment_checkpoint_mutation();

CREATE OR REPLACE FUNCTION append_recovery_witness_segment_checkpoint(
  p_checkpoint_id uuid, p_authority_id varchar(128), p_segment_index bigint,
  p_start_generation bigint, p_end_generation bigint, p_event_count integer,
  p_parent_event_hash varchar(64), p_segment_hash varchar(64),
  p_start_registry_hash varchar(64), p_end_registry_hash varchar(64),
  p_previous_checkpoint_hash varchar(64), p_checkpoint_hash varchar(64),
  p_checkpoint_payload jsonb, p_start_registry_snapshot jsonb, p_created_at timestamptz,
  p_expected_segment_index bigint, p_expected_generation bigint, p_expected_checkpoint_hash varchar(64)
) RETURNS varchar(24)
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_head recovery_witness_segment_checkpoint_heads%ROWTYPE;
        v_existing recovery_witness_segment_checkpoints%ROWTYPE;
        v_zero constant varchar(64) := repeat('0', 64);
BEGIN
  IF p_checkpoint_id IS NULL OR p_authority_id IS NULL OR char_length(btrim(p_authority_id)) NOT BETWEEN 1 AND 128
    OR p_segment_index IS NULL OR p_segment_index < 0 OR p_start_generation IS NULL OR p_start_generation < 1
    OR p_end_generation IS NULL OR p_end_generation < p_start_generation
    OR p_event_count IS NULL OR p_event_count NOT BETWEEN 1 AND 256
    OR p_end_generation - p_start_generation + 1 <> p_event_count
    OR p_parent_event_hash IS NULL OR p_parent_event_hash !~ '^[0-9a-f]{64}$'
    OR p_segment_hash IS NULL OR p_segment_hash !~ '^[0-9a-f]{64}$'
    OR p_start_registry_hash IS NULL OR p_start_registry_hash !~ '^[0-9a-f]{64}$'
    OR p_end_registry_hash IS NULL OR p_end_registry_hash !~ '^[0-9a-f]{64}$'
    OR p_previous_checkpoint_hash IS NULL OR p_previous_checkpoint_hash !~ '^[0-9a-f]{64}$'
    OR p_checkpoint_hash IS NULL OR p_checkpoint_hash !~ '^[0-9a-f]{64}$'
    OR p_checkpoint_payload IS NULL OR jsonb_typeof(p_checkpoint_payload) <> 'object'
    OR p_checkpoint_payload->>'version' IS DISTINCT FROM '1'
    OR p_checkpoint_payload->>'checkpointId' IS DISTINCT FROM p_checkpoint_id::text
    OR p_checkpoint_payload->>'authorityId' IS DISTINCT FROM p_authority_id
    OR p_checkpoint_payload->>'segmentIndex' IS DISTINCT FROM p_segment_index::text
    OR p_checkpoint_payload->>'startGeneration' IS DISTINCT FROM p_start_generation::text
    OR p_checkpoint_payload->>'endGeneration' IS DISTINCT FROM p_end_generation::text
    OR p_checkpoint_payload->>'eventCount' IS DISTINCT FROM p_event_count::text
    OR p_checkpoint_payload->>'parentEventHash' IS DISTINCT FROM p_parent_event_hash
    OR p_checkpoint_payload->>'segmentHash' IS DISTINCT FROM p_segment_hash
    OR p_checkpoint_payload->>'startRegistryHash' IS DISTINCT FROM p_start_registry_hash
    OR p_checkpoint_payload->>'endRegistryHash' IS DISTINCT FROM p_end_registry_hash
    OR p_checkpoint_payload->>'previousCheckpointHash' IS DISTINCT FROM p_previous_checkpoint_hash
    OR (p_checkpoint_payload->>'createdAt')::timestamptz IS DISTINCT FROM p_created_at
    OR p_start_registry_snapshot IS NULL OR jsonb_typeof(p_start_registry_snapshot) <> 'object'
    OR p_start_registry_snapshot->>'authorityId' IS DISTINCT FROM p_authority_id
    OR p_created_at IS NULL OR p_expected_segment_index IS NULL OR p_expected_segment_index < -1
    OR p_expected_generation IS NULL OR p_expected_generation < 0
    OR p_expected_checkpoint_hash IS NULL OR p_expected_checkpoint_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Invalid recovery witness segment checkpoint.' USING ERRCODE = '22023';
  END IF;
  IF (p_expected_segment_index = -1 AND (p_expected_generation <> 0 OR p_expected_checkpoint_hash <> v_zero))
    OR (p_expected_segment_index >= 0 AND (p_expected_generation = 0 OR p_expected_checkpoint_hash = v_zero)) THEN
    RAISE EXCEPTION 'Invalid expected recovery witness checkpoint head.' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('recovery-witness-segment-archive:' || p_authority_id, 0));
  SELECT * INTO v_head FROM recovery_witness_segment_checkpoint_heads WHERE authority_id = p_authority_id FOR UPDATE;
  SELECT * INTO v_existing FROM recovery_witness_segment_checkpoints WHERE authority_id = p_authority_id AND checkpoint_id = p_checkpoint_id;
  IF FOUND THEN
    IF v_existing.segment_index = p_segment_index AND v_existing.checkpoint_hash = p_checkpoint_hash
      AND v_existing.checkpoint_payload = p_checkpoint_payload
      AND v_existing.start_registry_snapshot = p_start_registry_snapshot
      AND v_existing.start_registry_hash = p_start_registry_hash
      AND v_head.segment_index = p_segment_index AND v_head.generation = p_end_generation
      AND v_head.checkpoint_id = p_checkpoint_id AND v_head.checkpoint_hash = p_checkpoint_hash THEN
      RETURN 'IDEMPOTENT_REPLAY';
    END IF;
    RAISE EXCEPTION 'Checkpoint ID reused or no longer current archive head.' USING ERRCODE = '23505';
  END IF;
  IF v_head.authority_id IS NULL THEN
    IF p_expected_segment_index <> -1 OR p_expected_generation <> 0 OR p_expected_checkpoint_hash <> v_zero
      OR p_segment_index <> 0 OR p_start_generation <> 1 OR p_previous_checkpoint_hash <> v_zero THEN
      RAISE EXCEPTION 'Checkpoint archive genesis CAS failed.' USING ERRCODE = '40001';
    END IF;
  ELSE
    IF v_head.segment_index <> p_expected_segment_index OR v_head.generation <> p_expected_generation
      OR v_head.checkpoint_hash <> p_expected_checkpoint_hash
      OR p_segment_index <> v_head.segment_index + 1 OR p_start_generation <> v_head.generation + 1
      OR p_previous_checkpoint_hash <> v_head.checkpoint_hash THEN
      RAISE EXCEPTION 'Checkpoint archive compare-and-swap or chain continuity failed.' USING ERRCODE = '40001';
    END IF;
  END IF;
  INSERT INTO recovery_witness_segment_checkpoints (
    checkpoint_id, authority_id, segment_index, start_generation, end_generation, event_count,
    parent_event_hash, segment_hash, start_registry_hash, end_registry_hash, previous_checkpoint_hash,
    checkpoint_hash, checkpoint_payload, start_registry_snapshot, created_at
  ) VALUES (
    p_checkpoint_id, p_authority_id, p_segment_index, p_start_generation, p_end_generation, p_event_count,
    p_parent_event_hash, p_segment_hash, p_start_registry_hash, p_end_registry_hash, p_previous_checkpoint_hash,
    p_checkpoint_hash, p_checkpoint_payload, p_start_registry_snapshot, p_created_at
  );
  INSERT INTO recovery_witness_segment_checkpoint_heads (authority_id, segment_index, generation, checkpoint_id, checkpoint_hash)
  VALUES (p_authority_id, p_segment_index, p_end_generation, p_checkpoint_id, p_checkpoint_hash)
  ON CONFLICT (authority_id) DO UPDATE SET segment_index = EXCLUDED.segment_index,
    generation = EXCLUDED.generation, checkpoint_id = EXCLUDED.checkpoint_id,
    checkpoint_hash = EXCLUDED.checkpoint_hash, updated_at = clock_timestamp();
  RETURN 'ADVANCED';
END
$$;

REVOKE ALL ON recovery_witness_segment_checkpoints, recovery_witness_segment_checkpoint_heads FROM PUBLIC;
REVOKE ALL ON FUNCTION append_recovery_witness_segment_checkpoint(
  uuid, varchar, bigint, bigint, bigint, integer, varchar, varchar, varchar, varchar, varchar, varchar,
  jsonb, jsonb, timestamptz, bigint, bigint, varchar
) FROM PUBLIC;
COMMIT;