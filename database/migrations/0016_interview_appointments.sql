BEGIN;

CREATE TYPE appointment_status AS ENUM ('proposed', 'accepted', 'declined', 'cancelled', 'completed');

CREATE TABLE interview_appointments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  candidate_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  employer_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_by_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  scheduled_at timestamptz NOT NULL,
  duration_minutes integer NOT NULL,
  mode varchar(20) NOT NULL CHECK (mode IN ('in_person', 'video', 'phone')),
  location varchar(500),
  meeting_url varchar(1000),
  note varchar(1000),
  status appointment_status NOT NULL DEFAULT 'proposed',
  responded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT interview_appointments_duration_check CHECK (duration_minutes BETWEEN 15 AND 180),
  CONSTRAINT interview_appointments_creator_check CHECK (created_by_user_id = employer_id),
  CONSTRAINT interview_appointments_response_check CHECK (status NOT IN ('accepted', 'declined') OR responded_at IS NOT NULL),
  CONSTRAINT interview_appointments_location_check CHECK (
    (mode = 'in_person' AND location IS NOT NULL AND length(btrim(location)) > 0)
    OR (mode <> 'in_person' AND location IS NULL)
  ),
  CONSTRAINT interview_appointments_meeting_url_check CHECK (
    (mode = 'video' AND meeting_url IS NOT NULL AND meeting_url ~ '^https://')
    OR (mode <> 'video' AND meeting_url IS NULL)
  )
);

CREATE UNIQUE INDEX interview_appointments_one_active_per_application_uq
  ON interview_appointments (application_id)
  WHERE status IN ('proposed', 'accepted');

CREATE INDEX interview_appointments_candidate_time_idx
  ON interview_appointments (candidate_id, scheduled_at, status);

CREATE INDEX interview_appointments_company_time_idx
  ON interview_appointments (company_id, scheduled_at, status);

CREATE INDEX interview_appointments_application_created_idx
  ON interview_appointments (application_id, created_at);

COMMIT;
