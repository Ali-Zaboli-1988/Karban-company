BEGIN;

-- Durable workflow ledger only. This migration does not deactivate accounts,
-- delete company/user rows, or delete any object-storage content.
CREATE TABLE deletion_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_type varchar(16) NOT NULL CHECK (subject_type IN ('user', 'company')),
  subject_id uuid NOT NULL,
  requested_by_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  status varchar(24) NOT NULL DEFAULT 'requested'
    CHECK (status IN ('requested', 'cooling_off', 'queued', 'purging', 'completed', 'cancelled', 'on_hold', 'retryable_failure')),
  reason_code varchar(32)
    CHECK (reason_code IS NULL OR reason_code IN ('user_requested', 'company_closed', 'duplicate_account', 'other')),
  requested_at timestamptz NOT NULL DEFAULT now(),
  scheduled_for timestamptz NOT NULL,
  cancelled_at timestamptz,
  completed_at timestamptz,
  hold_code varchar(32)
    CHECK (hold_code IS NULL OR hold_code IN ('legal_review', 'open_case', 'ownership_conflict', 'retention_review', 'manual_review')),
  failure_code varchar(32)
    CHECK (failure_code IS NULL OR failure_code IN ('database_error', 'storage_error', 'reference_conflict', 'verification_failed', 'unknown')),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  lease_owner varchar(128),
  lease_expires_at timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT deletion_requests_schedule_check CHECK (scheduled_for >= requested_at),
  CONSTRAINT deletion_requests_completion_check CHECK ((status = 'completed') = (completed_at IS NOT NULL)),
  CONSTRAINT deletion_requests_cancellation_check CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL)),
  CONSTRAINT deletion_requests_lease_check CHECK ((lease_owner IS NULL) = (lease_expires_at IS NULL))
);

-- A subject can have only one active workflow, while retaining prior
-- cancelled/completed requests as an audit history.
CREATE UNIQUE INDEX deletion_requests_one_active_subject_uq
  ON deletion_requests (subject_type, subject_id)
  WHERE status IN ('requested', 'cooling_off', 'queued', 'purging', 'on_hold', 'retryable_failure');
CREATE INDEX deletion_requests_queue_idx
  ON deletion_requests (status, scheduled_for, created_at);
CREATE INDEX deletion_requests_requester_idx
  ON deletion_requests (requested_by_user_id, created_at);
CREATE INDEX deletion_requests_lease_expiry_idx
  ON deletion_requests (lease_expires_at)
  WHERE lease_expires_at IS NOT NULL;

COMMIT;
