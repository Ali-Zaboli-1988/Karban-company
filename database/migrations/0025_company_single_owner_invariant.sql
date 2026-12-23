DO $$
DECLARE
  invalid_role_count integer;
  company_owner_anomaly_count integer;
  inactive_owner_count integer;
  unverified_owner_count integer;
  owner_without_employer_role_count integer;
BEGIN
  SELECT count(*)::integer
  INTO invalid_role_count
  FROM company_members
  WHERE member_role NOT IN ('owner', 'recruiter', 'viewer');

  SELECT count(*)::integer
  INTO company_owner_anomaly_count
  FROM companies company
  WHERE (
    SELECT count(*)
    FROM company_members membership
    WHERE membership.company_id = company.id
      AND membership.member_role = 'owner'
  ) <> 1;

  SELECT count(*)::integer
  INTO inactive_owner_count
  FROM company_members membership
  INNER JOIN companies company ON company.id = membership.company_id
  INNER JOIN users owner_user ON owner_user.id = membership.user_id
  WHERE membership.member_role = 'owner'
    AND NOT company.is_demo
    AND owner_user.status <> 'active';

  SELECT count(*)::integer
  INTO unverified_owner_count
  FROM company_members membership
  INNER JOIN companies company ON company.id = membership.company_id
  INNER JOIN users owner_user ON owner_user.id = membership.user_id
  WHERE membership.member_role = 'owner'
    AND NOT company.is_demo
    AND owner_user.email_verified_at IS NULL;

  SELECT count(*)::integer
  INTO owner_without_employer_role_count
  FROM company_members membership
  WHERE membership.member_role = 'owner'
    AND NOT EXISTS (
      SELECT 1 FROM user_roles role
      WHERE role.user_id = membership.user_id AND role.role = 'employer'
    );

  IF invalid_role_count > 0
    OR company_owner_anomaly_count > 0
    OR inactive_owner_count > 0
    OR unverified_owner_count > 0
    OR owner_without_employer_role_count > 0 THEN
    RAISE EXCEPTION
      'Company ownership invariant migration blocked; run audit-company-ownership.mjs and resolve historical anomalies first.'
      USING ERRCODE = '23514';
  END IF;
END
$$;

CREATE UNIQUE INDEX company_members_one_owner_per_company_uq
  ON company_members(company_id)
  WHERE member_role = 'owner';

CREATE OR REPLACE FUNCTION assert_company_has_exactly_one_owner(target_company_id uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  owner_count integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM companies WHERE id = target_company_id) THEN
    RETURN;
  END IF;

  SELECT count(*)::integer
  INTO owner_count
  FROM company_members
  WHERE company_id = target_company_id
    AND member_role = 'owner';

  IF owner_count <> 1 THEN
    RAISE EXCEPTION 'Every active company must have exactly one owner.'
      USING ERRCODE = '23514',
            CONSTRAINT = 'company_members_exactly_one_owner';
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION enforce_company_owner_invariant()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_TABLE_NAME = 'companies' THEN
    PERFORM assert_company_has_exactly_one_owner(NEW.id);
    RETURN NULL;
  END IF;

  IF TG_OP = 'DELETE' THEN
    PERFORM assert_company_has_exactly_one_owner(OLD.company_id);
  ELSIF TG_OP = 'INSERT' THEN
    PERFORM assert_company_has_exactly_one_owner(NEW.company_id);
  ELSIF TG_OP = 'UPDATE' THEN
    PERFORM assert_company_has_exactly_one_owner(OLD.company_id);
    IF NEW.company_id IS DISTINCT FROM OLD.company_id THEN
      PERFORM assert_company_has_exactly_one_owner(NEW.company_id);
    END IF;
  END IF;

  RETURN NULL;
END
$$;

CREATE CONSTRAINT TRIGGER companies_require_single_owner
  AFTER INSERT ON companies
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION enforce_company_owner_invariant();

CREATE CONSTRAINT TRIGGER company_members_require_single_owner
  AFTER INSERT OR UPDATE OR DELETE ON company_members
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION enforce_company_owner_invariant();
