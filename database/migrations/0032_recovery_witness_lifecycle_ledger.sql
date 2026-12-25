BEGIN;

-- Durable authority-scoped witness lifecycle history. Event payloads are stored
-- verbatim as JSONB; event hashes are computed by the application verifier.
CREATE TABLE recovery_witness_lifecycle_events (
  event_id uuid PRIMARY KEY,
  authority_id varchar(128) NOT NULL CHECK (char_length(btrim(authority_id)) BETWEEN 1 AND 128),
  generation bigint NOT NULL CHECK (generation > 0),
  witness_id varchar(128) NOT NULL CHECK (char_length(btrim(witness_id)) BETWEEN 1 AND 128),
  action varchar(24) NOT NULL CHECK (action IN ('REGISTER','SUSPEND','REINSTATE','ROTATE_KEY','REVOKE')),
  previous_event_hash varchar(64) NOT NULL CHECK (previous_event_hash ~ '^[0-9a-f]{64}$'),
  event_hash varchar(64) NOT NULL CHECK (event_hash ~ '^[0-9a-f]{64}$'),
  event_payload jsonb NOT NULL CHECK (jsonb_typeof(event_payload) = 'object'),
  occurred_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT recovery_witness_lifecycle_authority_generation_uq UNIQUE (authority_id, generation),
  CONSTRAINT recovery_witness_lifecycle_authority_event_uq UNIQUE (authority_id, event_id),
  CONSTRAINT recovery_witness_lifecycle_authority_hash_uq UNIQUE (authority_id, event_hash)
);
CREATE INDEX recovery_witness_lifecycle_witness_time_idx
  ON recovery_witness_lifecycle_events (authority_id, witness_id, occurred_at DESC, generation DESC);

CREATE TABLE recovery_witness_lifecycle_heads (
  authority_id varchar(128) PRIMARY KEY CHECK (char_length(btrim(authority_id)) BETWEEN 1 AND 128),
  generation bigint NOT NULL CHECK (generation > 0),
  event_id uuid NOT NULL,
  event_hash varchar(64) NOT NULL CHECK (event_hash ~ '^[0-9a-f]{64}$'),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT recovery_witness_lifecycle_head_event_fk
    FOREIGN KEY (authority_id, generation)
    REFERENCES recovery_witness_lifecycle_events (authority_id, generation)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT recovery_witness_lifecycle_head_id_fk
    FOREIGN KEY (authority_id, event_id)
    REFERENCES recovery_witness_lifecycle_events (authority_id, event_id)
    ON UPDATE RESTRICT ON DELETE RESTRICT
);

CREATE OR REPLACE FUNCTION reject_recovery_witness_lifecycle_mutation()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'Recovery witness lifecycle events are permanent and append-only.' USING ERRCODE = '55000';
END
$$;
CREATE TRIGGER recovery_witness_lifecycle_no_update_delete
  BEFORE UPDATE OR DELETE ON recovery_witness_lifecycle_events
  FOR EACH ROW EXECUTE FUNCTION reject_recovery_witness_lifecycle_mutation();
CREATE TRIGGER recovery_witness_lifecycle_no_truncate
  BEFORE TRUNCATE ON recovery_witness_lifecycle_events
  FOR EACH STATEMENT EXECUTE FUNCTION reject_recovery_witness_lifecycle_mutation();

CREATE OR REPLACE FUNCTION append_recovery_witness_lifecycle_event(
  p_event_id uuid, p_authority_id varchar(128), p_generation bigint,
  p_witness_id varchar(128), p_action varchar(24), p_previous_event_hash varchar(64),
  p_event_hash varchar(64), p_event_payload jsonb, p_occurred_at timestamptz,
  p_expected_generation bigint, p_expected_head_hash varchar(64)
) RETURNS varchar(24)
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_head recovery_witness_lifecycle_heads%ROWTYPE;
        v_existing recovery_witness_lifecycle_events%ROWTYPE;
        v_genesis constant varchar(64) := repeat('0', 64);
