BEGIN;

-- Permanent replay evidence. The raw nonce is never stored; callers persist
-- only the domain-separated SHA-256 digest produced by Stage 202.
CREATE TABLE deletion_approval_replay_tombstones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reservation_id uuid NOT NULL,
  deletion_request_id uuid NOT NULL
    REFERENCES deletion_requests(id) ON DELETE RESTRICT,
  approval_id uuid NOT NULL,
  request_version integer NOT NULL CHECK (request_version > 0),
  approval_hash varchar(64) NOT NULL
    CHECK (approval_hash ~ '^[0-9a-f]{64}$'),
  nonce_hash varchar(64) NOT NULL
    CHECK (nonce_hash ~ '^[0-9a-f]{64}$'),
  reserved_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- These uniqueness constraints are the durable cross-process replay boundary.
CREATE UNIQUE INDEX deletion_approval_replay_tombstones_request_nonce_uq
  ON deletion_approval_replay_tombstones (deletion_request_id, nonce_hash);
CREATE UNIQUE INDEX deletion_approval_replay_tombstones_approval_hash_uq
  ON deletion_approval_replay_tombstones (approval_hash);
CREATE UNIQUE INDEX deletion_approval_replay_tombstones_approval_id_uq
  ON deletion_approval_replay_tombstones (approval_id);
CREATE UNIQUE INDEX deletion_approval_replay_tombstones_reservation_id_uq
  ON deletion_approval_replay_tombstones (reservation_id);
CREATE INDEX deletion_approval_replay_tombstones_request_time_idx
  ON deletion_approval_replay_tombstones (deletion_request_id, reserved_at DESC, id);

CREATE OR REPLACE FUNCTION reject_deletion_approval_replay_tombstone_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'Deletion approval replay tombstones are permanent and append-only.'
    USING ERRCODE = '55000';
END
$$;

CREATE TRIGGER deletion_approval_replay_tombstones_append_only
  BEFORE UPDATE OR DELETE ON deletion_approval_replay_tombstones
  FOR EACH ROW
  EXECUTE FUNCTION reject_deletion_approval_replay_tombstone_mutation();

-- The future writer must call this inside its transaction and acknowledge only
-- after COMMIT. synchronous_commit=on guarantees local WAL flush, not remote
-- standby application; failover guarantees require separate infrastructure.
CREATE OR REPLACE FUNCTION reserve_deletion_approval_replay_tombstone(
  p_reservation_id uuid,
  p_deletion_request_id uuid,
  p_approval_id uuid,
  p_request_version integer,
  p_approval_hash varchar(64),
  p_nonce_hash varchar(64),
  p_reserved_at timestamptz
)
RETURNS uuid
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM set_config('synchronous_commit', 'on', true);
  INSERT INTO deletion_approval_replay_tombstones (
    reservation_id,
    deletion_request_id,
    approval_id,
    request_version,
    approval_hash,
    nonce_hash,
    reserved_at
  ) VALUES (
    p_reservation_id,
    p_deletion_request_id,
    p_approval_id,
    p_request_version,
    p_approval_hash,
    p_nonce_hash,
    p_reserved_at
  );
  RETURN p_reservation_id;
END
$$;

-- No role is granted access in this migration. A future runtime integration
-- must receive an explicit, reviewed EXECUTE/INSERT grant.
REVOKE ALL ON FUNCTION reserve_deletion_approval_replay_tombstone(
  uuid, uuid, uuid, integer, varchar, varchar, timestamptz
) FROM PUBLIC;

COMMIT;
