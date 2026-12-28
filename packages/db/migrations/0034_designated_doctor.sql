-- 0034 "No separate approval" and the designated Doctor (P1-10c). REQ-SET-09,
-- REQ-LAB-09, D-33, SEC-B-09 (CTL-43), security/17 section 3. Runs as labflow_owner.
-- Forward only.
--
-- The Technician releases, and the report carries the designated Doctor's name and
-- signature. So the Doctor opts in themself, can withdraw at any time, and every
-- release keeps who it was. A result entered under one opt-in is released under that
-- one or not at all: when it ends, the result waits for an approval.

-- 1. The lab asks a Doctor, the Doctor opts in ---------------------------------------------
CREATE TABLE app.designated_doctors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  membership_id uuid NOT NULL,
  asked_by uuid NOT NULL,
  asked_at timestamptz NOT NULL DEFAULT now(),
  reminded_at timestamptz,
  -- Only ever set by the Doctor themself.
  opted_in_at timestamptz,
  ended_at timestamptz,
  ended_by uuid,
  -- withdrew: the Doctor. replaced: the lab chose another. lost: no longer a Doctor here.
  end_reason text,
  CONSTRAINT designated_doctors_tenant_id_id_key UNIQUE (tenant_id, id),
  -- Deferrable, so a member of another lab is refused as that. Never deferred.
  CONSTRAINT designated_doctors_one EXCLUDE USING btree (tenant_id WITH =)
    WHERE (ended_at IS NULL) DEFERRABLE INITIALLY IMMEDIATE,
  CONSTRAINT designated_doctors_member_fk FOREIGN KEY (tenant_id, membership_id)
    REFERENCES app.memberships (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT designated_doctors_ended CHECK (
    (ended_at IS NULL) = (end_reason IS NULL)
    AND end_reason IN ('withdrew', 'replaced', 'lost'))
);
SELECT platform.apply_tenant_rls('app.designated_doctors');
CREATE INDEX designated_doctors_newest ON app.designated_doctors (tenant_id, asked_at DESC);

-- 2. The mode ----------------------------------------------------------------------------------
ALTER TABLE app.lab_approval_settings
  DROP CONSTRAINT lab_approval_settings_mode,
  DROP CONSTRAINT lab_approval_settings_mode_before,
  ADD CONSTRAINT lab_approval_settings_mode CHECK (approval_mode IN ('none', 'single', 'two_step')),
  ADD CONSTRAINT lab_approval_settings_mode_before CHECK (
    mode_before IN ('none', 'single', 'two_step'));

-- Both sides lock the lab's own row first, as in 0019 and 0033.
CREATE FUNCTION app.tg_none_needs_doctor() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  PERFORM 1 FROM app.tenants t WHERE t.id = NEW.tenant_id FOR NO KEY UPDATE;
  IF NOT EXISTS (SELECT 1 FROM app.designated_doctors d
                  WHERE d.tenant_id = NEW.tenant_id AND d.opted_in_at IS NOT NULL
                    AND d.ended_at IS NULL) THEN
    RAISE EXCEPTION 'no doctor has opted in' USING ERRCODE = '23514',
      CONSTRAINT = 'lab_approval_settings_doctor';
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER none_needs_doctor AFTER INSERT OR UPDATE ON app.lab_approval_settings
  FOR EACH ROW WHEN (NEW.approval_mode = 'none') EXECUTE FUNCTION app.tg_none_needs_doctor();

