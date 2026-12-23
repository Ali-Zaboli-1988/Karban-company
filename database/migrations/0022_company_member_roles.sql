BEGIN;

ALTER TABLE company_members
  ADD CONSTRAINT company_members_member_role_check
  CHECK (member_role IN ('owner', 'recruiter', 'viewer')) NOT VALID;

COMMIT;
