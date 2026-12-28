-- 0035 Amending a released result (P1-10e). REQ-LAB-06, REQ-LAB-10, REQ-LAB-11,
-- REQ-SET-05, D-04, D-52, CTL-42. Runs as labflow_owner. Forward only.
--
-- A released result is never changed. An amendment is a new version with a reason, and
-- it goes through the lab's steps like any other. Until it is released, the version
-- before it is still the one that counts. Whoever amends can withdraw it instead, and
-- that is kept too.

-- 1. The reason ------------------------------------------------------------------------
-- Prints on the amended report. Plain text (REQ-LAB-12). null: not an amendment.
ALTER TABLE app.result_versions
  ADD COLUMN amendment_reason text,
  ADD CONSTRAINT result_versions_reason CHECK (length(amendment_reason) BETWEEN 1 AND 1000);

-- 2. Withdrawn amendments ----------------------------------------------------------------
CREATE TABLE app.result_withdrawals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  -- The newest version of the amendment. Those before it, back to the released one, go
  -- with it.
  result_version_id uuid NOT NULL,
  withdrawn_by uuid NOT NULL,
  withdrawn_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT result_withdrawals_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT result_withdrawals_once UNIQUE (tenant_id, result_version_id),
  CONSTRAINT result_withdrawals_version_fk FOREIGN KEY (tenant_id, result_version_id)
    REFERENCES app.result_versions (tenant_id, id) ON DELETE RESTRICT
);
SELECT platform.apply_tenant_rls('app.result_withdrawals');
REVOKE UPDATE ON app.result_withdrawals FROM labflow_app;

-- When the result of a test was last released. null: never.
CREATE FUNCTION app.last_release(p_order_test_id uuid) RETURNS timestamptz
  LANGUAGE sql
  STABLE
  SET search_path = pg_catalog
  AS $$
    SELECT max(a.approved_at)
      FROM app.result_versions r
      JOIN app.result_approvals a ON a.tenant_id = r.tenant_id AND a.result_version_id = r.id
       AND a.step IN ('approve', 'release')
     WHERE r.tenant_id = (SELECT app.current_tenant_id()) AND r.order_test_id = p_order_test_id
  $$;
-- Until when it can be amended the usual way (REQ-LAB-11). null: never released.
CREATE FUNCTION app.amendable_until(p_order_test_id uuid) RETURNS timestamptz
  LANGUAGE sql
  STABLE
  SET search_path = pg_catalog
  AS $$
    SELECT app.last_release(p_order_test_id) + pg_catalog.make_interval(days => coalesce(
      (SELECT s.amendment_days FROM app.lab_approval_settings s
        WHERE s.tenant_id = (SELECT app.current_tenant_id())), 30))
  $$;

-- 3. The stage: a withdrawn amendment leaves the released version ----------------------------
CREATE OR REPLACE FUNCTION app.tg_order_test_stage() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_id uuid;
  v_mode text;
  v_entered timestamptz;
  v_amends boolean;
BEGIN
  SELECT r.id, r.approval_mode, r.entered_at, r.amendment_reason IS NOT NULL
    INTO v_id, v_mode, v_entered, v_amends
    FROM app.result_versions r
   WHERE r.tenant_id = NEW.tenant_id AND r.order_test_id = NEW.id
   ORDER BY r.version_no DESC LIMIT 1;
  NEW.stage := CASE
    WHEN v_id IS NULL THEN 'pending'
    WHEN EXISTS (SELECT 1 FROM app.result_approvals a
                  WHERE a.tenant_id = NEW.tenant_id AND a.result_version_id = v_id
                    AND a.step IN ('approve', 'release')) THEN 'released'
    WHEN v_amends AND EXISTS (SELECT 1 FROM app.result_withdrawals w
                  WHERE w.tenant_id = NEW.tenant_id AND w.result_version_id = v_id) THEN 'released'
    WHEN EXISTS (SELECT 1 FROM app.result_returns b
                  WHERE b.tenant_id = NEW.tenant_id AND b.result_version_id = v_id) THEN 'returned'
    WHEN app.release_doctor(v_mode, v_entered) IS NOT NULL THEN 'release'
    WHEN v_mode = 'two_step' AND NOT EXISTS (
           SELECT 1 FROM app.result_approvals a
            WHERE a.tenant_id = NEW.tenant_id AND a.result_version_id = v_id
              AND a.step = 'check') THEN 'check'
    ELSE 'approve' END;
  RETURN NEW;