-- 3. The opt-in is the Doctor's own ----------------------------------------------------------------
CREATE FUNCTION app.tg_designated_doctor_stamp() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_mine boolean;
  v_holds boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.asked_by := coalesce(app.current_user_id(), NEW.asked_by);
    NEW.asked_at := now();
    NEW.reminded_at := NULL;
    NEW.opted_in_at := NULL;
    NEW.ended_at := NULL;
    NEW.ended_by := NULL;
    NEW.end_reason := NULL;
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.membership_id, NEW.asked_by, NEW.asked_at)
     IS DISTINCT FROM (OLD.id, OLD.membership_id, OLD.asked_by, OLD.asked_at)
     OR OLD.ended_at IS NOT NULL
     OR (OLD.opted_in_at IS NOT NULL AND NEW.opted_in_at IS DISTINCT FROM OLD.opted_in_at) THEN
    RAISE EXCEPTION 'what was asked and answered stays' USING ERRCODE = '23514',
      CONSTRAINT = 'designated_doctors_kept';
  END IF;
  -- Whoever changes it holds the lab's row, so the mode can't change meanwhile.
  PERFORM 1 FROM app.tenants t WHERE t.id = NEW.tenant_id FOR NO KEY UPDATE;
  SELECT m.user_id = app.current_user_id(),
         m.status = 'active' AND EXISTS (
           SELECT 1 FROM app.membership_roles r
            WHERE r.tenant_id = m.tenant_id AND r.membership_id = m.id
              AND r.role = 'pathologist' AND r.revoked_at IS NULL)
    INTO v_mine, v_holds
    FROM app.memberships m WHERE m.tenant_id = NEW.tenant_id AND m.id = NEW.membership_id;
  IF NEW.opted_in_at IS NOT NULL AND OLD.opted_in_at IS NULL THEN
    IF v_mine IS NOT TRUE OR v_holds IS NOT TRUE THEN
      RAISE EXCEPTION 'only the doctor can opt in' USING ERRCODE = '23514',
        CONSTRAINT = 'designated_doctors_own';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM app.memberships m
                    WHERE m.tenant_id = NEW.tenant_id AND m.id = NEW.membership_id
                      AND m.signature_file_id IS NOT NULL AND m.title IS NOT NULL
                      AND m.registration_number IS NOT NULL) THEN
      RAISE EXCEPTION 'the doctor has nothing to sign with' USING ERRCODE = '23514',
        CONSTRAINT = 'designated_doctors_signed';
    END IF;
    NEW.opted_in_at := now();
  END IF;
  IF NEW.ended_at IS NOT NULL THEN
    NEW.ended_at := now();
    NEW.ended_by := app.current_user_id();
    NEW.end_reason := CASE WHEN v_holds IS NOT TRUE THEN 'lost'
                           WHEN v_mine IS TRUE THEN 'withdrew' ELSE 'replaced' END;
    IF NEW.end_reason = 'replaced' AND EXISTS (
         SELECT 1 FROM app.lab_approval_settings s
          WHERE s.tenant_id = NEW.tenant_id AND s.approval_mode = 'none') THEN
      RAISE EXCEPTION 'the lab releases under this doctor' USING ERRCODE = '23514',
        CONSTRAINT = 'designated_doctors_in_use';
    END IF;
  ELSE
    NEW.ended_by := NULL;
    NEW.end_reason := NULL;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER designated_doctor_stamp BEFORE INSERT OR UPDATE ON app.designated_doctors
  FOR EACH ROW EXECUTE FUNCTION app.tg_designated_doctor_stamp();

-- AFTER, so row level security and the foreign key speak first.
CREATE FUNCTION app.tg_designated_doctor_asked() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  -- Nobody at work: only the owner, as in 0033.
  IF app.current_user_id() IS NULL AND current_user = 'labflow_owner' THEN RETURN NULL; END IF;
  -- Held, so taking the role away waits for this, or this for that.
  PERFORM 1 FROM app.memberships m
     JOIN app.membership_roles r ON r.tenant_id = m.tenant_id AND r.membership_id = m.id
    WHERE m.tenant_id = NEW.tenant_id AND m.id = NEW.membership_id AND m.status = 'active'
      AND r.role = 'pathologist' AND r.revoked_at IS NULL FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not a doctor of this lab' USING ERRCODE = '23514',
      CONSTRAINT = 'designated_doctors_doctor';
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER designated_doctor_asked AFTER INSERT ON app.designated_doctors
  FOR EACH ROW EXECUTE FUNCTION app.tg_designated_doctor_asked();

-- 4. When it ends, the lab is back on One approval at once -------------------------------------------
CREATE FUNCTION app.tg_designated_doctor_ended() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  -- First, so a result being entered now is either seen below or gets the new mode.
  UPDATE app.lab_approval_settings
     SET approval_mode = 'single', mode_before = 'none', version = version + 1,
         updated_by = coalesce(app.current_user_id(), updated_by), updated_at = now()
   WHERE tenant_id = NEW.tenant_id AND approval_mode = 'none';
  -- What still waits to be released waits for an approval now. In order, so two people
  -- at work never wait for each other.
  PERFORM 1 FROM app.order_tests t
    WHERE t.tenant_id = NEW.tenant_id AND t.stage = 'release' ORDER BY t.id FOR NO KEY UPDATE;
  UPDATE app.order_tests SET stage = 'approve'
   WHERE tenant_id = NEW.tenant_id AND stage = 'release';
  RETURN NULL;
