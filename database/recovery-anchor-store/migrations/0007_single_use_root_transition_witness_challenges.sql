BEGIN;

-- Persist unpredictable, short-lived witness challenges before requesting independent signatures.
CREATE TABLE recovery_root_transition_witness_challenges (
  authority_id varchar(128) NOT NULL CHECK (char_length(btrim(authority_id)) BETWEEN 1 AND 128),
  challenge_nonce varchar(64) NOT NULL CHECK (challenge_nonce ~ '^[a-f0-9]{64}$'),
  witness_generation bigint NOT NULL CHECK (witness_generation > 0),
  previous_witness_hash varchar(64) NOT NULL CHECK (previous_witness_hash ~ '^[a-f0-9]{64}$'),
  root_transition_generation bigint NOT NULL CHECK (root_transition_generation >= 0),
  root_transition_hash varchar(64) NOT NULL CHECK (root_transition_hash ~ '^[a-f0-9]{64}$'),
  issued_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  consumed_checkpoint_hash varchar(64),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (authority_id, challenge_nonce),
  CHECK (expires_at > issued_at AND expires_at <= issued_at + interval '5 minutes'),
  CHECK (witness_generation <> 1 OR previous_witness_hash = repeat('0', 64)),
  CHECK (root_transition_generation <> 0 OR root_transition_hash = repeat('0', 64)),
  CHECK ((consumed_at IS NULL AND consumed_checkpoint_hash IS NULL)
    OR (consumed_at IS NOT NULL AND consumed_checkpoint_hash IS NOT NULL
      AND consumed_checkpoint_hash ~ '^[a-f0-9]{64}$'))
);
CREATE INDEX recovery_root_transition_witness_challenges_expiry_idx
  ON recovery_root_transition_witness_challenges (expires_at) WHERE consumed_at IS NULL;

CREATE FUNCTION reject_recovery_root_transition_witness_challenge_mutation()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Recovery witness challenges cannot be deleted.' USING ERRCODE = '55000';
  END IF;
  IF OLD.consumed_at IS NOT NULL OR NEW.consumed_at IS NULL
    OR NEW.authority_id IS DISTINCT FROM OLD.authority_id
    OR NEW.challenge_nonce IS DISTINCT FROM OLD.challenge_nonce
    OR NEW.witness_generation IS DISTINCT FROM OLD.witness_generation
    OR NEW.previous_witness_hash IS DISTINCT FROM OLD.previous_witness_hash
    OR NEW.root_transition_generation IS DISTINCT FROM OLD.root_transition_generation
    OR NEW.root_transition_hash IS DISTINCT FROM OLD.root_transition_hash
    OR NEW.issued_at IS DISTINCT FROM OLD.issued_at
    OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
    OR NEW.consumed_checkpoint_hash IS NULL
    OR NEW.consumed_checkpoint_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Recovery witness challenge permits only one immutable consume transition.' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER recovery_root_transition_witness_challenge_no_delete_or_rewrite
  BEFORE UPDATE OR DELETE ON recovery_root_transition_witness_challenges
  FOR EACH ROW EXECUTE FUNCTION reject_recovery_root_transition_witness_challenge_mutation();
CREATE FUNCTION reject_recovery_root_transition_witness_challenge_truncate()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'Recovery witness challenges cannot be truncated.' USING ERRCODE = '55000';
END
$$;
CREATE TRIGGER recovery_root_transition_witness_challenge_no_truncate
  BEFORE TRUNCATE ON recovery_root_transition_witness_challenges
  FOR EACH STATEMENT EXECUTE FUNCTION reject_recovery_root_transition_witness_challenge_truncate();

CREATE FUNCTION issue_recovery_root_transition_witness_challenge(
  p_authority_id varchar(128), p_expected_generation bigint, p_previous_hash varchar(64),
  p_root_generation bigint, p_root_hash varchar(64), p_nonce varchar(64),
  p_issued_at timestamptz, p_expires_at timestamptz, p_now timestamptz
) RETURNS varchar(16) LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_head public.recovery_root_transition_witness_heads%ROWTYPE;
  v_generation bigint := 0;
  v_hash varchar(64) := repeat('0', 64);
  v_root_generation bigint := 0;
  v_root_hash varchar(64) := repeat('0', 64);
