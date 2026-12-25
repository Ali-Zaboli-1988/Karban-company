BEGIN;

-- Durable authority-scoped append-only archive witness receipt ledger.
CREATE TABLE recovery_archive_witness_receipts (
  receipt_id uuid PRIMARY KEY,
  authority_id varchar(128) NOT NULL CHECK (char_length(btrim(authority_id)) BETWEEN 1 AND 128),
  witness_id varchar(128) NOT NULL CHECK (char_length(btrim(witness_id)) BETWEEN 1 AND 128),
  key_id varchar(128) NOT NULL CHECK (char_length(btrim(key_id)) BETWEEN 1 AND 128),
  archive_id uuid NOT NULL,
  archive_generation bigint NOT NULL CHECK (archive_generation > 0),
  manifest_hash varchar(64) NOT NULL CHECK (manifest_hash ~ '^[0-9a-f]{64}$'),
  payload_hash varchar(64) NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
  witness_generation bigint NOT NULL CHECK (witness_generation > 0),
  previous_receipt_hash varchar(64) NOT NULL CHECK (previous_receipt_hash ~ '^[0-9a-f]{64}$'),
  receipt_hash varchar(64) NOT NULL CHECK (receipt_hash ~ '^[0-9a-f]{64}$'),
  observed_at timestamptz NOT NULL,
  retain_until timestamptz NOT NULL,
  signature_base64 text NOT NULL CHECK (length(signature_base64) BETWEEN 80 AND 128),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT recovery_archive_witness_receipts_authority_generation_uq UNIQUE (authority_id, witness_generation),
  CONSTRAINT recovery_archive_witness_receipts_authority_receipt_uq UNIQUE (authority_id, receipt_id),
  CONSTRAINT recovery_archive_witness_receipts_authority_witness_archive_uq UNIQUE (authority_id, witness_id, archive_id),
  CONSTRAINT recovery_archive_witness_receipts_authority_hash_uq UNIQUE (authority_id, receipt_hash),
  CONSTRAINT recovery_archive_witness_receipts_retention_ck CHECK (retain_until > observed_at)
);

CREATE INDEX recovery_archive_witness_receipts_archive_idx
  ON recovery_archive_witness_receipts (authority_id, archive_id, witness_generation);
CREATE INDEX recovery_archive_witness_receipts_retention_idx
  ON recovery_archive_witness_receipts (retain_until, authority_id);

CREATE TABLE recovery_archive_witness_receipt_heads (
  authority_id varchar(128) PRIMARY KEY CHECK (char_length(btrim(authority_id)) BETWEEN 1 AND 128),
  witness_generation bigint NOT NULL CHECK (witness_generation > 0),
  receipt_hash varchar(64) NOT NULL CHECK (receipt_hash ~ '^[0-9a-f]{64}$'),
  receipt_id uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT recovery_archive_witness_receipt_heads_event_fk
    FOREIGN KEY (authority_id, witness_generation)
    REFERENCES recovery_archive_witness_receipts (authority_id, witness_generation)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT recovery_archive_witness_receipt_heads_receipt_fk
    FOREIGN KEY (authority_id, receipt_id)
    REFERENCES recovery_archive_witness_receipts (authority_id, receipt_id)
    ON UPDATE RESTRICT ON DELETE RESTRICT
);

CREATE OR REPLACE FUNCTION reject_recovery_archive_witness_receipt_mutation()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'Recovery archive witness receipts are permanent and append-only.' USING ERRCODE = '55000';
END
$$;

CREATE TRIGGER recovery_archive_witness_receipts_append_only
  BEFORE UPDATE OR DELETE ON recovery_archive_witness_receipts
  FOR EACH ROW EXECUTE FUNCTION reject_recovery_archive_witness_receipt_mutation();
CREATE TRIGGER recovery_archive_witness_receipts_no_truncate
  BEFORE TRUNCATE ON recovery_archive_witness_receipts
  FOR EACH STATEMENT EXECUTE FUNCTION reject_recovery_archive_witness_receipt_mutation();

CREATE OR REPLACE FUNCTION append_recovery_archive_witness_receipt(
  p_receipt_id uuid, p_authority_id varchar(128), p_witness_id varchar(128), p_key_id varchar(128),
  p_archive_id uuid, p_archive_generation bigint, p_manifest_hash varchar(64), p_payload_hash varchar(64),
  p_expected_generation bigint, p_expected_head_hash varchar(64), p_witness_generation bigint,
  p_previous_receipt_hash varchar(64), p_receipt_hash varchar(64), p_observed_at timestamptz,
  p_retain_until timestamptz, p_signature_base64 text
) RETURNS varchar(24)
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_head recovery_archive_witness_receipt_heads%ROWTYPE;
        v_existing recovery_archive_witness_receipts%ROWTYPE;
        v_genesis constant varchar(64) := repeat('0', 64);