END
$$;
CREATE TRIGGER designated_doctor_ended AFTER UPDATE ON app.designated_doctors
  FOR EACH ROW WHEN (NEW.ended_at IS NOT NULL AND OLD.ended_at IS NULL
                     AND NEW.opted_in_at IS NOT NULL)
  EXECUTE FUNCTION app.tg_designated_doctor_ended();

-- Suspended, removed, or no longer a Doctor: that ends it too, whoever did it.
CREATE FUNCTION app.tg_designated_doctor_lost() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_member uuid;
BEGIN
  IF TG_TABLE_NAME = 'memberships' THEN
    v_member := NEW.id;
  ELSE
    v_member := NEW.membership_id;
  END IF;
  IF EXISTS (SELECT 1 FROM app.designated_doctors d
              WHERE d.tenant_id = NEW.tenant_id AND d.membership_id = v_member
                AND d.ended_at IS NULL) THEN
    -- The lab's row first, as everywhere here.
    PERFORM 1 FROM app.tenants t WHERE t.id = NEW.tenant_id FOR NO KEY UPDATE;
    UPDATE app.designated_doctors SET ended_at = now()
     WHERE tenant_id = NEW.tenant_id AND membership_id = v_member AND ended_at IS NULL;
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER designated_doctor_lost AFTER UPDATE OF status ON app.memberships
  FOR EACH ROW WHEN (NEW.status <> 'active' AND OLD.status = 'active')
  EXECUTE FUNCTION app.tg_designated_doctor_lost();
CREATE TRIGGER designated_doctor_lost AFTER UPDATE OF revoked_at ON app.membership_roles
  FOR EACH ROW WHEN (NEW.role = 'pathologist' AND NEW.revoked_at IS NOT NULL
                     AND OLD.revoked_at IS NULL)
  EXECUTE FUNCTION app.tg_designated_doctor_lost();

-- 5. Results entered in this mode ------------------------------------------------------------------
ALTER TABLE app.result_versions
  DROP CONSTRAINT result_versions_mode,
  ADD CONSTRAINT result_versions_mode CHECK (
    approval_mode = 'single' OR (approval_mode = 'two_step' AND two_people)
    OR (approval_mode = 'none' AND NOT two_people));

-- The standing opt-in a result was entered under, or null. One entered under an earlier
-- opt-in is older than this one: that had to end before this one was even asked for.
CREATE FUNCTION app.release_doctor(p_mode text, p_entered_at timestamptz) RETURNS uuid
  LANGUAGE sql
  STABLE
  SET search_path = pg_catalog
  AS $$
    SELECT d.id FROM app.designated_doctors d
     WHERE p_mode = 'none' AND d.tenant_id = (SELECT app.current_tenant_id())
       AND d.ended_at IS NULL AND d.opted_in_at <= p_entered_at
  $$;

CREATE OR REPLACE FUNCTION app.tg_result_stamp() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  NEW.entered_by := coalesce(app.current_user_id(), NEW.entered_by);
  NEW.entered_at := now();
  -- Held, so a change of the settings waits for this result, or this result for that.
  SELECT s.approval_mode, s.approval_mode = 'two_step' OR (s.two_people AND s.approval_mode <> 'none')
    INTO NEW.approval_mode, NEW.two_people
    FROM app.lab_approval_settings s WHERE s.tenant_id = NEW.tenant_id FOR SHARE;
  IF NOT FOUND THEN
    NEW.approval_mode := 'single';
    NEW.two_people := false;
  END IF;
  RETURN NEW;
END
$$;

-- release: waits for the Technician to release it, under the Doctor who opted in.
ALTER TABLE app.order_tests
  DROP CONSTRAINT order_tests_stage,
  ADD CONSTRAINT order_tests_stage CHECK (
    stage IN ('pending', 'check', 'approve', 'release', 'returned', 'released'));
DROP INDEX app.order_tests_waiting;
CREATE INDEX order_tests_waiting ON app.order_tests (tenant_id, stage, order_id)
  WHERE stage IN ('check', 'approve', 'release', 'returned');

CREATE OR REPLACE FUNCTION app.tg_order_test_stage() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_id uuid;
  v_mode text;
  v_entered timestamptz;
