BEGIN;

-- Immutable archive copies are evidence for future retention policy; source challenges remain untouched.
CREATE INDEX recovery_witness_challenge_archive_candidates_idx
  ON recovery_root_transition_witness_challenges (authority_id, expires_at, challenge_nonce);

CREATE TABLE recovery_root_transition_witness_challenge_archive_batches (
  authority_id varchar(128) NOT NULL CHECK (char_length(btrim(authority_id)) BETWEEN 1 AND 128),
  generation bigint NOT NULL CHECK (generation > 0),
  previous_archive_hash varchar(64) NOT NULL CHECK (previous_archive_hash ~ '^[a-f0-9]{64}$'),
  archive_hash varchar(64) NOT NULL CHECK (archive_hash ~ '^[a-f0-9]{64}$'),
  cutoff_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL,
  entry_count integer NOT NULL CHECK (entry_count BETWEEN 1 AND 500),
  archive_payload jsonb NOT NULL CHECK (jsonb_typeof(archive_payload) = 'object'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (authority_id, generation),
  UNIQUE (authority_id, archive_hash),
  CHECK (generation <> 1 OR previous_archive_hash = repeat('0', 64)),
  CHECK (archive_payload->>'version' = '1'),
  CHECK (archive_payload->>'authorityId' = authority_id),
  CHECK ((archive_payload->>'archiveGeneration')::bigint = generation),
  CHECK (archive_payload->>'previousArchiveHash' = previous_archive_hash),
  CHECK (archive_payload->>'archiveHash' = archive_hash),
  CHECK ((archive_payload->>'entryCount')::integer = entry_count),
  CHECK (jsonb_typeof(archive_payload->'entries') = 'array'),
  CHECK (jsonb_array_length(archive_payload->'entries') = entry_count)
);

CREATE TABLE recovery_root_transition_witness_challenge_archive_items (
  authority_id varchar(128) NOT NULL,
  challenge_nonce varchar(64) NOT NULL,
  archive_generation bigint NOT NULL,
  entry_payload jsonb NOT NULL CHECK (jsonb_typeof(entry_payload) = 'object'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (authority_id, challenge_nonce),
  FOREIGN KEY (authority_id, archive_generation)
    REFERENCES recovery_root_transition_witness_challenge_archive_batches(authority_id, generation)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (authority_id, challenge_nonce)
    REFERENCES recovery_root_transition_witness_challenges(authority_id, challenge_nonce)
    ON UPDATE RESTRICT ON DELETE RESTRICT
);

CREATE TABLE recovery_root_transition_witness_challenge_archive_heads (
  authority_id varchar(128) PRIMARY KEY CHECK (char_length(btrim(authority_id)) BETWEEN 1 AND 128),
  generation bigint NOT NULL CHECK (generation > 0),
  archive_hash varchar(64) NOT NULL CHECK (archive_hash ~ '^[a-f0-9]{64}$'),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (authority_id, generation)
    REFERENCES recovery_root_transition_witness_challenge_archive_batches(authority_id, generation)
    ON UPDATE RESTRICT ON DELETE RESTRICT
);

CREATE FUNCTION reject_witness_challenge_archive_mutation()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Recovery witness challenge archive is append-only.' USING ERRCODE = '55000';
  END IF;
  RAISE EXCEPTION 'Recovery witness challenge archive is append-only.' USING ERRCODE = '55000';
END
$$;
CREATE TRIGGER recovery_witness_challenge_archive_batches_immutable
  BEFORE UPDATE OR DELETE ON recovery_root_transition_witness_challenge_archive_batches
  FOR EACH ROW EXECUTE FUNCTION reject_witness_challenge_archive_mutation();
CREATE TRIGGER recovery_witness_challenge_archive_batches_no_truncate
  BEFORE TRUNCATE ON recovery_root_transition_witness_challenge_archive_batches
  FOR EACH STATEMENT EXECUTE FUNCTION reject_witness_challenge_archive_mutation();
CREATE TRIGGER recovery_witness_challenge_archive_items_immutable
  BEFORE UPDATE OR DELETE ON recovery_root_transition_witness_challenge_archive_items
  FOR EACH ROW EXECUTE FUNCTION reject_witness_challenge_archive_mutation();
CREATE TRIGGER recovery_witness_challenge_archive_items_no_truncate
  BEFORE TRUNCATE ON recovery_root_transition_witness_challenge_archive_items
  FOR EACH STATEMENT EXECUTE FUNCTION reject_witness_challenge_archive_mutation();

CREATE FUNCTION append_recovery_root_transition_witness_challenge_archive(
  p_authority_id varchar(128), p_generation bigint, p_previous_hash varchar(64),
  p_archive_hash varchar(64), p_cutoff_at timestamptz, p_created_at timestamptz,
  p_entry_count integer, p_archive_payload jsonb
) RETURNS varchar(16) LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_head public.recovery_root_transition_witness_challenge_archive_heads%ROWTYPE;
  v_source public.recovery_root_transition_witness_challenges%ROWTYPE;
  v_entry jsonb;
  v_nonce varchar(64);
  v_count integer := 0;
  v_zero constant varchar(64) := repeat('0', 64);
BEGIN
  IF p_authority_id IS NULL OR char_length(btrim(p_authority_id)) NOT BETWEEN 1 AND 128
    OR p_generation IS NULL OR p_generation < 1
    OR p_previous_hash IS NULL OR p_previous_hash !~ '^[a-f0-9]{64}$'
    OR p_archive_hash IS NULL OR p_archive_hash !~ '^[a-f0-9]{64}$'
    OR p_cutoff_at IS NULL OR p_created_at IS NULL OR p_cutoff_at > p_created_at
    OR p_entry_count IS NULL OR p_entry_count NOT BETWEEN 1 AND 500
    OR p_archive_payload IS NULL OR jsonb_typeof(p_archive_payload) <> 'object'
    OR p_archive_payload->>'version' IS DISTINCT FROM '1'
    OR p_archive_payload->>'authorityId' IS DISTINCT FROM p_authority_id
    OR (p_archive_payload->>'archiveGeneration')::bigint IS DISTINCT FROM p_generation
    OR p_archive_payload->>'previousArchiveHash' IS DISTINCT FROM p_previous_hash
    OR p_archive_payload->>'archiveHash' IS DISTINCT FROM p_archive_hash
    OR (p_archive_payload->>'entryCount')::integer IS DISTINCT FROM p_entry_count
    OR (p_archive_payload->>'cutoffAt')::timestamptz IS DISTINCT FROM p_cutoff_at
    OR (p_archive_payload->>'createdAt')::timestamptz IS DISTINCT FROM p_created_at
    OR jsonb_typeof(p_archive_payload->'entries') IS DISTINCT FROM 'array'
    OR jsonb_array_length(p_archive_payload->'entries') IS DISTINCT FROM p_entry_count
    OR (p_generation = 1 AND p_previous_hash <> v_zero) THEN
    RAISE EXCEPTION 'Recovery witness challenge archive input is invalid.' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('recovery-root-transition-witness-challenge-archive:' || p_authority_id, 0));
  SELECT * INTO v_head FROM public.recovery_root_transition_witness_challenge_archive_heads
    WHERE authority_id = p_authority_id FOR UPDATE;
  IF v_head.authority_id IS NULL THEN
    IF p_generation <> 1 OR p_previous_hash <> v_zero THEN
      RAISE EXCEPTION 'Recovery witness challenge archive genesis CAS failed.' USING ERRCODE = '40001';
    END IF;
  ELSIF p_generation <> v_head.generation + 1 OR p_previous_hash <> v_head.archive_hash THEN
    RAISE EXCEPTION 'Recovery witness challenge archive high-water CAS failed.' USING ERRCODE = '40001';
  END IF;

  INSERT INTO public.recovery_root_transition_witness_challenge_archive_batches(
    authority_id, generation, previous_archive_hash, archive_hash, cutoff_at,
    created_at, entry_count, archive_payload)
  VALUES (p_authority_id, p_generation, p_previous_hash, p_archive_hash,
    p_cutoff_at, p_created_at, p_entry_count, p_archive_payload);

  FOR v_entry IN SELECT value FROM jsonb_array_elements(p_archive_payload->'entries') LOOP
    v_nonce := v_entry->>'challengeNonce';
    SELECT * INTO v_source FROM public.recovery_root_transition_witness_challenges
      WHERE authority_id = p_authority_id AND challenge_nonce = v_nonce FOR SHARE;
    IF v_source.authority_id IS NULL
      OR v_entry->>'authorityId' IS DISTINCT FROM v_source.authority_id
      OR (v_entry->>'witnessGeneration')::bigint IS DISTINCT FROM v_source.witness_generation
      OR v_entry->>'previousWitnessHash' IS DISTINCT FROM v_source.previous_witness_hash
      OR (v_entry->>'rootTransitionGeneration')::bigint IS DISTINCT FROM v_source.root_transition_generation
      OR v_entry->>'rootTransitionHash' IS DISTINCT FROM v_source.root_transition_hash
      OR (v_entry->>'issuedAt')::timestamptz IS DISTINCT FROM v_source.issued_at
      OR (v_entry->>'expiresAt')::timestamptz IS DISTINCT FROM v_source.expires_at
      OR (CASE WHEN v_entry->'consumedAt' = 'null'::jsonb THEN NULL ELSE (v_entry->>'consumedAt')::timestamptz END) IS DISTINCT FROM v_source.consumed_at
      OR (v_entry->>'consumedCheckpointHash') IS DISTINCT FROM v_source.consumed_checkpoint_hash
      OR (v_entry->>'recordedAt')::timestamptz IS DISTINCT FROM date_trunc('milliseconds', v_source.recorded_at)
      OR v_source.recorded_at > p_created_at
      OR v_source.expires_at > p_cutoff_at
      OR EXISTS (SELECT 1 FROM public.recovery_root_transition_witness_challenge_archive_items i
        WHERE i.authority_id = p_authority_id AND i.challenge_nonce = v_nonce) THEN
      RAISE EXCEPTION 'Recovery witness challenge archive entry is not an exact expired source row.' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.recovery_root_transition_witness_challenge_archive_items(
      authority_id, challenge_nonce, archive_generation, entry_payload)
    VALUES (p_authority_id, v_nonce, p_generation, v_entry);
    v_count := v_count + 1;
  END LOOP;

  IF v_count <> p_entry_count THEN
    RAISE EXCEPTION 'Recovery witness challenge archive entry count mismatch.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.recovery_root_transition_witness_challenge_archive_heads(
    authority_id, generation, archive_hash)
  VALUES (p_authority_id, p_generation, p_archive_hash)
  ON CONFLICT (authority_id) DO UPDATE SET generation = EXCLUDED.generation,
    archive_hash = EXCLUDED.archive_hash, updated_at = clock_timestamp();
  RETURN 'ARCHIVED';
END
$$;

REVOKE ALL ON recovery_root_transition_witness_challenge_archive_batches,
  recovery_root_transition_witness_challenge_archive_items,
  recovery_root_transition_witness_challenge_archive_heads FROM PUBLIC;
REVOKE ALL ON FUNCTION append_recovery_root_transition_witness_challenge_archive(
  varchar, bigint, varchar, varchar, timestamptz, timestamptz, integer, jsonb) FROM PUBLIC;
COMMIT;