BEGIN
  IF p_event_id IS NULL OR p_authority_id IS NULL OR char_length(btrim(p_authority_id)) NOT BETWEEN 1 AND 128
    OR p_generation IS NULL OR p_generation < 1 OR p_witness_id IS NULL
    OR char_length(btrim(p_witness_id)) NOT BETWEEN 1 AND 128
    OR p_action NOT IN ('REGISTER','SUSPEND','REINSTATE','ROTATE_KEY','REVOKE')
    OR p_previous_event_hash IS NULL OR p_previous_event_hash !~ '^[0-9a-f]{64}$'
    OR p_event_hash IS NULL OR p_event_hash !~ '^[0-9a-f]{64}$'
    OR p_event_payload IS NULL OR jsonb_typeof(p_event_payload) <> 'object'
    OR p_event_payload->>'version' IS DISTINCT FROM '1'
    OR p_event_payload->>'eventId' IS DISTINCT FROM p_event_id::text
    OR p_event_payload->>'authorityId' IS DISTINCT FROM p_authority_id
    OR p_event_payload->>'generation' IS DISTINCT FROM p_generation::text
    OR p_event_payload->>'witnessId' IS DISTINCT FROM p_witness_id
    OR p_event_payload->>'action' IS DISTINCT FROM p_action
    OR p_event_payload->>'previousEventHash' IS DISTINCT FROM p_previous_event_hash
    OR p_occurred_at IS NULL OR p_expected_generation IS NULL OR p_expected_generation < 0
    OR p_expected_head_hash IS NULL OR p_expected_head_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Invalid recovery witness lifecycle event.' USING ERRCODE = '22023';
  END IF;
  IF (p_expected_generation = 0 AND p_expected_head_hash <> v_genesis)
    OR (p_expected_generation > 0 AND p_expected_head_hash = v_genesis) THEN
    RAISE EXCEPTION 'Invalid expected witness lifecycle head.' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('recovery-witness-lifecycle:' || p_authority_id, 0));
  SELECT * INTO v_head FROM recovery_witness_lifecycle_heads WHERE authority_id = p_authority_id FOR UPDATE;
  SELECT * INTO v_existing FROM recovery_witness_lifecycle_events
    WHERE authority_id = p_authority_id AND event_id = p_event_id;
  IF FOUND THEN
    IF v_existing.generation = p_generation AND v_existing.event_hash = p_event_hash
      AND v_existing.event_payload = p_event_payload
      AND v_head.authority_id = p_authority_id AND v_head.generation = p_generation
      AND v_head.event_id = p_event_id AND v_head.event_hash = p_event_hash THEN
      RETURN 'IDEMPOTENT_REPLAY';
    END IF;
    RAISE EXCEPTION 'Witness lifecycle event ID reused or no longer current head.' USING ERRCODE = '23505';
  END IF;

  IF v_head.authority_id IS NULL THEN
    IF p_expected_generation <> 0 OR p_expected_head_hash <> v_genesis THEN
      RAISE EXCEPTION 'Witness lifecycle genesis CAS failed.' USING ERRCODE = '40001';
    END IF;
  ELSIF v_head.generation <> p_expected_generation OR v_head.event_hash <> p_expected_head_hash THEN
    RAISE EXCEPTION 'Witness lifecycle compare-and-swap conflict.' USING ERRCODE = '40001';
  END IF;
  IF p_generation <> p_expected_generation + 1 OR p_previous_event_hash <> p_expected_head_hash THEN
    RAISE EXCEPTION 'Witness lifecycle generation or parent hash is not contiguous.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO recovery_witness_lifecycle_events (
    event_id, authority_id, generation, witness_id, action, previous_event_hash,
    event_hash, event_payload, occurred_at
  ) VALUES (
    p_event_id, p_authority_id, p_generation, p_witness_id, p_action, p_previous_event_hash,
    p_event_hash, p_event_payload, p_occurred_at
  );
  INSERT INTO recovery_witness_lifecycle_heads (authority_id, generation, event_id, event_hash)
  VALUES (p_authority_id, p_generation, p_event_id, p_event_hash)
  ON CONFLICT (authority_id) DO UPDATE SET generation = EXCLUDED.generation,
    event_id = EXCLUDED.event_id, event_hash = EXCLUDED.event_hash, updated_at = clock_timestamp();
  RETURN 'ADVANCED';
END
$$;

-- No application role is granted access here. Runtime grants require a separate review.
REVOKE ALL ON recovery_witness_lifecycle_events, recovery_witness_lifecycle_heads FROM PUBLIC;
REVOKE ALL ON FUNCTION append_recovery_witness_lifecycle_event(
  uuid, varchar, bigint, varchar, varchar, varchar, varchar, jsonb, timestamptz, bigint, varchar
) FROM PUBLIC;

COMMIT;