BEGIN
  SELECT r.id, r.approval_mode, r.entered_at INTO v_id, v_mode, v_entered
    FROM app.result_versions r
   WHERE r.tenant_id = NEW.tenant_id AND r.order_test_id = NEW.id
   ORDER BY r.version_no DESC LIMIT 1;
  NEW.stage := CASE
    WHEN v_id IS NULL THEN 'pending'
    WHEN EXISTS (SELECT 1 FROM app.result_approvals a
                  WHERE a.tenant_id = NEW.tenant_id AND a.result_version_id = v_id
                    AND a.step IN ('approve', 'release')) THEN 'released'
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

-- 6. Releasing --------------------------------------------------------------------------------------
-- approver_*: who released it. doctor_*: whose name and signature the report carries.
-- They have their own columns, so nothing can read this as the Doctor's approval.
ALTER TABLE app.result_approvals
  ADD COLUMN designated_doctor_id uuid,
  ADD COLUMN doctor_name text,
  ADD COLUMN doctor_title text,
  ADD COLUMN doctor_registration_number text,
  ADD COLUMN doctor_signature_file_id uuid,
  ADD CONSTRAINT result_approvals_doctor_fk FOREIGN KEY (tenant_id, designated_doctor_id)
    REFERENCES app.designated_doctors (tenant_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT result_approvals_doctor_signature_fk
    FOREIGN KEY (tenant_id, doctor_signature_file_id)
    REFERENCES app.files (tenant_id, id) ON DELETE RESTRICT,
  DROP CONSTRAINT result_approvals_step_name,
  DROP CONSTRAINT result_approvals_signed,
  ADD CONSTRAINT result_approvals_step_name CHECK (step IN ('check', 'approve', 'release')),
  ADD CONSTRAINT result_approvals_signed CHECK (
    step <> 'approve' OR (signature_file_id IS NOT NULL AND approver_title IS NOT NULL
                          AND approver_registration_number IS NOT NULL)),
  ADD CONSTRAINT result_approvals_doctor_signed CHECK (
    step <> 'release' OR num_nulls(designated_doctor_id, doctor_name, doctor_title,
                                   doctor_registration_number, doctor_signature_file_id) = 0);

CREATE OR REPLACE FUNCTION app.tg_result_approval_stamp() RETURNS trigger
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
  -- In any other step the rules refuse a Doctor.
  IF NEW.step = 'release' THEN
    -- Held, so withdrawing waits for this release, or this release for that. Then it is
    -- refused: without a standing opt-in there is nothing to stamp.
    PERFORM 1 FROM app.designated_doctors d
      WHERE d.tenant_id = NEW.tenant_id AND d.ended_at IS NULL FOR SHARE;
    SELECT d.id, coalesce(m.display_name, p.full_name), m.title, m.registration_number,
           m.signature_file_id
      INTO NEW.designated_doctor_id, NEW.doctor_name, NEW.doctor_title,
           NEW.doctor_registration_number, NEW.doctor_signature_file_id
      FROM app.result_versions r
      JOIN app.designated_doctors d ON d.tenant_id = r.tenant_id
       AND d.id = app.release_doctor(r.approval_mode, r.entered_at)
      JOIN app.memberships m ON m.tenant_id = d.tenant_id AND m.id = d.membership_id
      JOIN identity.lab_member_profiles() p ON p.user_id = m.user_id
     WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.result_version_id
       AND m.status = 'active';
  END IF;
  RETURN NEW;
END
$$;

-- As in 0033, and nothing but a release names a designated Doctor.
CREATE OR REPLACE FUNCTION app.tg_result_approval_rules() RETURNS trigger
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
  IF (app.current_user_id() IS NOT NULL OR current_user <> 'labflow_owner')
     AND NEW.step <> 'release' AND num_nonnulls(NEW.designated_doctor_id, NEW.doctor_name,
       NEW.doctor_title, NEW.doctor_registration_number, NEW.doctor_signature_file_id) > 0 THEN
    RAISE EXCEPTION 'only a release has a designated doctor' USING ERRCODE = '23514',
      CONSTRAINT = 'result_approvals_no_doctor';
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

-- Called by the triggers above, which run as whoever is at work.
REVOKE ALL ON FUNCTION app.release_doctor(text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.release_doctor(text, timestamptz) TO labflow_app;
REVOKE ALL ON FUNCTION app.tg_none_needs_doctor(), app.tg_designated_doctor_stamp(),
  app.tg_designated_doctor_asked(), app.tg_designated_doctor_ended(),
  app.tg_designated_doctor_lost() FROM PUBLIC;
