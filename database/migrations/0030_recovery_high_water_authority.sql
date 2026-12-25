BEGIN;

-- Durable, authority-scoped high-water history. The event ledger is immutable;
-- only the reviewed append function may advance the mutable head projection.
CREATE TABLE recovery_high_water_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  authority_id varchar(128) NOT NULL CHECK (char_length(btrim(authority_id)) BETWEEN 1 AND 128),
  generation bigint NOT NULL CHECK (generation > 0),
  checkpoint_id uuid NOT NULL,
  parent_hash varchar(64) NOT NULL CHECK (parent_hash ~ '^[0-9a-f]{64}$'),
  checkpoint_hash varchar(64) NOT NULL CHECK (checkpoint_hash ~ '^[0-9a-f]{64}$'),
  ledger_hash varchar(64) NOT NULL CHECK (ledger_hash ~ '^[0-9a-f]{64}$'),
  signer_key_id varchar(128) NOT NULL CHECK (char_length(btrim(signer_key_id)) BETWEEN 1 AND 128),
  checkpoint_created_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT recovery_high_water_events_authority_generation_uq UNIQUE (authority_id, generation),
  CONSTRAINT recovery_high_water_events_authority_checkpoint_uq UNIQUE (authority_id, checkpoint_id),
  CONSTRAINT recovery_high_water_events_authority_hash_uq UNIQUE (authority_id, checkpoint_hash)
);

CREATE INDEX recovery_high_water_events_authority_time_idx
  ON recovery_high_water_events (authority_id, recorded_at DESC, generation DESC);

CREATE TABLE recovery_high_water_heads (
  authority_id varchar(128) PRIMARY KEY,
  generation bigint NOT NULL CHECK (generation > 0),
  checkpoint_id uuid NOT NULL,
  checkpoint_hash varchar(64) NOT NULL CHECK (checkpoint_hash ~ '^[0-9a-f]{64}$'),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT recovery_high_water_heads_event_fk
    FOREIGN KEY (authority_id, generation)
    REFERENCES recovery_high_water_events (authority_id, generation)
    ON UPDATE RESTRICT ON DELETE RESTRICT
);

CREATE OR REPLACE FUNCTION reject_recovery_high_water_event_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'Recovery high-water events are permanent and append-only.'
    USING ERRCODE = '55000';
END
$$;

CREATE TRIGGER recovery_high_water_events_append_only
  BEFORE UPDATE OR DELETE ON recovery_high_water_events
  FOR EACH ROW EXECUTE FUNCTION reject_recovery_high_water_event_mutation();

-- Call inside a transaction. The per-authority advisory lock serializes writers;
-- the expected generation/hash enforce compare-and-swap. Exact retries are
-- idempotent only while the same event remains the current head.
CREATE OR REPLACE FUNCTION append_recovery_high_water_event(
  p_authority_id varchar(128),
  p_expected_generation bigint,
  p_expected_hash varchar(64),
  p_generation bigint,
  p_checkpoint_id uuid,
  p_parent_hash varchar(64),
  p_checkpoint_hash varchar(64),
  p_ledger_hash varchar(64),
  p_signer_key_id varchar(128),
  p_checkpoint_created_at timestamptz
)
RETURNS varchar(24)
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_head recovery_high_water_heads%ROWTYPE;
  v_existing recovery_high_water_events%ROWTYPE;
  v_genesis constant varchar(64) := repeat('0', 64);
