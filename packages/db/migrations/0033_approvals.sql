-- 0033 Approving results (P1-10a). REQ-SET-05, REQ-SET-09, REQ-LAB-06, REQ-LAB-07,
-- REQ-LAB-08, REQ-LAB-10, REQ-LAB-15, REQ-ACC-22, REQ-ACC-23. Runs as labflow_owner.
-- Forward only.
--
-- One approval or Two-step. "No separate approval" comes with the designated Doctor's
-- own opt-in (REQ-LAB-09), and amending a released result comes after that. Until
-- then the first is refused here, and so is any change to a released result.

-- 1. The lab's choice ------------------------------------------------------------------
CREATE TABLE app.lab_approval_settings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  approval_mode text NOT NULL DEFAULT 'single',
  -- Whoever entered a result can't approve it. Two-step always works that way.
  two_people boolean NOT NULL DEFAULT false,
  amendment_days integer NOT NULL DEFAULT 30,
  -- What the last save changed the mode from. null: it left the mode alone.
  mode_before text,
  version integer NOT NULL DEFAULT 1,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT lab_approval_settings_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT lab_approval_settings_one_per_lab UNIQUE (tenant_id),
  CONSTRAINT lab_approval_settings_mode CHECK (approval_mode IN ('single', 'two_step')),
  CONSTRAINT lab_approval_settings_mode_before CHECK (mode_before IN ('single', 'two_step')),
  CONSTRAINT lab_approval_settings_days CHECK (amendment_days BETWEEN 1 AND 365)
);
SELECT platform.apply_tenant_rls('app.lab_approval_settings');

-- 2. How far each test is --------------------------------------------------------------
-- pending, check, approve, returned or released. The database works it out from the
-- rows below, whatever it is told, so the queues can trust it.
ALTER TABLE app.order_tests ADD COLUMN stage text;
-- Rewrites the tests there are. Not an UPDATE: that would see no rows, because row
-- level security holds for the owner too.
ALTER TABLE app.order_tests ALTER COLUMN stage TYPE text
  USING (CASE WHEN entered_at IS NULL THEN 'pending' ELSE 'approve' END);
ALTER TABLE app.order_tests
  ALTER COLUMN stage SET NOT NULL,
  ALTER COLUMN stage SET DEFAULT 'pending',
  ADD CONSTRAINT order_tests_stage CHECK (
    stage IN ('pending', 'check', 'approve', 'returned', 'released'));
GRANT UPDATE (stage) ON app.order_tests TO labflow_app;
CREATE INDEX order_tests_waiting ON app.order_tests (tenant_id, stage, order_id)
  WHERE stage IN ('check', 'approve', 'returned');

-- 3. The steps a result was entered under -----------------------------------------------
-- Copied at entry, so a change of the settings is for results entered after it.
ALTER TABLE app.result_versions
  ADD COLUMN approval_mode text NOT NULL DEFAULT 'single',
  ADD COLUMN two_people boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT result_versions_mode CHECK (
    approval_mode = 'single' OR (approval_mode = 'two_step' AND two_people));
ALTER TABLE app.result_versions
  ALTER COLUMN approval_mode DROP DEFAULT,
  ALTER COLUMN two_people DROP DEFAULT;

