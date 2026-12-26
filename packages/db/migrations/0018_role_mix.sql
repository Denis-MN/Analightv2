-- 0018 Roles that can't go together (P1-03a). D-85, REQ-ACC-23, SEC-B-37, SEC-C-61.
-- Runs as labflow_owner. Forward only.
--
-- People who handle results don't also handle the money: Finance Officer never
-- goes with Doctor, Lab Technician or Lab Manager, unless the member is a Lab
-- Admin too. The API says so first (roles.ts, refusedMix). This holds when two
-- changes meet, such as an invitation accepted while a role is given.
CREATE FUNCTION app.tg_role_mix() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  -- One change at a time for each member. The next statement sees the other one.
  -- NO KEY, so it doesn't deadlock with the foreign key's own lock.
  PERFORM 1 FROM app.memberships m
    WHERE m.tenant_id = NEW.tenant_id AND m.id = NEW.membership_id FOR NO KEY UPDATE;
  IF (SELECT bool_or(r.role = 'finance_officer')
             AND bool_or(r.role IN ('pathologist', 'lab_technician', 'lab_manager'))
             AND NOT bool_or(r.role = 'lab_admin')
        FROM app.membership_roles r
       WHERE r.tenant_id = NEW.tenant_id AND r.membership_id = NEW.membership_id
         AND r.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'these roles can''t go together' USING ERRCODE = '23514',
      CONSTRAINT = 'membership_roles_mix';
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION app.tg_role_mix() FROM PUBLIC;
CREATE TRIGGER role_mix_given AFTER INSERT ON app.membership_roles
  FOR EACH ROW EXECUTE FUNCTION app.tg_role_mix();
-- Taking Lab Admin away can leave a refused mix behind.
CREATE TRIGGER role_mix_admin_ended AFTER UPDATE OF revoked_at ON app.membership_roles
  FOR EACH ROW WHEN (OLD.role = 'lab_admin' AND NEW.revoked_at IS NOT NULL)
  EXECUTE FUNCTION app.tg_role_mix();
