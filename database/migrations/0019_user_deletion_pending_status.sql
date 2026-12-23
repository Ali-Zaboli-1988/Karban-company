BEGIN;

-- A pending deletion is distinct from moderation suspension and permanent deletion.
ALTER TYPE user_status ADD VALUE IF NOT EXISTS 'deletion_pending';

COMMIT;
