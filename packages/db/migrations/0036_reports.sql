-- 0036 Reports (P1-11b). REQ-REP-01 to 07, REQ-LAB-09, REQ-LAB-10, D-02, D-40, D-119,
-- ADR-011, security/48, security/49. Runs as labflow_owner. Forward only.
--
-- One report for a visit, with one number. Each approval or release gives it a new
-- version. The database writes what the version says from the results that went out,
-- whatever it is told. The worker makes the PDF from that and adds the file once.
-- Nothing else about a version ever changes.

CREATE TABLE app.reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  visit_id uuid NOT NULL,
  report_number text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT reports_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT reports_number_key UNIQUE (tenant_id, report_number),
  CONSTRAINT reports_one_per_visit UNIQUE (tenant_id, visit_id),
  CONSTRAINT reports_visit_fk FOREIGN KEY (tenant_id, visit_id)
    REFERENCES app.visits (tenant_id, id) ON DELETE RESTRICT
);
SELECT platform.apply_tenant_rls('app.reports');
REVOKE UPDATE ON app.reports FROM labflow_app;

CREATE TABLE app.report_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  report_id uuid NOT NULL,
  version_no integer NOT NULL,
  -- Some tests of the visit were still to come (D-119).
  interim boolean NOT NULL,
  -- It prints a result that replaced one in an earlier version (REQ-LAB-10).
  amended boolean NOT NULL,
  -- What it prints (REQ-REP-04). Written here, never by the API.
  snapshot jsonb NOT NULL,
  -- SHA-256 of the code in the QR. The code itself is nowhere in the database.
  check_hash text NOT NULL,
  issued_by uuid NOT NULL,
  issued_at timestamptz NOT NULL DEFAULT now(),
  -- null: the PDF is being made.
  file_id uuid,
  CONSTRAINT report_versions_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT report_versions_in_order UNIQUE (tenant_id, report_id, version_no),
  CONSTRAINT report_versions_check_hash_key UNIQUE (check_hash),
  CONSTRAINT report_versions_report_fk FOREIGN KEY (tenant_id, report_id)
    REFERENCES app.reports (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT report_versions_file_fk FOREIGN KEY (tenant_id, file_id)
    REFERENCES app.files (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT report_versions_check_hash CHECK (check_hash ~ '^[0-9a-f]{64}$')
);
SELECT platform.apply_tenant_rls('app.report_versions');
REVOKE UPDATE ON app.report_versions FROM labflow_app;
GRANT UPDATE (file_id) ON app.report_versions TO labflow_app;

-- 1. What a report says now ------------------------------------------------------------
-- Only the newest version of each test that has an approve or release step, with who
-- approved it as stored on that step (security/48). Never a pending or withdrawn
-- amendment. A test that waits is a name, never a value. null: nothing went out yet.
CREATE FUNCTION app.report_snapshot(p_visit_id uuid) RETURNS jsonb
  LANGUAGE sql
  STABLE
  SET search_path = pg_catalog
  AS $$
  WITH lab AS (
    SELECT * FROM app.tenants t WHERE t.id = (SELECT app.current_tenant_id())
  ), people AS (
    SELECT m.user_id, coalesce(m.display_name, p.full_name) AS name, m.title
      FROM app.memberships m
      JOIN identity.lab_member_profiles() p ON p.user_id = m.user_id
     WHERE m.tenant_id = (SELECT app.current_tenant_id())
  ), live AS (
    SELECT t.*, o.sort_order AS order_sort
      FROM app.orders o
      JOIN app.order_tests t ON t.tenant_id = o.tenant_id AND t.order_id = o.id
     WHERE o.visit_id = p_visit_id AND o.cancelled_at IS NULL
  ), printed AS (
    SELECT t.id, t.snapshot AS test, t.specimen, t.order_sort, t.sort_order AS test_sort,
           r.id AS version_id, r.version_no, r.kind, r.result_value, r.flag, r.range_used, r.note,
           r.amendment_reason, r.entered_by,
           a.step, a.approved_by, a.approver_name, a.approver_title,
           a.approver_registration_number, a.signature_file_id, a.doctor_name, a.doctor_title,
           a.doctor_registration_number, a.doctor_signature_file_id
      FROM live t
      JOIN LATERAL (
        SELECT v.id FROM app.result_versions v
          JOIN app.result_approvals w ON w.tenant_id = v.tenant_id AND w.result_version_id = v.id
           AND w.step IN ('approve', 'release')
         WHERE v.tenant_id = t.tenant_id AND v.order_test_id = t.id
         ORDER BY v.version_no DESC LIMIT 1) newest ON true
      JOIN app.result_versions r ON r.id = newest.id
      JOIN app.result_approvals a ON a.tenant_id = r.tenant_id AND a.result_version_id = r.id
       AND a.step IN ('approve', 'release')
  ), tests AS (
    SELECT jsonb_agg(jsonb_build_object(
             'name', p.test ->> 'name',
             'category', c.name,
             'specimen', p.specimen,
             'kind', p.kind,
             'value', p.result_value,
             'unit', p.test ->> 'unit',
             'range', p.range_used,
             'flag', p.flag,
             'explanation', p.test ->> 'explanation',
             'note', p.note,
             'reason', p.amendment_reason,
             -- The value the last report before this one had.
             'before', CASE WHEN p.amendment_reason IS NOT NULL THEN (
               SELECT v.result_value FROM app.result_versions v
                 JOIN app.result_approvals w ON w.tenant_id = v.tenant_id
                  AND w.result_version_id = v.id AND w.step IN ('approve', 'release')
                WHERE v.tenant_id = (SELECT app.current_tenant_id()) AND v.order_test_id = p.id
                  AND v.version_no < p.version_no
                ORDER BY v.version_no DESC LIMIT 1) END,
             -- Without a separate approval: the Technician who sent it out.
             'enteredBy', CASE p.step
               WHEN 'release' THEN jsonb_build_object(
                 'id', p.approved_by, 'name', p.approver_name, 'title', p.approver_title)
               ELSE jsonb_build_object(
                 'id', p.entered_by, 'name', coalesce(e.name, ''), 'title', e.title) END,
             'approvedBy', CASE p.step
               WHEN 'release' THEN jsonb_build_object(
                 'step', 'released', 'name', p.doctor_name, 'title', p.doctor_title,
                 'registrationNumber', p.doctor_registration_number,
                 'signatureFileId', p.doctor_signature_file_id, 'checkedBy', NULL)
               ELSE jsonb_build_object(
                 'step', 'approved', 'name', p.approver_name, 'title', p.approver_title,
                 'registrationNumber', p.approver_registration_number,
                 'signatureFileId', p.signature_file_id,
                 'checkedBy', (SELECT k.approver_name FROM app.result_approvals k
                                WHERE k.tenant_id = (SELECT app.current_tenant_id())
                                  AND k.result_version_id = p.version_id AND k.step = 'check')) END)
           ORDER BY c.sort_order, c.name, p.order_sort, p.test_sort, p.id) AS list
      FROM printed p
      JOIN app.catalog_items i ON i.tenant_id = (SELECT app.current_tenant_id())
       AND i.id = (SELECT t.catalog_item_id FROM app.order_tests t WHERE t.id = p.id)
      LEFT JOIN app.test_categories c ON c.tenant_id = i.tenant_id
       AND c.id = coalesce((p.test ->> 'categoryId')::uuid, i.category_id)
      LEFT JOIN people e ON e.user_id = p.entered_by
  )
  SELECT jsonb_build_object(
    'lab', jsonb_build_object(
      'name', lab.name, 'address', lab.address, 'city', lab.city, 'poBox', lab.po_box,
      'phone', lab.phone, 'email', lab.email, 'logoFileId', b.logo_file_id,
      'header', b.report_header, 'footer', b.report_footer,
      'labManager', coalesce((SELECT s.lab_manager_name FROM app.lab_role_settings s
                               WHERE s.tenant_id = lab.id), 'Lab Manager')),
    'patient', jsonb_build_object(
      'name', p.full_name, 'number', p.patient_number, 'sex', p.sex, 'phone', p.phone,
      'ageMonths', greatest(0, extract(year FROM q.age) * 12 + extract(month FROM q.age))::int,
      'ageEstimated', p.birth_estimated),
    'requestedBy', v.requested_by,
    'facility', v.facility,
    -- Ready to print, in the lab's own time.
    'collected', to_char(v.collected_at AT TIME ZONE lab.timezone, 'FMDD Mon YYYY, HH24:MI'),
    'reportDate', to_char(now() AT TIME ZONE lab.timezone, 'FMDD Mon YYYY'),
    'issued', to_char(now() AT TIME ZONE lab.timezone, 'FMDD Mon YYYY, HH24:MI'),
    'tests', tests.list,
    'waiting', coalesce((
      SELECT jsonb_agg(l.snapshot ->> 'name' ORDER BY l.order_sort, l.sort_order, l.id)
        FROM live l WHERE NOT EXISTS (SELECT 1 FROM printed x WHERE x.id = l.id)), '[]'))
    FROM app.visits v
    JOIN lab ON lab.id = v.tenant_id
    JOIN app.patients p ON p.tenant_id = v.tenant_id AND p.id = v.patient_id
    CROSS JOIN tests
    CROSS JOIN LATERAL (
      SELECT age((v.collected_at AT TIME ZONE lab.timezone)::date, p.birth_date) AS age) q
    LEFT JOIN app.lab_branding_settings b ON b.tenant_id = v.tenant_id
   WHERE v.id = p_visit_id AND tests.list IS NOT NULL
$$;

-- 2. Issuing ------------------------------------------------------------------------------
CREATE FUNCTION app.tg_report_version_stamp() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_visit uuid;
  v_before record;
BEGIN
  -- Nobody at work: only the owner, for the data migration (architecture/09).
  IF app.current_user_id() IS NULL AND current_user = 'labflow_owner' THEN RETURN NEW; END IF;
  NEW.issued_by := coalesce(app.current_user_id(), NEW.issued_by);
  NEW.issued_at := now();
  SELECT r.visit_id INTO v_visit FROM app.reports r
   WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.report_id;
  SELECT x.version_no, x.snapshot ->> 'issued' AS issued INTO v_before
    FROM app.report_versions x
   WHERE x.tenant_id = NEW.tenant_id AND x.report_id = NEW.report_id
   ORDER BY x.version_no DESC LIMIT 1;
  NEW.version_no := coalesce(v_before.version_no, 0) + 1;
  -- Nothing to print: the rules below refuse it.
  NEW.snapshot := coalesce(app.report_snapshot(v_visit), '{}');
  NEW.interim := jsonb_array_length(coalesce(NEW.snapshot -> 'waiting', '[]')) > 0;
  NEW.amended := v_before.version_no IS NOT NULL AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(coalesce(NEW.snapshot -> 'tests', '[]')) t
     WHERE t ->> 'reason' IS NOT NULL);
  NEW.snapshot := NEW.snapshot || jsonb_build_object('replaces',
    CASE WHEN v_before.version_no IS NOT NULL THEN jsonb_build_object(
      'version', v_before.version_no, 'issued', v_before.issued) END);
  RETURN NEW;