-- 4. Checked, approved, sent back ---------------------------------------------------------
CREATE TABLE app.result_approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  result_version_id uuid NOT NULL,
  step text NOT NULL,
  approved_by uuid NOT NULL,
  approved_at timestamptz NOT NULL DEFAULT now(),
  -- As they were then. The report prints these, whatever changes later (REQ-REP-03).
  approver_name text NOT NULL,
  approver_title text,
  approver_registration_number text,
  signature_file_id uuid,
  CONSTRAINT result_approvals_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT result_approvals_once UNIQUE (tenant_id, result_version_id, step)
    -- So a file of another lab is refused as that, not as a second row. Never deferred.
    DEFERRABLE INITIALLY IMMEDIATE,
  CONSTRAINT result_approvals_version_fk FOREIGN KEY (tenant_id, result_version_id)
    REFERENCES app.result_versions (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT result_approvals_signature_fk FOREIGN KEY (tenant_id, signature_file_id)
    REFERENCES app.files (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT result_approvals_step_name CHECK (step IN ('check', 'approve')),
  -- Nobody approves without a signature, a title and a registration number (W-09).
  CONSTRAINT result_approvals_signed CHECK (
    step = 'check' OR (signature_file_id IS NOT NULL AND approver_title IS NOT NULL
                       AND approver_registration_number IS NOT NULL))
);
SELECT platform.apply_tenant_rls('app.result_approvals');
REVOKE UPDATE ON app.result_approvals FROM labflow_app;
CREATE INDEX result_approvals_day ON app.result_approvals (tenant_id, approved_at)
  WHERE step = 'approve';

CREATE TABLE app.result_returns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  result_version_id uuid NOT NULL,
  -- For the Technician. Plain text. Never on the report.
  comment text NOT NULL,
  returned_by uuid NOT NULL,
  returned_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT result_returns_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT result_returns_once UNIQUE (tenant_id, result_version_id),
  CONSTRAINT result_returns_version_fk FOREIGN KEY (tenant_id, result_version_id)
    REFERENCES app.result_versions (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT result_returns_comment CHECK (length(comment) BETWEEN 1 AND 1000)
);
SELECT platform.apply_tenant_rls('app.result_returns');
REVOKE UPDATE ON app.result_returns FROM labflow_app;

-- 5. The stage follows the rows ------------------------------------------------------------
CREATE FUNCTION app.tg_order_test_stage() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_id uuid;
  v_mode text;
BEGIN
  SELECT r.id, r.approval_mode INTO v_id, v_mode FROM app.result_versions r
   WHERE r.tenant_id = NEW.tenant_id AND r.order_test_id = NEW.id
   ORDER BY r.version_no DESC LIMIT 1;
  NEW.stage := CASE
    WHEN v_id IS NULL THEN 'pending'
    WHEN EXISTS (SELECT 1 FROM app.result_approvals a
                  WHERE a.tenant_id = NEW.tenant_id AND a.result_version_id = v_id
                    AND a.step = 'approve') THEN 'released'
    WHEN EXISTS (SELECT 1 FROM app.result_returns b
                  WHERE b.tenant_id = NEW.tenant_id AND b.result_version_id = v_id) THEN 'returned'
    WHEN v_mode = 'two_step' AND NOT EXISTS (
           SELECT 1 FROM app.result_approvals a
            WHERE a.tenant_id = NEW.tenant_id AND a.result_version_id = v_id
              AND a.step = 'check') THEN 'check'
    ELSE 'approve' END;
  RETURN NEW;
END
$$;
CREATE TRIGGER order_test_stage BEFORE INSERT OR UPDATE ON app.order_tests
  FOR EACH ROW EXECUTE FUNCTION app.tg_order_test_stage();

-- As in 0031, and now a change of the stage alone is fine.
CREATE OR REPLACE FUNCTION app.tg_order_test_entered() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.entered_at IS NULL THEN RETURN NULL; END IF;
  ELSIF NEW.entered_at IS NOT DISTINCT FROM OLD.entered_at THEN
    RETURN NULL;
  ELSIF OLD.entered_at IS NULL AND EXISTS (
          SELECT 1 FROM app.result_versions r
           WHERE r.tenant_id = NEW.tenant_id AND r.order_test_id = NEW.id
             AND r.version_no = 1 AND r.entered_at = NEW.entered_at) THEN
    RETURN NULL;
  END IF;
  RAISE EXCEPTION 'a test is entered by its first result' USING ERRCODE = '23514',
    CONSTRAINT = 'order_tests_entered_by_result';
END
$$;

-- 6. Entering ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.tg_result_stamp() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  NEW.entered_by := coalesce(app.current_user_id(), NEW.entered_by);
  NEW.entered_at := now();
  -- Held, so a change of the settings waits for this result, or this result for that.
  SELECT s.approval_mode, s.two_people OR s.approval_mode = 'two_step'
    INTO NEW.approval_mode, NEW.two_people
    FROM app.lab_approval_settings s WHERE s.tenant_id = NEW.tenant_id FOR SHARE;
  IF NOT FOUND THEN
    NEW.approval_mode := 'single';
    NEW.two_people := false;
  END IF;
  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION app.tg_result_rules() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_kind text;
  v_cancelled boolean;
  v_stage text;
BEGIN
  -- Held, so cancelling the order waits for this result, or this result for that.
  SELECT t.snapshot ->> 'kind', o.cancelled_at IS NOT NULL INTO v_kind, v_cancelled
    FROM app.order_tests t
    JOIN app.orders o ON o.tenant_id = t.tenant_id AND o.id = t.order_id
   WHERE t.tenant_id = NEW.tenant_id AND t.id = NEW.order_test_id
     FOR SHARE OF o;
  IF v_cancelled THEN
    RAISE EXCEPTION 'the order is cancelled' USING ERRCODE = '23514',
      CONSTRAINT = 'result_versions_order_live';
  END IF;
  IF NEW.kind IS DISTINCT FROM v_kind THEN
    RAISE EXCEPTION 'not the kind of result this test has' USING ERRCODE = '23514',
      CONSTRAINT = 'result_versions_kind';
  END IF;
  -- Entering, approving and sending back take turns on the test's own row.
  SELECT t.stage INTO v_stage FROM app.order_tests t
   WHERE t.tenant_id = NEW.tenant_id AND t.id = NEW.order_test_id FOR NO KEY UPDATE;
  IF v_stage = 'released' THEN
    RAISE EXCEPTION 'the result is released' USING ERRCODE = '23514',
      CONSTRAINT = 'result_versions_released';
  END IF;
  IF NEW.version_no <> 1 + (
       SELECT count(*) FROM app.result_versions r
        WHERE r.tenant_id = NEW.tenant_id AND r.order_test_id = NEW.order_test_id
          AND r.id <> NEW.id) THEN
    RAISE EXCEPTION 'versions are numbered 1, 2, 3' USING ERRCODE = '23514',
      CONSTRAINT = 'result_versions_in_order';
  END IF;
  UPDATE app.order_tests SET entered_at = coalesce(entered_at, NEW.entered_at), stage = 'approve'
   WHERE tenant_id = NEW.tenant_id AND id = NEW.order_test_id;
  RETURN NULL;
END
$$;

-- 7. Approving and sending back --------------------------------------------------------------
-- Who, when, and what the report prints about them come from the database, whatever
-- was sent.
CREATE FUNCTION app.tg_result_approval_stamp() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_me record;
BEGIN
  NEW.approved_at := now();
  NEW.approved_by := coalesce(app.current_user_id(), NEW.approved_by);
  SELECT coalesce(m.display_name, p.full_name) AS name, m.title, m.registration_number,
         m.signature_file_id
    INTO v_me
    FROM app.memberships m
    JOIN identity.lab_member_profiles() p ON p.user_id = m.user_id
   WHERE m.tenant_id = NEW.tenant_id AND m.user_id = app.current_user_id()
     AND m.status = 'active';
  -- Not found: the rules below refuse it.
  IF FOUND THEN
    NEW.approver_name := v_me.name;
    NEW.approver_title := v_me.title;
    NEW.approver_registration_number := v_me.registration_number;
    NEW.signature_file_id := v_me.signature_file_id;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER result_approval_stamp BEFORE INSERT ON app.result_approvals
  FOR EACH ROW EXECUTE FUNCTION app.tg_result_approval_stamp();

CREATE FUNCTION app.tg_result_approval_rules() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_version app.result_versions;
  v_stage text;
BEGIN
  -- Nobody at work: only the owner, for the data migration (architecture/09).
  IF (app.current_user_id() IS NOT NULL OR current_user <> 'labflow_owner') AND NOT EXISTS (
       SELECT 1 FROM app.memberships m
        WHERE m.tenant_id = NEW.tenant_id AND m.user_id = app.current_user_id()
          AND m.status = 'active') THEN
    RAISE EXCEPTION 'only a member can check or approve' USING ERRCODE = '23514',
      CONSTRAINT = 'result_approvals_member';
  END IF;
  SELECT * INTO v_version FROM app.result_versions r
   WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.result_version_id;
  SELECT t.stage INTO v_stage FROM app.order_tests t
   WHERE t.tenant_id = NEW.tenant_id AND t.id = v_version.order_test_id FOR NO KEY UPDATE;
  IF v_stage IS DISTINCT FROM NEW.step OR EXISTS (
       SELECT 1 FROM app.result_versions r
        WHERE r.tenant_id = NEW.tenant_id AND r.order_test_id = v_version.order_test_id
          AND r.version_no > v_version.version_no) THEN
    RAISE EXCEPTION 'the result does not wait for this step' USING ERRCODE = '23514',
      CONSTRAINT = 'result_approvals_step';
  END IF;
  -- Two-step has three people: one enters, one checks, one approves.
  IF v_version.two_people AND (v_version.entered_by = NEW.approved_by OR EXISTS (
       SELECT 1 FROM app.result_approvals a
        WHERE a.tenant_id = NEW.tenant_id AND a.result_version_id = NEW.result_version_id
          AND a.id <> NEW.id AND a.approved_by = NEW.approved_by)) THEN
    RAISE EXCEPTION 'someone else has to do this step' USING ERRCODE = '23514',
      CONSTRAINT = 'result_approvals_two_people';
  END IF;
  UPDATE app.order_tests SET stage = 'released'
   WHERE tenant_id = NEW.tenant_id AND id = v_version.order_test_id;
  RETURN NULL;
END
$$;
-- AFTER, so row level security and the foreign keys speak first.
CREATE TRIGGER result_approval_rules AFTER INSERT ON app.result_approvals
  FOR EACH ROW EXECUTE FUNCTION app.tg_result_approval_rules();

CREATE FUNCTION app.tg_result_return_stamp() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  NEW.returned_by := coalesce(app.current_user_id(), NEW.returned_by);
  NEW.returned_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER result_return_stamp BEFORE INSERT ON app.result_returns
  FOR EACH ROW EXECUTE FUNCTION app.tg_result_return_stamp();

CREATE FUNCTION app.tg_result_return_rules() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_test uuid;
  v_number integer;
  v_stage text;
BEGIN
  SELECT r.order_test_id, r.version_no INTO v_test, v_number FROM app.result_versions r
   WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.result_version_id;
  SELECT t.stage INTO v_stage FROM app.order_tests t
   WHERE t.tenant_id = NEW.tenant_id AND t.id = v_test FOR NO KEY UPDATE;
  IF v_stage IS NULL OR v_stage NOT IN ('check', 'approve') OR EXISTS (
       SELECT 1 FROM app.result_versions r
        WHERE r.tenant_id = NEW.tenant_id AND r.order_test_id = v_test
          AND r.version_no > v_number) THEN
    RAISE EXCEPTION 'the result does not wait for anyone' USING ERRCODE = '23514',
      CONSTRAINT = 'result_returns_step';
  END IF;
  UPDATE app.order_tests SET stage = 'returned'
   WHERE tenant_id = NEW.tenant_id AND id = v_test;
  RETURN NULL;
END
$$;
CREATE TRIGGER result_return_rules AFTER INSERT ON app.result_returns
  FOR EACH ROW EXECUTE FUNCTION app.tg_result_return_rules();

-- 8. Two-step needs a Lab Manager ---------------------------------------------------------
-- Both sides lock the lab's own row first, as in 0019, so the second sees the first.
CREATE FUNCTION app.tg_two_step_lab_manager() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  PERFORM 1 FROM app.tenants t WHERE t.id = NEW.tenant_id FOR NO KEY UPDATE;
  IF EXISTS (SELECT 1 FROM app.lab_role_settings s
              WHERE s.tenant_id = NEW.tenant_id AND NOT s.lab_manager_on) THEN
    RAISE EXCEPTION 'lab_manager is off in this lab' USING ERRCODE = '23514',
      CONSTRAINT = 'lab_approval_settings_lab_manager';
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER two_step_lab_manager AFTER INSERT OR UPDATE ON app.lab_approval_settings
  FOR EACH ROW WHEN (NEW.approval_mode = 'two_step') EXECUTE FUNCTION app.tg_two_step_lab_manager();

CREATE OR REPLACE FUNCTION app.tg_lab_manager_off() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  PERFORM 1 FROM app.tenants t WHERE t.id = NEW.tenant_id FOR NO KEY UPDATE;
  -- Results entered in Two-step still wait for a check after the lab leaves it.
  IF EXISTS (SELECT 1 FROM app.lab_approval_settings s
              WHERE s.tenant_id = NEW.tenant_id AND s.approval_mode = 'two_step')
     OR EXISTS (SELECT 1 FROM app.order_tests t
                 WHERE t.tenant_id = NEW.tenant_id AND t.stage = 'check') THEN
    RAISE EXCEPTION 'results need a lab_manager to check them' USING ERRCODE = '23514',
      CONSTRAINT = 'lab_role_settings_checks';
  END IF;
  -- Suspended members count: they come back with the roles they had.
  IF EXISTS (SELECT 1 FROM app.membership_roles r
               JOIN app.memberships m ON m.tenant_id = r.tenant_id AND m.id = r.membership_id
              WHERE r.tenant_id = NEW.tenant_id AND r.role = 'lab_manager'
                AND r.revoked_at IS NULL AND m.status <> 'removed') THEN
    RAISE EXCEPTION 'members still hold lab_manager' USING ERRCODE = '23514',
      CONSTRAINT = 'lab_role_settings_in_use';
  END IF;
  RETURN NULL;
END
$$;

REVOKE ALL ON FUNCTION app.tg_order_test_stage(), app.tg_result_approval_stamp(),
  app.tg_result_approval_rules(), app.tg_result_return_stamp(), app.tg_result_return_rules(),
  app.tg_two_step_lab_manager() FROM PUBLIC;
