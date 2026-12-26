BEGIN;

-- Apply only to a separately administered witness database, not an application or trust-store DB.
CREATE TABLE recovery_root_transition_witness_checkpoints (
  authority_id varchar(128) NOT NULL CHECK (char_length(btrim(authority_id)) BETWEEN 1 AND 128),
  generation bigint NOT NULL CHECK (generation > 0),
  previous_checkpoint_hash varchar(64) NOT NULL CHECK (previous_checkpoint_hash ~ '^[a-f0-9]{64}$'),
  checkpoint_hash varchar(64) NOT NULL CHECK (checkpoint_hash ~ '^[a-f0-9]{64}$'),
  root_transition_generation bigint NOT NULL CHECK (root_transition_generation >= 0),
  root_transition_hash varchar(64) NOT NULL CHECK (root_transition_hash ~ '^[a-f0-9]{64}$'),
  challenge_nonce varchar(64) NOT NULL CHECK (challenge_nonce ~ '^[a-f0-9]{64}$'),
  checkpoint_payload jsonb NOT NULL CHECK (jsonb_typeof(checkpoint_payload) = 'object'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (authority_id, generation),
  UNIQUE (authority_id, checkpoint_hash),
  UNIQUE (authority_id, challenge_nonce),
  CHECK (generation <> 1 OR previous_checkpoint_hash = repeat('0', 64)),
  CHECK (root_transition_generation <> 0 OR root_transition_hash = repeat('0', 64))
);

CREATE TABLE recovery_root_transition_witness_heads (
  authority_id varchar(128) PRIMARY KEY CHECK (char_length(btrim(authority_id)) BETWEEN 1 AND 128),
  generation bigint NOT NULL CHECK (generation > 0),
  checkpoint_hash varchar(64) NOT NULL CHECK (checkpoint_hash ~ '^[a-f0-9]{64}$'),
  root_transition_generation bigint NOT NULL CHECK (root_transition_generation >= 0),
  root_transition_hash varchar(64) NOT NULL CHECK (root_transition_hash ~ '^[a-f0-9]{64}$'),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (authority_id, generation)
    REFERENCES recovery_root_transition_witness_checkpoints(authority_id, generation)
    ON UPDATE RESTRICT ON DELETE RESTRICT
);

CREATE FUNCTION reject_recovery_root_transition_witness_mutation()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'Recovery root-transition witness history is append-only.' USING ERRCODE = '55000';
END
$$;
CREATE TRIGGER recovery_root_transition_witness_no_update_delete
  BEFORE UPDATE OR DELETE ON recovery_root_transition_witness_checkpoints
  FOR EACH ROW EXECUTE FUNCTION reject_recovery_root_transition_witness_mutation();
CREATE TRIGGER recovery_root_transition_witness_no_truncate
  BEFORE TRUNCATE ON recovery_root_transition_witness_checkpoints
  FOR EACH STATEMENT EXECUTE FUNCTION reject_recovery_root_transition_witness_mutation();

CREATE FUNCTION append_recovery_root_transition_witness_checkpoint(
  p_authority_id varchar(128), p_generation bigint, p_previous_hash varchar(64),
  p_checkpoint_hash varchar(64), p_root_generation bigint, p_root_hash varchar(64),
  p_challenge_nonce varchar(64), p_checkpoint_payload jsonb
) RETURNS varchar(24) LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_head public.recovery_root_transition_witness_heads%ROWTYPE;
  v_zero constant varchar(64) := repeat('0', 64);
BEGIN
  IF p_authority_id IS NULL OR char_length(btrim(p_authority_id)) NOT BETWEEN 1 AND 128
    OR p_generation IS NULL OR p_generation < 1
    OR p_previous_hash IS NULL OR p_previous_hash !~ '^[a-f0-9]{64}$'
    OR p_checkpoint_hash IS NULL OR p_checkpoint_hash !~ '^[a-f0-9]{64}$'
    OR p_root_generation IS NULL OR p_root_generation < 0
    OR p_root_hash IS NULL OR p_root_hash !~ '^[a-f0-9]{64}$'
    OR (p_root_generation = 0 AND p_root_hash <> v_zero)
    OR p_challenge_nonce IS NULL OR p_challenge_nonce !~ '^[a-f0-9]{64}$'
    OR p_checkpoint_payload IS NULL OR jsonb_typeof(p_checkpoint_payload) <> 'object'
    OR p_checkpoint_payload->>'version' IS DISTINCT FROM '1'
    OR p_checkpoint_payload->>'authorityId' IS DISTINCT FROM p_authority_id
    OR (p_checkpoint_payload->>'witnessGeneration')::bigint IS DISTINCT FROM p_generation
    OR p_checkpoint_payload->>'previousWitnessHash' IS DISTINCT FROM p_previous_hash
    OR p_checkpoint_payload->>'checkpointHash' IS DISTINCT FROM p_checkpoint_hash
    OR (p_checkpoint_payload->>'rootTransitionGeneration')::bigint IS DISTINCT FROM p_root_generation
    OR p_checkpoint_payload->>'rootTransitionHash' IS DISTINCT FROM p_root_hash
    OR p_checkpoint_payload->>'challengeNonce' IS DISTINCT FROM p_challenge_nonce THEN
    RAISE EXCEPTION 'Recovery witness checkpoint payload is inconsistent.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_head FROM public.recovery_root_transition_witness_heads
    WHERE authority_id = p_authority_id FOR UPDATE;
  IF v_head.authority_id IS NULL THEN
    IF p_generation <> 1 OR p_previous_hash <> v_zero THEN
      RAISE EXCEPTION 'Recovery witness genesis CAS failed.' USING ERRCODE = '40001';
    END IF;
  ELSE
    IF p_generation <> v_head.generation + 1 OR p_previous_hash <> v_head.checkpoint_hash
      OR p_root_generation < v_head.root_transition_generation
      OR (p_root_generation = v_head.root_transition_generation AND p_root_hash <> v_head.root_transition_hash)
      THEN
      RAISE EXCEPTION 'Recovery witness CAS or root-transition monotonicity failed.' USING ERRCODE = '40001';
    END IF;
  END IF;

  INSERT INTO public.recovery_root_transition_witness_checkpoints(
    authority_id, generation, previous_checkpoint_hash, checkpoint_hash,
    root_transition_generation, root_transition_hash, challenge_nonce, checkpoint_payload)
  VALUES (p_authority_id, p_generation, p_previous_hash, p_checkpoint_hash,
    p_root_generation, p_root_hash, p_challenge_nonce, p_checkpoint_payload);
  INSERT INTO public.recovery_root_transition_witness_heads(
    authority_id, generation, checkpoint_hash, root_transition_generation, root_transition_hash)
  VALUES (p_authority_id, p_generation, p_checkpoint_hash, p_root_generation, p_root_hash)
  ON CONFLICT (authority_id) DO UPDATE SET generation = EXCLUDED.generation,
    checkpoint_hash = EXCLUDED.checkpoint_hash, root_transition_generation = EXCLUDED.root_transition_generation,
    root_transition_hash = EXCLUDED.root_transition_hash, updated_at = clock_timestamp();
  RETURN 'ADVANCED';
END
$$;

REVOKE ALL ON recovery_root_transition_witness_checkpoints, recovery_root_transition_witness_heads FROM PUBLIC;
REVOKE ALL ON FUNCTION append_recovery_root_transition_witness_checkpoint(varchar, bigint, varchar, varchar, bigint, varchar, varchar, jsonb) FROM PUBLIC;
COMMIT;
[exit status 0]