END
$$;
CREATE TRIGGER report_version_stamp BEFORE INSERT ON app.report_versions
  FOR EACH ROW EXECUTE FUNCTION app.tg_report_version_stamp();

CREATE FUNCTION app.tg_report_version_rules() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF app.current_user_id() IS NULL AND current_user = 'labflow_owner' THEN RETURN NULL; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (SELECT 1 FROM app.memberships m
                    WHERE m.tenant_id = NEW.tenant_id AND m.user_id = app.current_user_id()
                      AND m.status = 'active') THEN
      RAISE EXCEPTION 'only a member can issue a report' USING ERRCODE = '23514',
        CONSTRAINT = 'report_versions_member';
    END IF;
    -- D-02, REQ-REP-07.
    IF NOT EXISTS (SELECT 1 FROM app.tenants t
                    WHERE t.id = NEW.tenant_id AND t.status = 'active') THEN
      RAISE EXCEPTION 'this lab can not issue reports' USING ERRCODE = '23514',
        CONSTRAINT = 'report_versions_lab_active';
    END IF;
    IF NEW.snapshot -> 'tests' IS NULL OR NEW.file_id IS NOT NULL THEN
      RAISE EXCEPTION 'nothing to report yet' USING ERRCODE = '23514',
        CONSTRAINT = 'report_versions_empty';
    END IF;
    RETURN NULL;
  END IF;
  -- The worker, which is nobody, adds the PDF once.
  IF to_jsonb(NEW) - 'file_id' <> to_jsonb(OLD) - 'file_id' OR OLD.file_id IS NOT NULL
     OR NEW.file_id IS NULL OR app.current_user_id() IS NOT NULL OR NOT EXISTS (
       SELECT 1 FROM app.files f
        WHERE f.tenant_id = NEW.tenant_id AND f.id = NEW.file_id AND f.kind = 'report_pdf'
          AND f.uploaded_by IS NULL) THEN
    RAISE EXCEPTION 'an issued report never changes' USING ERRCODE = '23514',
      CONSTRAINT = 'report_versions_fixed';
  END IF;
  RETURN NULL;
