CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TYPE user_role AS ENUM ('candidate', 'employer', 'admin', 'support');
CREATE TYPE user_status AS ENUM ('pending', 'active', 'suspended', 'deleted');
CREATE TYPE employment_type AS ENUM ('full_time', 'part_time', 'contract', 'freelance', 'internship');
CREATE TYPE workplace_mode AS ENUM ('onsite', 'hybrid', 'remote');
CREATE TYPE job_status AS ENUM ('draft', 'pending_review', 'published', 'paused', 'closed', 'rejected', 'expired');
CREATE TYPE application_status AS ENUM ('submitted', 'viewed', 'shortlisted', 'interview', 'offered', 'hired', 'rejected', 'withdrawn');
CREATE TYPE verification_status AS ENUM ('unverified', 'pending', 'verified', 'rejected');

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email varchar(254) NOT NULL,
  phone varchar(20),
  password_hash text NOT NULL,
  role user_role NOT NULL,
  status user_status NOT NULL DEFAULT 'pending',
  email_verified_at timestamptz,
  phone_verified_at timestamptz,
  last_login_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_uq ON users (email);
CREATE UNIQUE INDEX users_phone_uq ON users (phone) WHERE phone IS NOT NULL;
CREATE INDEX users_role_status_idx ON users (role, status);

CREATE TABLE refresh_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  replaced_by_session_id uuid,
  user_agent text,
  ip_address varchar(64),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX refresh_sessions_user_expiry_idx ON refresh_sessions (user_id, expires_at);

CREATE TABLE candidate_profiles (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  full_name varchar(120) NOT NULL,
  headline varchar(180),
  bio text,
  city varchar(80),
  province varchar(80),
  experience_years integer NOT NULL DEFAULT 0 CHECK (experience_years BETWEEN 0 AND 60),
  expected_salary_min_rial bigint CHECK (expected_salary_min_rial IS NULL OR expected_salary_min_rial >= 0),
  expected_salary_max_rial bigint CHECK (expected_salary_max_rial IS NULL OR expected_salary_max_rial >= expected_salary_min_rial),
  resume_object_key text,
  is_public boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX candidate_profiles_city_idx ON candidate_profiles (city);

CREATE TABLE companies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name varchar(180) NOT NULL,
  slug varchar(200) NOT NULL UNIQUE,
  description text,
  website varchar(500),
  industry varchar(100),
  size_range varchar(30),
  city varchar(80),
  province varchar(80),
  logo_object_key text,
  verification_status verification_status NOT NULL DEFAULT 'unverified',
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX companies_verification_idx ON companies (verification_status);

CREATE TABLE company_members (
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  member_role varchar(30) NOT NULL DEFAULT 'owner',
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, user_id)
);
CREATE INDEX company_members_user_idx ON company_members (user_id);

CREATE TABLE categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name varchar(100) NOT NULL,
  slug varchar(120) NOT NULL UNIQUE,
  parent_id uuid REFERENCES categories(id) ON DELETE SET NULL,
  sort_order integer NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true
);
CREATE INDEX categories_parent_idx ON categories (parent_id, sort_order);

CREATE TABLE skills (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name varchar(100) NOT NULL,
  normalized_name varchar(120) NOT NULL UNIQUE,
  category_id uuid REFERENCES categories(id) ON DELETE SET NULL,
  is_active boolean NOT NULL DEFAULT true
);
CREATE INDEX skills_category_idx ON skills (category_id);

CREATE TABLE candidate_skills (
  candidate_id uuid NOT NULL REFERENCES candidate_profiles(user_id) ON DELETE CASCADE,
  skill_id uuid NOT NULL REFERENCES skills(id) ON DELETE RESTRICT,
  proficiency varchar(20) NOT NULL DEFAULT 'intermediate',
  years_experience integer CHECK (years_experience IS NULL OR years_experience BETWEEN 0 AND 60),
  PRIMARY KEY (candidate_id, skill_id)
);