END
$$;

-- 4. Amending -------------------------------------------------------------------------------
-- As in 0033, and once a result is released every later version needs a reason. That
-- also holds while an amendment waits or was sent back.
CREATE OR REPLACE FUNCTION app.tg_result_rules() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_kind text;
  v_cancelled boolean;
  v_until timestamptz;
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
  -- Entering, approving, sending back and withdrawing take turns on the test's own row.
  PERFORM 1 FROM app.order_tests t
   WHERE t.tenant_id = NEW.tenant_id AND t.id = NEW.order_test_id FOR NO KEY UPDATE;
  v_until := app.amendable_until(NEW.order_test_id);
  IF v_until IS NOT NULL AND NEW.amendment_reason IS NULL THEN
    RAISE EXCEPTION 'the result is released' USING ERRCODE = '23514',
      CONSTRAINT = 'result_versions_released';
  END IF;
  IF v_until IS NULL AND NEW.amendment_reason IS NOT NULL THEN
    RAISE EXCEPTION 'nothing is released yet' USING ERRCODE = '23514',
      CONSTRAINT = 'result_versions_not_released';
  END IF;
  -- After the lab's window: a Lab Admin who is also a Doctor (D-52). Nobody at work:
  -- only the owner, as in 0033.
  IF v_until < now() AND (app.current_user_id() IS NOT NULL OR current_user <> 'labflow_owner')
     AND 2 <> (SELECT count(DISTINCT r.role)
                 FROM app.memberships m
                 JOIN app.membership_roles r ON r.tenant_id = m.tenant_id AND r.membership_id = m.id
                WHERE m.tenant_id = NEW.tenant_id AND m.user_id = app.current_user_id()
                  AND m.status = 'active' AND r.revoked_at IS NULL
                  AND r.role IN ('lab_admin', 'pathologist')) THEN
    RAISE EXCEPTION 'the time to amend is over' USING ERRCODE = '23514',
      CONSTRAINT = 'result_versions_window';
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

-- 5. Withdrawing ----------------------------------------------------------------------------
CREATE FUNCTION app.tg_result_withdrawal_stamp() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  NEW.withdrawn_by := coalesce(app.current_user_id(), NEW.withdrawn_by);
  NEW.withdrawn_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER result_withdrawal_stamp BEFORE INSERT ON app.result_withdrawals
  FOR EACH ROW EXECUTE FUNCTION app.tg_result_withdrawal_stamp();

CREATE FUNCTION app.tg_result_withdrawal_rules() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_version app.result_versions;
  v_stage text;
BEGIN
  -- Nobody at work: only the owner, as in 0033.
  IF app.current_user_id() IS NULL AND current_user = 'labflow_owner' THEN RETURN NULL; END IF;
  SELECT * INTO v_version FROM app.result_versions r
   WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.result_version_id;
  SELECT t.stage INTO v_stage FROM app.order_tests t
   WHERE t.tenant_id = NEW.tenant_id AND t.id = v_version.order_test_id FOR NO KEY UPDATE;
  IF v_version.amendment_reason IS NULL OR v_stage IS NULL
     OR v_stage NOT IN ('check', 'approve', 'release', 'returned') OR EXISTS (
       SELECT 1 FROM app.result_versions r
        WHERE r.tenant_id = NEW.tenant_id AND r.order_test_id = v_version.order_test_id
          AND r.version_no > v_version.version_no) THEN
    RAISE EXCEPTION 'no amendment of this version waits' USING ERRCODE = '23514',
      CONSTRAINT = 'result_withdrawals_step';
  END IF;
  UPDATE app.order_tests SET stage = 'released'
   WHERE tenant_id = NEW.tenant_id AND id = v_version.order_test_id;
  RETURN NULL;
END
$$;
-- AFTER, so row level security and the foreign key speak first.
CREATE TRIGGER result_withdrawal_rules AFTER INSERT ON app.result_withdrawals
  FOR EACH ROW EXECUTE FUNCTION app.tg_result_withdrawal_rules();

REVOKE ALL ON FUNCTION app.last_release(uuid), app.amendable_until(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.last_release(uuid), app.amendable_until(uuid) TO labflow_app;
REVOKE ALL ON FUNCTION app.tg_result_withdrawal_stamp(), app.tg_result_withdrawal_rules() FROM PUBLIC;
