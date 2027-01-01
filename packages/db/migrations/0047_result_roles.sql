-- 0047 Which roles may take each step of a result (SEC-C-79). REQ-ACC-03, REQ-LAB-07,
-- REQ-LAB-09, REQ-LAB-11. Runs as labflow_owner. Forward only.
--
-- The API asks for the permission. Until now the database only asked for an active member,
-- so a future path that forgot the permission could have let Finance approve. The list is
-- the one of packages/contracts/src/roles.ts and results/approvals.ts, and a test compares
-- them for every role and mode. A Lab Admin neither checks nor approves, unless they also
-- hold a role that does.

-- p_mode: the steps the result was entered under. Only 'approve' depends on it: whoever
-- checks may also give the one approval, but not the second of two steps (REQ-SET-09).
CREATE FUNCTION app.result_step_roles(p_step text, p_mode text) RETURNS text[]
  LANGUAGE sql
  IMMUTABLE
  SET search_path = pg_catalog
  AS $$
    SELECT CASE
      WHEN p_step IN ('enter', 'release')
        THEN ARRAY['lab_admin', 'lab_manager', 'pathologist', 'lab_technician']
      WHEN p_step = 'amend' THEN ARRAY['lab_admin', 'lab_manager', 'pathologist']
      WHEN p_step = 'check' THEN ARRAY['lab_manager']
      WHEN p_step = 'approve' AND p_mode IN ('none', 'single')
        THEN ARRAY['lab_manager', 'pathologist']
      WHEN p_step = 'approve' THEN ARRAY['pathologist']
      -- A step nobody thought of is for nobody.
      ELSE ARRAY[]::text[] END
  $$;

CREATE FUNCTION app.tg_result_role() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_row jsonb := to_jsonb(NEW);
  v_version uuid;
  v_mode text;
  v_step text;
BEGIN
  -- Nobody at work: only the owner, for the data migration, as in 0033.
  IF app.current_user_id() IS NULL AND current_user = 'labflow_owner' THEN RETURN NULL; END IF;
  IF TG_TABLE_NAME = 'result_versions' THEN
    v_step := CASE WHEN v_row ->> 'amendment_reason' IS NULL THEN 'enter' ELSE 'amend' END;
  ELSIF TG_TABLE_NAME = 'result_withdrawals' THEN
    v_step := 'amend';
  ELSE
    v_version := (v_row ->> 'result_version_id')::uuid;
    SELECT r.approval_mode INTO v_mode FROM app.result_versions r
     WHERE r.tenant_id = NEW.tenant_id AND r.id = v_version;
    -- Sending back is for whoever could do the step it waits for.
    v_step := CASE
      WHEN TG_TABLE_NAME = 'result_approvals' THEN v_row ->> 'step'
      WHEN v_mode = 'two_step' AND NOT EXISTS (
             SELECT 1 FROM app.result_approvals a
              WHERE a.tenant_id = NEW.tenant_id AND a.result_version_id = v_version
                AND a.step = 'check') THEN 'check'
      ELSE 'approve' END;
  END IF;
  -- No lock on the role: taking it away also ends a Doctor's opt-in, which waits for results.
  IF NOT EXISTS (
       SELECT 1 FROM app.memberships m
         JOIN app.membership_roles r ON r.tenant_id = m.tenant_id AND r.membership_id = m.id
        WHERE m.tenant_id = NEW.tenant_id AND m.user_id = app.current_user_id()
          AND m.status = 'active' AND r.revoked_at IS NULL
          AND r.role::text = ANY (app.result_step_roles(v_step, v_mode))) THEN
    RAISE EXCEPTION 'this role may not do this step' USING ERRCODE = '23514',
      CONSTRAINT = TG_TABLE_NAME || '_role';
  END IF;
  RETURN NULL;
END
$$;

-- AFTER, so row level security and the foreign keys speak first.
CREATE TRIGGER result_role AFTER INSERT ON app.result_versions
  FOR EACH ROW EXECUTE FUNCTION app.tg_result_role();
CREATE TRIGGER result_role AFTER INSERT ON app.result_approvals
  FOR EACH ROW EXECUTE FUNCTION app.tg_result_role();
CREATE TRIGGER result_role AFTER INSERT ON app.result_returns
  FOR EACH ROW EXECUTE FUNCTION app.tg_result_role();
CREATE TRIGGER result_role AFTER INSERT ON app.result_withdrawals
  FOR EACH ROW EXECUTE FUNCTION app.tg_result_role();

-- Called by the trigger, which runs as whoever is at work.
REVOKE ALL ON FUNCTION app.result_step_roles(text, text), app.tg_result_role() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.result_step_roles(text, text) TO labflow_app;