BEGIN
  IF p_authority_id IS NULL OR char_length(btrim(p_authority_id)) NOT BETWEEN 1 AND 128
    OR p_expected_generation IS NULL OR p_expected_generation < 0
    OR p_previous_hash IS NULL OR p_previous_hash !~ '^[a-f0-9]{64}$'
    OR p_root_generation IS NULL OR p_root_generation < 0
    OR p_root_hash IS NULL OR p_root_hash !~ '^[a-f0-9]{64}$'
    OR (p_root_generation = 0 AND p_root_hash <> v_hash)
    OR p_nonce IS NULL OR p_nonce !~ '^[a-f0-9]{64}$'
    OR p_issued_at IS NULL OR p_expires_at IS NULL OR p_now IS NULL
    OR p_issued_at > p_now OR p_expires_at <= p_now
    OR p_expires_at <= p_issued_at OR p_expires_at > p_issued_at + interval '5 minutes' THEN
    RAISE EXCEPTION 'Recovery witness challenge input is invalid.' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('recovery-root-transition-witness:' || p_authority_id, 0));
  SELECT * INTO v_head FROM public.recovery_root_transition_witness_heads
    WHERE authority_id = p_authority_id FOR UPDATE;
  IF v_head.authority_id IS NOT NULL THEN
    v_generation := v_head.generation;
    v_hash := v_head.checkpoint_hash;
    v_root_generation := v_head.root_transition_generation;
    v_root_hash := v_head.root_transition_hash;
  END IF;
  IF p_expected_generation <> v_generation OR p_previous_hash <> v_hash
    OR p_root_generation < v_root_generation
    OR (p_root_generation = v_root_generation AND p_root_hash <> v_root_hash) THEN
    RAISE EXCEPTION 'Recovery witness challenge high-water CAS failed.' USING ERRCODE = '40001';
  END IF;
  INSERT INTO public.recovery_root_transition_witness_challenges(
    authority_id, challenge_nonce, witness_generation, previous_witness_hash,
    root_transition_generation, root_transition_hash, issued_at, expires_at)
  VALUES (p_authority_id, p_nonce, p_expected_generation + 1, p_previous_hash,
    p_root_generation, p_root_hash, p_issued_at, p_expires_at);
  RETURN 'ISSUED';
END
$$;

CREATE FUNCTION consume_recovery_root_transition_witness_challenge(
  p_authority_id varchar(128), p_generation bigint, p_previous_hash varchar(64),
  p_root_generation bigint, p_root_hash varchar(64), p_nonce varchar(64),
  p_checkpoint_hash varchar(64), p_checkpoint_issued_at timestamptz,
  p_checkpoint_expires_at timestamptz, p_now timestamptz
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_rows integer;
BEGIN
  UPDATE public.recovery_root_transition_witness_challenges
    SET consumed_at = p_now, consumed_checkpoint_hash = p_checkpoint_hash
    WHERE authority_id = p_authority_id AND challenge_nonce = p_nonce
      AND witness_generation = p_generation AND previous_witness_hash = p_previous_hash
      AND root_transition_generation = p_root_generation AND root_transition_hash = p_root_hash
      AND issued_at = p_checkpoint_issued_at AND expires_at = p_checkpoint_expires_at
      AND consumed_at IS NULL AND issued_at <= p_now AND expires_at > p_now
      AND p_checkpoint_hash ~ '^[a-f0-9]{64}$';
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows = 1;
END
$$;

REVOKE ALL ON recovery_root_transition_witness_challenges FROM PUBLIC;
REVOKE ALL ON FUNCTION issue_recovery_root_transition_witness_challenge(varchar, bigint, varchar, bigint, varchar, varchar, timestamptz, timestamptz, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION consume_recovery_root_transition_witness_challenge(varchar, bigint, varchar, bigint, varchar, varchar, varchar, timestamptz, timestamptz, timestamptz) FROM PUBLIC;
COMMIT;
