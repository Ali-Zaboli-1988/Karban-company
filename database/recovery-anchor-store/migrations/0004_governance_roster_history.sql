BEGIN;

-- Install on the dedicated governance-roster history endpoint and the separately administered
-- terminal-anchor endpoint. The two pools MUST resolve to distinct PostgreSQL endpoints.
CREATE TABLE recovery_governance_roster_bundles (
  authority_id varchar(128) NOT NULL CHECK (char_length(btrim(authority_id)) BETWEEN 1 AND 128),
  epoch bigint NOT NULL CHECK (epoch > 0),
  bundle_hash varchar(64) NOT NULL CHECK (bundle_hash ~ '^[a-f0-9]{64}$'),
  previous_bundle_hash varchar(64) NOT NULL CHECK (previous_bundle_hash ~ '^[a-f0-9]{64}$'),
  bundle_payload jsonb NOT NULL CHECK (jsonb_typeof(bundle_payload) = 'object'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (authority_id, epoch),
  UNIQUE (authority_id, bundle_hash),
  CHECK ((epoch = 1 AND previous_bundle_hash = repeat('0', 64)) OR epoch > 1)
);
CREATE TABLE recovery_governance_roster_heads (
  authority_id varchar(128) PRIMARY KEY,
  epoch bigint NOT NULL CHECK (epoch > 0),
  bundle_hash varchar(64) NOT NULL CHECK (bundle_hash ~ '^[a-f0-9]{64}$'),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (authority_id, epoch) REFERENCES recovery_governance_roster_bundles(authority_id, epoch)
    ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE OR REPLACE FUNCTION reject_governance_roster_bundle_mutation()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN RAISE EXCEPTION 'Governance roster bundles are append-only.' USING ERRCODE = '55000'; END
$$;
CREATE TRIGGER recovery_governance_roster_bundles_no_update_delete
  BEFORE UPDATE OR DELETE ON recovery_governance_roster_bundles
  FOR EACH ROW EXECUTE FUNCTION reject_governance_roster_bundle_mutation();
CREATE TRIGGER recovery_governance_roster_bundles_no_truncate
  BEFORE TRUNCATE ON recovery_governance_roster_bundles
  FOR EACH STATEMENT EXECUTE FUNCTION reject_governance_roster_bundle_mutation();

CREATE FUNCTION append_recovery_governance_roster_bundle(
  p_authority_id varchar(128), p_epoch bigint, p_bundle_hash varchar(64), p_previous_bundle_hash varchar(64),
  p_bundle_payload jsonb, p_expected_epoch bigint, p_expected_bundle_hash varchar(64)
) RETURNS varchar(24) LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_head recovery_governance_roster_heads%ROWTYPE; v_existing recovery_governance_roster_bundles%ROWTYPE;
        v_zero constant varchar(64) := repeat('0', 64);
BEGIN
  IF p_authority_id IS NULL OR char_length(btrim(p_authority_id)) NOT BETWEEN 1 AND 128
    OR p_epoch IS NULL OR p_epoch < 1 OR p_bundle_hash !~ '^[a-f0-9]{64}$'
    OR p_previous_bundle_hash !~ '^[a-f0-9]{64}$' OR jsonb_typeof(p_bundle_payload) <> 'object'
    OR p_expected_epoch IS NULL OR p_expected_epoch < 0 OR p_expected_bundle_hash !~ '^[a-f0-9]{64}$'
    OR p_bundle_payload->>'authorityId' IS DISTINCT FROM p_authority_id
    OR (p_bundle_payload->>'epoch')::bigint IS DISTINCT FROM p_epoch
    OR p_bundle_payload->>'previousBundleHash' IS DISTINCT FROM p_previous_bundle_hash THEN
    RAISE EXCEPTION 'Invalid governance roster bundle.' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('governance-roster:' || p_authority_id, 0));
  SELECT * INTO v_head FROM recovery_governance_roster_heads WHERE authority_id = p_authority_id FOR UPDATE;
  SELECT * INTO v_existing FROM recovery_governance_roster_bundles WHERE authority_id = p_authority_id AND epoch = p_epoch;
  IF FOUND THEN
    IF v_existing.bundle_hash = p_bundle_hash AND v_head.epoch = p_epoch AND v_head.bundle_hash = p_bundle_hash
      AND v_existing.bundle_payload = p_bundle_payload THEN RETURN 'IDEMPOTENT_REPLAY'; END IF;
    RAISE EXCEPTION 'Governance roster epoch already exists with different content.' USING ERRCODE = '23505';
  END IF;
  IF v_head.authority_id IS NULL THEN
    IF p_expected_epoch <> 0 OR p_expected_bundle_hash <> v_zero OR p_epoch <> 1 OR p_previous_bundle_hash <> v_zero THEN
      RAISE EXCEPTION 'Governance roster genesis CAS failed.' USING ERRCODE = '40001';
    END IF;
  ELSE
    IF v_head.epoch <> p_expected_epoch OR v_head.bundle_hash <> p_expected_bundle_hash
      OR p_epoch <> v_head.epoch + 1 OR p_previous_bundle_hash <> v_head.bundle_hash THEN
      RAISE EXCEPTION 'Governance roster CAS or chain continuity failed.' USING ERRCODE = '40001';
    END IF;
  END IF;
  INSERT INTO recovery_governance_roster_bundles(authority_id, epoch, bundle_hash, previous_bundle_hash, bundle_payload)
    VALUES (p_authority_id, p_epoch, p_bundle_hash, p_previous_bundle_hash, p_bundle_payload);
  INSERT INTO recovery_governance_roster_heads(authority_id, epoch, bundle_hash)
    VALUES (p_authority_id, p_epoch, p_bundle_hash)
    ON CONFLICT (authority_id) DO UPDATE SET epoch = EXCLUDED.epoch, bundle_hash = EXCLUDED.bundle_hash, updated_at = clock_timestamp();
  RETURN 'ADVANCED';
END
$$;

CREATE TABLE recovery_governance_roster_terminal_anchors (
  authority_id varchar(128) NOT NULL CHECK (char_length(btrim(authority_id)) BETWEEN 1 AND 128),
  epoch bigint NOT NULL CHECK (epoch > 0),
  bundle_hash varchar(64) NOT NULL CHECK (bundle_hash ~ '^[a-f0-9]{64}$'),
  previous_anchor_hash varchar(64) NOT NULL CHECK (previous_anchor_hash ~ '^[a-f0-9]{64}$'),
  anchor_hash varchar(64) NOT NULL CHECK (anchor_hash ~ '^[a-f0-9]{64}$'),
  anchor_payload jsonb NOT NULL CHECK (jsonb_typeof(anchor_payload) = 'object'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (authority_id, epoch), UNIQUE (authority_id, anchor_hash)
);
CREATE TABLE recovery_governance_roster_terminal_anchor_heads (
  authority_id varchar(128) PRIMARY KEY,
  epoch bigint NOT NULL CHECK (epoch > 0),
  anchor_hash varchar(64) NOT NULL CHECK (anchor_hash ~ '^[a-f0-9]{64}$'),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (authority_id, epoch) REFERENCES recovery_governance_roster_terminal_anchors(authority_id, epoch)
    ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE OR REPLACE FUNCTION reject_governance_roster_anchor_mutation()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN RAISE EXCEPTION 'Governance roster terminal anchors are append-only.' USING ERRCODE = '55000'; END
$$;
CREATE TRIGGER recovery_governance_roster_anchors_no_update_delete
  BEFORE UPDATE OR DELETE ON recovery_governance_roster_terminal_anchors
  FOR EACH ROW EXECUTE FUNCTION reject_governance_roster_anchor_mutation();
CREATE TRIGGER recovery_governance_roster_anchors_no_truncate
  BEFORE TRUNCATE ON recovery_governance_roster_terminal_anchors
  FOR EACH STATEMENT EXECUTE FUNCTION reject_governance_roster_anchor_mutation();

CREATE FUNCTION append_recovery_governance_roster_terminal_anchor(
  p_authority_id varchar(128), p_epoch bigint, p_bundle_hash varchar(64), p_previous_anchor_hash varchar(64),
  p_anchor_hash varchar(64), p_anchor_payload jsonb, p_expected_epoch bigint, p_expected_anchor_hash varchar(64)
) RETURNS varchar(24) LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_head recovery_governance_roster_terminal_anchor_heads%ROWTYPE;
        v_existing recovery_governance_roster_terminal_anchors%ROWTYPE;
        v_zero constant varchar(64) := repeat('0', 64);
BEGIN
  IF p_authority_id IS NULL OR char_length(btrim(p_authority_id)) NOT BETWEEN 1 AND 128
    OR p_epoch IS NULL OR p_epoch < 1 OR p_bundle_hash !~ '^[a-f0-9]{64}$'
    OR p_previous_anchor_hash !~ '^[a-f0-9]{64}$' OR p_anchor_hash !~ '^[a-f0-9]{64}$'
    OR jsonb_typeof(p_anchor_payload) <> 'object'
    OR p_anchor_payload->>'authorityId' IS DISTINCT FROM p_authority_id
    OR (p_anchor_payload->>'epoch')::bigint IS DISTINCT FROM p_epoch
    OR p_anchor_payload->>'bundleHash' IS DISTINCT FROM p_bundle_hash
    OR p_anchor_payload->>'previousAnchorHash' IS DISTINCT FROM p_previous_anchor_hash THEN
    RAISE EXCEPTION 'Invalid governance roster terminal anchor.' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('governance-roster-anchor:' || p_authority_id, 0));
  SELECT * INTO v_head FROM recovery_governance_roster_terminal_anchor_heads WHERE authority_id = p_authority_id FOR UPDATE;
  SELECT * INTO v_existing FROM recovery_governance_roster_terminal_anchors WHERE authority_id = p_authority_id AND epoch = p_epoch;
  IF FOUND THEN
    IF v_existing.anchor_hash = p_anchor_hash AND v_head.epoch = p_epoch AND v_head.anchor_hash = p_anchor_hash
      AND v_existing.anchor_payload = p_anchor_payload THEN RETURN 'IDEMPOTENT_REPLAY'; END IF;
    RAISE EXCEPTION 'Governance roster terminal anchor epoch conflict.' USING ERRCODE = '23505';
  END IF;
  IF v_head.authority_id IS NULL THEN
    IF p_expected_epoch <> 0 OR p_expected_anchor_hash <> v_zero OR p_epoch <> 1 OR p_previous_anchor_hash <> v_zero THEN
      RAISE EXCEPTION 'Governance roster terminal anchor genesis CAS failed.' USING ERRCODE = '40001';
    END IF;
  ELSE
    IF p_expected_epoch <> v_head.epoch OR p_expected_anchor_hash <> v_head.anchor_hash
      OR p_epoch <> v_head.epoch + 1 OR p_previous_anchor_hash <> v_head.anchor_hash THEN
      RAISE EXCEPTION 'Governance roster terminal anchor CAS failed.' USING ERRCODE = '40001';
    END IF;
  END IF;
  INSERT INTO recovery_governance_roster_terminal_anchors(authority_id, epoch, bundle_hash,
    previous_anchor_hash, anchor_hash, anchor_payload)
    VALUES (p_authority_id, p_epoch, p_bundle_hash, p_previous_anchor_hash, p_anchor_hash, p_anchor_payload);
  INSERT INTO recovery_governance_roster_terminal_anchor_heads(authority_id, epoch, anchor_hash)
    VALUES (p_authority_id, p_epoch, p_anchor_hash)
    ON CONFLICT (authority_id) DO UPDATE SET epoch = EXCLUDED.epoch, anchor_hash = EXCLUDED.anchor_hash, updated_at = clock_timestamp();
  RETURN 'ADVANCED';
END
$$;

REVOKE ALL ON recovery_governance_roster_bundles, recovery_governance_roster_heads,
  recovery_governance_roster_terminal_anchors, recovery_governance_roster_terminal_anchor_heads FROM PUBLIC;
REVOKE ALL ON FUNCTION append_recovery_governance_roster_bundle(varchar, bigint, varchar, varchar, jsonb, bigint, varchar) FROM PUBLIC;
REVOKE ALL ON FUNCTION append_recovery_governance_roster_terminal_anchor(varchar, bigint, varchar, varchar, varchar, jsonb, bigint, varchar) FROM PUBLIC;
COMMIT;