BEGIN
  IF p_receipt_id IS NULL OR p_authority_id IS NULL OR char_length(btrim(p_authority_id)) NOT BETWEEN 1 AND 128
    OR p_witness_id IS NULL OR char_length(btrim(p_witness_id)) NOT BETWEEN 1 AND 128
    OR p_key_id IS NULL OR char_length(btrim(p_key_id)) NOT BETWEEN 1 AND 128
    OR p_archive_id IS NULL OR p_archive_generation IS NULL OR p_archive_generation < 1
    OR p_manifest_hash IS NULL OR p_manifest_hash !~ '^[0-9a-f]{64}$'
    OR p_payload_hash IS NULL OR p_payload_hash !~ '^[0-9a-f]{64}$'
    OR p_expected_generation IS NULL OR p_expected_generation < 0
    OR p_expected_head_hash IS NULL OR p_expected_head_hash !~ '^[0-9a-f]{64}$'
    OR p_witness_generation IS NULL OR p_witness_generation < 1
    OR p_previous_receipt_hash IS NULL OR p_previous_receipt_hash !~ '^[0-9a-f]{64}$'
    OR p_receipt_hash IS NULL OR p_receipt_hash !~ '^[0-9a-f]{64}$'
    OR p_observed_at IS NULL OR p_retain_until IS NULL OR p_retain_until <= p_observed_at
    OR p_signature_base64 IS NULL OR length(p_signature_base64) NOT BETWEEN 80 AND 128 THEN
    RAISE EXCEPTION 'Invalid recovery archive witness receipt.' USING ERRCODE = '22023';
  END IF;
  IF (p_expected_generation = 0 AND p_expected_head_hash <> v_genesis)
    OR (p_expected_generation > 0 AND p_expected_head_hash = v_genesis) THEN
    RAISE EXCEPTION 'Invalid expected archive witness receipt head.' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('recovery-archive-witness:' || p_authority_id, 0));
  SELECT * INTO v_head FROM recovery_archive_witness_receipt_heads WHERE authority_id = p_authority_id FOR UPDATE;
  SELECT * INTO v_existing FROM recovery_archive_witness_receipts
    WHERE authority_id = p_authority_id AND receipt_id = p_receipt_id;
  IF FOUND THEN
    IF v_existing.witness_generation = p_witness_generation AND v_existing.receipt_hash = p_receipt_hash
      AND v_existing.previous_receipt_hash = p_previous_receipt_hash
      AND v_head.authority_id = p_authority_id AND v_head.witness_generation = v_existing.witness_generation
      AND v_head.receipt_hash = v_existing.receipt_hash THEN
      RETURN 'IDEMPOTENT_REPLAY';
    END IF;
    RAISE EXCEPTION 'Archive witness receipt ID reused or no longer current head.' USING ERRCODE = '23505';
  END IF;

  IF v_head.authority_id IS NULL THEN
    IF p_expected_generation <> 0 OR p_expected_head_hash <> v_genesis THEN
      RAISE EXCEPTION 'Archive witness receipt genesis CAS failed.' USING ERRCODE = '40001';
    END IF;
  ELSIF v_head.witness_generation <> p_expected_generation OR v_head.receipt_hash <> p_expected_head_hash THEN
    RAISE EXCEPTION 'Archive witness receipt compare-and-swap conflict.' USING ERRCODE = '40001';
  END IF;
  IF p_witness_generation <> p_expected_generation + 1 OR p_previous_receipt_hash <> p_expected_head_hash THEN
    RAISE EXCEPTION 'Archive witness receipt generation or parent hash is not contiguous.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO recovery_archive_witness_receipts (
    receipt_id, authority_id, witness_id, key_id, archive_id, archive_generation, manifest_hash, payload_hash,
    witness_generation, previous_receipt_hash, receipt_hash, observed_at, retain_until, signature_base64
  ) VALUES (
    p_receipt_id, p_authority_id, p_witness_id, p_key_id, p_archive_id, p_archive_generation, p_manifest_hash, p_payload_hash,
    p_witness_generation, p_previous_receipt_hash, p_receipt_hash, p_observed_at, p_retain_until, p_signature_base64
  );
  INSERT INTO recovery_archive_witness_receipt_heads (authority_id, witness_generation, receipt_hash, receipt_id)
  VALUES (p_authority_id, p_witness_generation, p_receipt_hash, p_receipt_id)
  ON CONFLICT (authority_id) DO UPDATE SET witness_generation = EXCLUDED.witness_generation,
    receipt_hash = EXCLUDED.receipt_hash, receipt_id = EXCLUDED.receipt_id, updated_at = clock_timestamp();
  RETURN 'ADVANCED';
END
$$;

-- Runtime role grants require a separate security review and migration.
REVOKE ALL ON recovery_archive_witness_receipts, recovery_archive_witness_receipt_heads FROM PUBLIC;
REVOKE ALL ON FUNCTION append_recovery_archive_witness_receipt(
  uuid, varchar, varchar, varchar, uuid, bigint, varchar, varchar, bigint, varchar, bigint, varchar, varchar,
  timestamptz, timestamptz, text
) FROM PUBLIC;

COMMIT;