BEGIN
  IF p_authority_id IS NULL OR char_length(btrim(p_authority_id)) NOT BETWEEN 1 AND 128
    OR p_expected_generation IS NULL OR p_expected_generation < 0
    OR p_expected_hash IS NULL OR p_expected_hash !~ '^[0-9a-f]{64}$'
    OR p_generation IS NULL OR p_generation < 1
    OR p_checkpoint_id IS NULL
    OR p_parent_hash IS NULL OR p_parent_hash !~ '^[0-9a-f]{64}$'
    OR p_checkpoint_hash IS NULL OR p_checkpoint_hash !~ '^[0-9a-f]{64}$'
    OR p_ledger_hash IS NULL OR p_ledger_hash !~ '^[0-9a-f]{64}$'
    OR p_signer_key_id IS NULL OR char_length(btrim(p_signer_key_id)) NOT BETWEEN 1 AND 128
    OR p_checkpoint_created_at IS NULL THEN
    RAISE EXCEPTION 'Invalid recovery high-water event input.' USING ERRCODE = '22023';
  END IF;

  IF (p_expected_generation = 0 AND p_expected_hash <> v_genesis)
    OR (p_expected_generation > 0 AND p_expected_hash = v_genesis) THEN
    RAISE EXCEPTION 'Invalid expected recovery high-water anchor.' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('recovery-high-water:' || p_authority_id, 0));

  SELECT * INTO v_head FROM recovery_high_water_heads
    WHERE authority_id = p_authority_id FOR UPDATE;

  SELECT * INTO v_existing FROM recovery_high_water_events
    WHERE authority_id = p_authority_id AND checkpoint_id = p_checkpoint_id;
  IF FOUND THEN
    IF v_existing.generation = p_generation
      AND v_existing.parent_hash = p_parent_hash
      AND v_existing.checkpoint_hash = p_checkpoint_hash
      AND v_existing.ledger_hash = p_ledger_hash
      AND v_existing.signer_key_id = p_signer_key_id
      AND v_existing.checkpoint_created_at = p_checkpoint_created_at
      AND v_head.authority_id = p_authority_id
      AND v_head.generation = v_existing.generation
      AND v_head.checkpoint_id = v_existing.checkpoint_id
      AND v_head.checkpoint_hash = v_existing.checkpoint_hash THEN
      RETURN 'IDEMPOTENT_REPLAY';
    END IF;
    RAISE EXCEPTION 'Recovery checkpoint ID was reused or is no longer the head.' USING ERRCODE = '23505';
  END IF;

  IF NOT FOUND AND p_expected_generation <> 0 THEN
    RAISE EXCEPTION 'Recovery high-water head is missing.' USING ERRCODE = '40001';
  END IF;

  IF v_head.authority_id IS NULL THEN
    IF p_expected_generation <> 0 OR p_expected_hash <> v_genesis THEN
      RAISE EXCEPTION 'Recovery high-water genesis compare-and-swap failed.' USING ERRCODE = '40001';
    END IF;
  ELSE
    IF v_head.generation <> p_expected_generation OR v_head.checkpoint_hash <> p_expected_hash THEN
      RAISE EXCEPTION 'Recovery high-water compare-and-swap conflict.' USING ERRCODE = '40001';
    END IF;
  END IF;

  IF p_generation <> p_expected_generation + 1 OR p_parent_hash <> p_expected_hash THEN
    RAISE EXCEPTION 'Recovery high-water generation or parent hash is not contiguous.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO recovery_high_water_events (
    authority_id, generation, checkpoint_id, parent_hash, checkpoint_hash,
    ledger_hash, signer_key_id, checkpoint_created_at
  ) VALUES (
    p_authority_id, p_generation, p_checkpoint_id, p_parent_hash, p_checkpoint_hash,
    p_ledger_hash, p_signer_key_id, p_checkpoint_created_at
  );

  INSERT INTO recovery_high_water_heads (
    authority_id, generation, checkpoint_id, checkpoint_hash
  ) VALUES (
    p_authority_id, p_generation, p_checkpoint_id, p_checkpoint_hash
  )
  ON CONFLICT (authority_id) DO UPDATE SET
    generation = EXCLUDED.generation,
    checkpoint_id = EXCLUDED.checkpoint_id,
    checkpoint_hash = EXCLUDED.checkpoint_hash,
    updated_at = now();

  RETURN 'ADVANCED';
END
$$;

-- No application role receives access in this migration. Runtime integration
-- must be separately reviewed and granted EXECUTE explicitly.
REVOKE ALL ON recovery_high_water_events, recovery_high_water_heads FROM PUBLIC;
REVOKE ALL ON FUNCTION append_recovery_high_water_event(
  varchar, bigint, varchar, bigint, uuid, varchar, varchar, varchar, varchar, timestamptz
) FROM PUBLIC;

COMMIT;