CREATE TABLE jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  created_by_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  category_id uuid REFERENCES categories(id) ON DELETE SET NULL,
  title varchar(180) NOT NULL,
  slug varchar(220) NOT NULL UNIQUE,
  description text NOT NULL,
  requirements text NOT NULL,
  benefits text,
  employment_type employment_type NOT NULL,
  workplace_mode workplace_mode NOT NULL,
  city varchar(80),
  province varchar(80),
  salary_min_rial bigint CHECK (salary_min_rial IS NULL OR salary_min_rial >= 0),
  salary_max_rial bigint CHECK (salary_max_rial IS NULL OR salary_max_rial >= salary_min_rial),
  salary_is_negotiable boolean NOT NULL DEFAULT false,
  experience_min_years integer NOT NULL DEFAULT 0 CHECK (experience_min_years BETWEEN 0 AND 60),
  status job_status NOT NULL DEFAULT 'draft',
  published_at timestamptz,
  expires_at timestamptz,
  view_count integer NOT NULL DEFAULT 0 CHECK (view_count >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX jobs_status_published_idx ON jobs (status, published_at DESC);
CREATE INDEX jobs_city_type_idx ON jobs (city, employment_type);
CREATE INDEX jobs_company_status_idx ON jobs (company_id, status);
CREATE INDEX jobs_category_idx ON jobs (category_id);
CREATE INDEX jobs_title_trgm_idx ON jobs USING gin (title gin_trgm_ops);
CREATE INDEX jobs_description_search_idx ON jobs USING gin (to_tsvector('simple', title || ' ' || description));

CREATE TABLE job_skills (
  job_id uuid NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  skill_id uuid NOT NULL REFERENCES skills(id) ON DELETE RESTRICT,
  is_required boolean NOT NULL DEFAULT true,
  PRIMARY KEY (job_id, skill_id)
);

CREATE TABLE applications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES jobs(id) ON DELETE RESTRICT,
  candidate_id uuid NOT NULL REFERENCES candidate_profiles(user_id) ON DELETE RESTRICT,
  cover_letter text,
  status application_status NOT NULL DEFAULT 'submitted',
  employer_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT applications_job_candidate_uq UNIQUE (job_id, candidate_id)
);
CREATE INDEX applications_job_status_idx ON applications (job_id, status, created_at DESC);
CREATE INDEX applications_candidate_created_idx ON applications (candidate_id, created_at DESC);

CREATE TABLE saved_jobs (
  candidate_id uuid NOT NULL REFERENCES candidate_profiles(user_id) ON DELETE CASCADE,
  job_id uuid NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (candidate_id, job_id)
);

CREATE TABLE conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid REFERENCES applications(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE conversation_members (
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_read_at timestamptz,
  PRIMARY KEY (conversation_id, user_id)
);
CREATE TABLE messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sender_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  body varchar(5000) NOT NULL CHECK (length(body) BETWEEN 1 AND 5000),
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz
);
CREATE INDEX messages_conversation_created_idx ON messages (conversation_id, created_at);

CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type varchar(60) NOT NULL,
  title varchar(180) NOT NULL,
  body varchar(500),
  data jsonb,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notifications_user_unread_idx ON notifications (user_id, read_at, created_at DESC);

CREATE TABLE reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  job_id uuid REFERENCES jobs(id) ON DELETE CASCADE,
  company_id uuid REFERENCES companies(id) ON DELETE CASCADE,
  reason varchar(80) NOT NULL,
  details varchar(2000),
  status varchar(30) NOT NULL DEFAULT 'open',
  reviewed_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT reports_target_required CHECK (job_id IS NOT NULL OR company_id IS NOT NULL)
);
CREATE INDEX reports_status_created_idx ON reports (status, created_at);

CREATE TABLE audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  action varchar(100) NOT NULL,
  entity_type varchar(80) NOT NULL,
  entity_id uuid,
  metadata jsonb,
  ip_address varchar(64),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_logs_entity_idx ON audit_logs (entity_type, entity_id, created_at DESC);

CREATE TABLE support_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  subject varchar(180) NOT NULL,
  body varchar(5000) NOT NULL,
  status varchar(30) NOT NULL DEFAULT 'open',
  priority varchar(20) NOT NULL DEFAULT 'normal',
  assigned_to_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX support_tickets_status_created_idx ON support_tickets (status, created_at);
