BEGIN;

-- Install only on the separately administered recovery-root trust-store endpoint.
-- This store must not share credentials or an operational failure domain with the application DB.
CREATE TABLE recovery_root_key_transitions (
  authority_id varchar(128) NOT NULL CHECK (char_length(btrim(authority_id)) BETWEEN 1 AND 128),
  generation bigint NOT NULL CHECK (generation > 0),
  previous_transition_hash varchar(64) NOT NULL CHECK (previous_transition_hash ~ '^[a-f0-9]{64}$'),
  transition_hash varchar(64) NOT NULL CHECK (transition_hash ~ '^[a-f0-9]{64}$'),
  transition_payload jsonb NOT NULL CHECK (jsonb_typeof(transition_payload) = 'object'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (authority_id, generation),
  UNIQUE (authority_id, transition_hash),
  CHECK (generation <> 1 OR previous_transition_hash = repeat('0', 64))
);

CREATE TABLE recovery_root_key_transition_heads (
  authority_id varchar(128) PRIMARY KEY CHECK (char_length(btrim(authority_id)) BETWEEN 1 AND 128),
  generation bigint NOT NULL CHECK (generation > 0),
  transition_hash varchar(64) NOT NULL CHECK (transition_hash ~ '^[a-f0-9]{64}$'),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (authority_id, generation)
    REFERENCES recovery_root_key_transitions(authority_id, generation)
    ON UPDATE RESTRICT ON DELETE RESTRICT
);

CREATE FUNCTION reject_recovery_root_transition_mutation()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'Recovery root-key transition history is append-only.' USING ERRCODE = '55000';
END
$$;
CREATE TRIGGER recovery_root_key_transitions_no_update_delete
  BEFORE UPDATE OR DELETE ON recovery_root_key_transitions
  FOR EACH ROW EXECUTE FUNCTION reject_recovery_root_transition_mutation();
CREATE TRIGGER recovery_root_key_transitions_no_truncate
  BEFORE TRUNCATE ON recovery_root_key_transitions
  FOR EACH STATEMENT EXECUTE FUNCTION reject_recovery_root_transition_mutation();

CREATE FUNCTION append_recovery_root_key_transition(
  p_authority_id varchar(128), p_generation bigint, p_previous_transition_hash varchar(64),
  p_transition_hash varchar(64), p_transition_payload jsonb,
  p_expected_generation bigint, p_expected_transition_hash varchar(64)
) RETURNS varchar(24) LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_head public.recovery_root_key_transition_heads%ROWTYPE;
  v_existing public.recovery_root_key_transitions%ROWTYPE;
  v_zero constant varchar(64) := repeat('0', 64);
BEGIN
  IF p_authority_id IS NULL OR char_length(btrim(p_authority_id)) NOT BETWEEN 1 AND 128
    OR p_generation IS NULL OR p_generation < 1
    OR p_previous_transition_hash IS NULL OR p_previous_transition_hash !~ '^[a-f0-9]{64}$'
    OR p_transition_hash IS NULL OR p_transition_hash !~ '^[a-f0-9]{64}$'
    OR p_transition_payload IS NULL OR jsonb_typeof(p_transition_payload) IS DISTINCT FROM 'object'
    OR NOT (p_transition_payload ?& ARRAY['version', 'authorityId', 'generation', 'previousTransitionHash',
      'oldRootKeyId', 'oldRootFingerprint', 'newRootKeyId', 'newRootPublicKeyPem', 'newRootFingerprint',
      'issuedAt', 'notBefore', 'expiresAt', 'oldRootSignatureBase64', 'newRootProofBase64'])
    OR (p_transition_payload - ARRAY['version', 'authorityId', 'generation', 'previousTransitionHash',
      'oldRootKeyId', 'oldRootFingerprint', 'newRootKeyId', 'newRootPublicKeyPem', 'newRootFingerprint',
      'issuedAt', 'notBefore', 'expiresAt', 'oldRootSignatureBase64', 'newRootProofBase64']) <> '{}'::jsonb
    OR p_transition_payload->>'version' IS DISTINCT FROM '1'
    OR p_transition_payload->>'authorityId' IS DISTINCT FROM p_authority_id
    OR (p_transition_payload->>'generation')::bigint IS DISTINCT FROM p_generation
    OR p_transition_payload->>'previousTransitionHash' IS DISTINCT FROM p_previous_transition_hash
    OR p_expected_generation IS NULL OR p_expected_generation < 0
    OR p_expected_transition_hash IS NULL OR p_expected_transition_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Invalid recovery root-key transition record.' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('recovery-root-transition:' || p_authority_id, 0));
  SELECT * INTO v_head FROM public.recovery_root_key_transition_heads
    WHERE authority_id = p_authority_id FOR UPDATE;
  SELECT * INTO v_existing FROM public.recovery_root_key_transitions
    WHERE authority_id = p_authority_id AND generation = p_generation;
  IF FOUND THEN
    IF v_existing.transition_hash = p_transition_hash
      AND v_existing.previous_transition_hash = p_previous_transition_hash
      AND v_existing.transition_payload = p_transition_payload
      AND v_head.generation = p_generation AND v_head.transition_hash = p_transition_hash THEN
      RETURN 'IDEMPOTENT_REPLAY';
    END IF;
    RAISE EXCEPTION 'Recovery root-key transition generation already exists with different content.' USING ERRCODE = '23505';
  END IF;

  IF v_head.authority_id IS NULL THEN
    IF p_expected_generation <> 0 OR p_expected_transition_hash <> v_zero
      OR p_generation <> 1 OR p_previous_transition_hash <> v_zero THEN
      RAISE EXCEPTION 'Recovery root-key transition genesis CAS failed.' USING ERRCODE = '40001';
    END IF;
  ELSE
    IF v_head.generation <> p_expected_generation
      OR v_head.transition_hash <> p_expected_transition_hash
      OR p_generation <> v_head.generation + 1
      OR p_previous_transition_hash <> v_head.transition_hash THEN
      RAISE EXCEPTION 'Recovery root-key transition CAS or chain continuity failed.' USING ERRCODE = '40001';
    END IF;
  END IF;

  INSERT INTO public.recovery_root_key_transitions(authority_id, generation, previous_transition_hash,
    transition_hash, transition_payload)
  VALUES (p_authority_id, p_generation, p_previous_transition_hash, p_transition_hash, p_transition_payload);
  INSERT INTO public.recovery_root_key_transition_heads(authority_id, generation, transition_hash)
  VALUES (p_authority_id, p_generation, p_transition_hash)
  ON CONFLICT (authority_id) DO UPDATE SET generation = EXCLUDED.generation,
    transition_hash = EXCLUDED.transition_hash, updated_at = clock_timestamp();
  RETURN 'ADVANCED';
END
$$;

REVOKE ALL ON recovery_root_key_transitions, recovery_root_key_transition_heads FROM PUBLIC;
REVOKE ALL ON FUNCTION append_recovery_root_key_transition(varchar, bigint, varchar, varchar, jsonb, bigint, varchar) FROM PUBLIC;
COMMIT;