END
$$;
-- AFTER, so row level security and the foreign keys speak first.
CREATE TRIGGER report_version_rules AFTER INSERT OR UPDATE ON app.report_versions
  FOR EACH ROW EXECUTE FUNCTION app.tg_report_version_rules();

-- 3. The public check (D-40, REQ-REP-06) -----------------------------------------------------
-- A code names one version of one lab, so the lab has to be found from it. This holds
-- pointers only. labflow_app can't read it, only ask the one question below.
CREATE TABLE identity.report_checks (
  check_hash text PRIMARY KEY,
  tenant_id uuid NOT NULL,
  report_version_id uuid NOT NULL
);

CREATE FUNCTION identity.tg_index_report_check() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
BEGIN
  INSERT INTO identity.report_checks (check_hash, tenant_id, report_version_id)
    VALUES (NEW.check_hash, NEW.tenant_id, NEW.id);
  RETURN NULL;
END
$$;
CREATE TRIGGER report_check_index AFTER INSERT ON app.report_versions
  FOR EACH ROW EXECUTE FUNCTION identity.tg_index_report_check();

-- Everything the page may show, and nothing else can come out. The lab is set for this
-- answer alone, and put back before it is given.
CREATE FUNCTION identity.report_check(p_check_hash text)
  RETURNS TABLE (lab_name text, lab_verified boolean, licence_number text, report_number text,
                 report_date text, status text, interim boolean)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_at identity.report_checks;
  v_lab constant text := coalesce(current_setting('app.tenant_id', true), '');
