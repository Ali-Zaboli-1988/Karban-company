-- Stage 229: persist the exact signed governance roster reference on every v2 trust event.
-- Existing v1 rows remain readable but cannot be used by the roster-history verifier.
ALTER TABLE recovery_anchor_trust_events
  ADD COLUMN governance_bundle_epoch bigint,
  ADD COLUMN governance_bundle_hash varchar(64);

ALTER TABLE recovery_anchor_trust_events
  ADD CONSTRAINT recovery_anchor_trust_governance_roster_binding CHECK (
    (event_payload->>'version' = '1' AND governance_bundle_epoch IS NULL AND governance_bundle_hash IS NULL)
    OR
    (event_payload->>'version' = '2'
      AND governance_bundle_epoch IS NOT NULL AND governance_bundle_epoch > 0
      AND governance_bundle_hash ~ '^[a-f0-9]{64}$'
      AND (event_payload->>'governanceBundleEpoch')::bigint = governance_bundle_epoch
      AND event_payload->>'governanceBundleHash' = governance_bundle_hash)
  );

CREATE FUNCTION populate_recovery_anchor_trust_roster_binding()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_version text;
BEGIN
  v_version := NEW.event_payload->>'version';
  IF v_version = '1' THEN
    NEW.governance_bundle_epoch := NULL;
    NEW.governance_bundle_hash := NULL;
  ELSIF v_version = '2' THEN
    IF NEW.event_payload->>'governanceBundleEpoch' IS NULL
      OR NEW.event_payload->>'governanceBundleHash' !~ '^[a-f0-9]{64}$' THEN
      RAISE EXCEPTION 'event_bound_governance_roster_invalid';
    END IF;
    NEW.governance_bundle_epoch := (NEW.event_payload->>'governanceBundleEpoch')::bigint;
    NEW.governance_bundle_hash := NEW.event_payload->>'governanceBundleHash';
    IF NEW.governance_bundle_epoch < 1 THEN RAISE EXCEPTION 'event_bound_governance_epoch_invalid'; END IF;
  ELSE
    RAISE EXCEPTION 'unsupported_anchor_trust_event_version';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION populate_recovery_anchor_trust_roster_binding() FROM PUBLIC;

CREATE TRIGGER recovery_anchor_trust_roster_binding_before_insert
  BEFORE INSERT ON recovery_anchor_trust_events
  FOR EACH ROW EXECUTE FUNCTION populate_recovery_anchor_trust_roster_binding();
