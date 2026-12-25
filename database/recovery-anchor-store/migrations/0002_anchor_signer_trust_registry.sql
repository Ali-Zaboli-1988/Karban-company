BEGIN;

-- Install only on the separately administered independent anchor PostgreSQL service.
CREATE TABLE recovery_anchor_trust_events (
  event_id uuid PRIMARY KEY,
  authority_id varchar(128) NOT NULL CHECK (char_length(btrim(authority_id)) BETWEEN 1 AND 128),
  generation bigint NOT NULL CHECK (generation > 0),
  previous_event_hash varchar(64) NOT NULL CHECK (previous_event_hash ~ '^[0-9a-f]{64}$'),
  event_hash varchar(64) NOT NULL CHECK (event_hash ~ '^[0-9a-f]{64}$'),
  action varchar(16) NOT NULL CHECK (action IN ('REGISTER','SUSPEND','REINSTATE','ROTATE','REVOKE')),
  key_id varchar(128) NOT NULL CHECK (char_length(btrim(key_id)) BETWEEN 1 AND 128),
  occurred_at timestamptz NOT NULL,
  event_payload jsonb NOT NULL CHECK (jsonb_typeof(event_payload) = 'object'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT recovery_anchor_trust_authority_generation_uq UNIQUE (authority_id, generation),
  CONSTRAINT recovery_anchor_trust_authority_hash_uq UNIQUE (authority_id, event_hash)
);
CREATE TABLE recovery_anchor_trust_heads (
  authority_id varchar(128) PRIMARY KEY,
  generation bigint NOT NULL CHECK (generation > 0),
  event_id uuid NOT NULL REFERENCES recovery_anchor_trust_events(event_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  event_hash varchar(64) NOT NULL CHECK (event_hash ~ '^[0-9a-f]{64}$'),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE OR REPLACE FUNCTION reject_recovery_anchor_trust_event_mutation()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN RAISE EXCEPTION 'Recovery anchor trust events are permanent and append-only.' USING ERRCODE = '55000'; END
$$;
CREATE TRIGGER recovery_anchor_trust_events_no_update_delete
  BEFORE UPDATE OR DELETE ON recovery_anchor_trust_events
  FOR EACH ROW EXECUTE FUNCTION reject_recovery_anchor_trust_event_mutation();
CREATE TRIGGER recovery_anchor_trust_events_no_truncate
  BEFORE TRUNCATE ON recovery_anchor_trust_events
  FOR EACH STATEMENT EXECUTE FUNCTION reject_recovery_anchor_trust_event_mutation();

-- Cryptographic quorum, transition and key-fingerprint validation must be performed by the API
-- before this CAS append. The database independently enforces row/payload binding and chain order.
CREATE OR REPLACE FUNCTION append_recovery_anchor_trust_event(
  p_event_id uuid, p_authority_id varchar(128), p_generation bigint, p_previous_event_hash varchar(64),
  p_event_hash varchar(64), p_action varchar(16), p_key_id varchar(128), p_occurred_at timestamptz,
  p_event_payload jsonb, p_expected_generation bigint, p_expected_event_hash varchar(64)
) RETURNS varchar(24)
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_head recovery_anchor_trust_heads%ROWTYPE;
        v_existing recovery_anchor_trust_events%ROWTYPE;
        v_zero constant varchar(64) := repeat('0', 64);
BEGIN
  IF p_event_id IS NULL OR p_authority_id IS NULL OR char_length(btrim(p_authority_id)) NOT BETWEEN 1 AND 128
    OR p_generation IS NULL OR p_generation < 1 OR p_previous_event_hash IS NULL OR p_previous_event_hash !~ '^[0-9a-f]{64}$'
    OR p_event_hash IS NULL OR p_event_hash !~ '^[0-9a-f]{64}$'
    OR p_action NOT IN ('REGISTER','SUSPEND','REINSTATE','ROTATE','REVOKE')
    OR p_key_id IS NULL OR char_length(btrim(p_key_id)) NOT BETWEEN 1 AND 128
    OR p_occurred_at IS NULL OR p_event_payload IS NULL OR jsonb_typeof(p_event_payload) <> 'object'
    OR p_expected_generation IS NULL OR p_expected_generation < 0
    OR p_expected_event_hash IS NULL OR p_expected_event_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Invalid recovery anchor trust event.' USING ERRCODE = '22023';
  END IF;
  IF p_event_payload->>'eventId' IS DISTINCT FROM p_event_id::text
    OR p_event_payload->>'authorityId' IS DISTINCT FROM p_authority_id
    OR p_event_payload->>'generation' IS DISTINCT FROM p_generation::text
    OR p_event_payload->>'previousEventHash' IS DISTINCT FROM p_previous_event_hash
    OR p_event_payload->>'action' IS DISTINCT FROM p_action
    OR p_event_payload->>'keyId' IS DISTINCT FROM p_key_id
    OR (p_event_payload->>'occurredAt')::timestamptz IS DISTINCT FROM p_occurred_at THEN
    RAISE EXCEPTION 'Recovery anchor trust payload/column mismatch.' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('recovery-anchor-trust:' || p_authority_id, 0));
  SELECT * INTO v_head FROM recovery_anchor_trust_heads WHERE authority_id = p_authority_id FOR UPDATE;
  SELECT * INTO v_existing FROM recovery_anchor_trust_events WHERE authority_id = p_authority_id AND event_id = p_event_id;
  IF FOUND THEN
    IF v_existing.generation = p_generation AND v_existing.event_hash = p_event_hash
      AND v_head.event_id = p_event_id AND v_head.event_hash = p_event_hash THEN RETURN 'IDEMPOTENT_REPLAY'; END IF;
    RAISE EXCEPTION 'Recovery anchor trust event ID reused or no longer current head.' USING ERRCODE = '23505';
  END IF;
  IF v_head.authority_id IS NULL THEN
    IF p_expected_generation <> 0 OR p_expected_event_hash <> v_zero OR p_generation <> 1 OR p_previous_event_hash <> v_zero THEN
      RAISE EXCEPTION 'Recovery anchor trust genesis CAS failed.' USING ERRCODE = '40001';
    END IF;
  ELSE
    IF v_head.generation <> p_expected_generation OR v_head.event_hash <> p_expected_event_hash
      OR p_generation <> v_head.generation + 1 OR p_previous_event_hash <> v_head.event_hash THEN
      RAISE EXCEPTION 'Recovery anchor trust CAS or chain continuity failed.' USING ERRCODE = '40001';
    END IF;
  END IF;
  INSERT INTO recovery_anchor_trust_events(event_id, authority_id, generation, previous_event_hash, event_hash,
    action, key_id, occurred_at, event_payload)
  VALUES (p_event_id, p_authority_id, p_generation, p_previous_event_hash, p_event_hash,
    p_action, p_key_id, p_occurred_at, p_event_payload);
  INSERT INTO recovery_anchor_trust_heads(authority_id, generation, event_id, event_hash)
  VALUES (p_authority_id, p_generation, p_event_id, p_event_hash)
  ON CONFLICT (authority_id) DO UPDATE SET generation = EXCLUDED.generation, event_id = EXCLUDED.event_id,
    event_hash = EXCLUDED.event_hash, updated_at = clock_timestamp();
  RETURN 'ADVANCED';
END
$$;
REVOKE ALL ON recovery_anchor_trust_events, recovery_anchor_trust_heads FROM PUBLIC;
REVOKE ALL ON FUNCTION append_recovery_anchor_trust_event(
  uuid, varchar, bigint, varchar, varchar, varchar, varchar, timestamptz, jsonb, bigint, varchar
) FROM PUBLIC;
COMMIT;