BEGIN
  SELECT * INTO v_at FROM identity.report_checks c WHERE c.check_hash = p_check_hash;
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM set_config('app.tenant_id', v_at.tenant_id::text, true);
  RETURN QUERY
    SELECT t.name,
           t.status = 'active' AND t.licence_verified_at IS NOT NULL
             AND NOT t.licence_review_required,
           t.licence_number, r.report_number,
           to_char(x.issued_at AT TIME ZONE t.timezone, 'YYYY-MM-DD'),
           -- D-124. A final report after an interim one changed no result, so it only replaces it.
           (SELECT CASE WHEN bool_or(y.amended) THEN 'amended'
                        WHEN count(*) > 0 THEN 'replaced' ELSE 'valid' END
              FROM app.report_versions y
             WHERE y.tenant_id = x.tenant_id AND y.report_id = x.report_id
               AND y.version_no > x.version_no),
           x.interim
      FROM app.report_versions x
      JOIN app.reports r ON r.tenant_id = x.tenant_id AND r.id = x.report_id
      JOIN app.tenants t ON t.id = x.tenant_id
     WHERE x.tenant_id = v_at.tenant_id AND x.id = v_at.report_version_id;
  PERFORM set_config('app.tenant_id', v_lab, true);
END
$$;

REVOKE ALL ON FUNCTION app.report_snapshot(uuid), app.tg_report_version_stamp(),
  app.tg_report_version_rules(), identity.tg_index_report_check(),
  identity.report_check(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.report_snapshot(uuid), identity.report_check(text) TO labflow_app;

-- 4. The queue --------------------------------------------------------------------------------
-- 6 retries. The wait doubles from half a minute, about half an hour in all.
SELECT pgboss.create_queue('reports', '{"policy": "standard", "retryLimit": 6, "retryDelay": 30,
  "retryBackoff": true, "expireInSeconds": 120, "retentionSeconds": 604800,
  "deleteAfterSeconds": 604800, "deadLetter": "dead"}');
