-- 0032 Erasing a misfiled request form (D-116, SEC-C-78). REQ-ORD-07, REQ-CMP-01. Runs
-- as labflow_owner. Forward only.
--
-- A photo of another patient's paper request may be erased, by a Lab Admin, with a
-- reason. It is off the visit at once. The hourly job upkeep.erase then deletes every
-- stored version of the picture and says so here. No row is ever deleted: who added it,
-- who erased it, when and why all stay. This is the only file that may ever be erased.
ALTER TABLE app.visit_request_forms
  ADD COLUMN erased_at timestamptz,
  ADD COLUMN erased_by uuid,
  ADD COLUMN erase_reason text,
  -- Set by the job, once no version of the picture is left.
  ADD COLUMN picture_deleted_at timestamptz,
  ADD CONSTRAINT visit_request_forms_erased CHECK (
    (erased_at IS NULL) = (erased_by IS NULL)
    AND (erased_at IS NULL) = (erase_reason IS NULL)
    AND (erased_at IS NULL OR ended_at IS NOT NULL)
    AND (picture_deleted_at IS NULL OR erased_at IS NOT NULL)),
  ADD CONSTRAINT visit_request_forms_erase_reason CHECK (
    length(erase_reason) BETWEEN 3 AND 200 AND erase_reason ~ '^[^\x01-\x1f\x7f]+$'),
  -- One picture, one visit. So erasing it can't touch another visit's form. Checked
  -- after the foreign keys, like the keys of 0028. Our own code never defers it.
  ADD CONSTRAINT visit_request_forms_file_once UNIQUE (tenant_id, file_id)
    DEFERRABLE INITIALLY IMMEDIATE;
CREATE INDEX visit_request_forms_to_erase ON app.visit_request_forms (tenant_id)
  WHERE erased_at IS NOT NULL AND picture_deleted_at IS NULL;

-- By column: the API can't even ask for more.
REVOKE UPDATE ON app.visit_request_forms FROM labflow_app;
GRANT UPDATE (ended_at, erased_at, erased_by, erase_reason, picture_deleted_at)
  ON app.visit_request_forms TO labflow_app;

-- 1. Only a request form can be the request form (security/44) ------------------------------
-- After the row is written, so the lab rules answer first, like the logo's (0017).
CREATE FUNCTION app.tg_request_form_kind() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.files f
                  WHERE f.tenant_id = NEW.tenant_id AND f.id = NEW.file_id
                    AND f.kind = 'request_form') THEN
    RAISE EXCEPTION 'not a request form of this lab' USING ERRCODE = '23514',
      CONSTRAINT = 'visit_request_forms_kind';
  END IF;
  IF NEW.erased_at IS NOT NULL THEN
    RAISE EXCEPTION 'a new form is not erased' USING ERRCODE = '23514',
      CONSTRAINT = 'visit_request_forms_step';
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER request_form_kind AFTER INSERT ON app.visit_request_forms
  FOR EACH ROW EXECUTE FUNCTION app.tg_request_form_kind();

-- 2. The steps, each taken once ----------------------------------------------------------------
--   * it comes off the visit;
--   * a person erases it. Who and when are set here, whatever was sent;
--   * the job, which is nobody, says the picture is gone.
DROP TRIGGER visit_request_form_ends ON app.visit_request_forms;
CREATE FUNCTION app.tg_request_form_step() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
DECLARE
  steps constant text[] :=
    ARRAY['ended_at', 'erased_at', 'erased_by', 'erase_reason', 'picture_deleted_at'];
  erases constant boolean := OLD.erased_at IS NULL AND NEW.erased_at IS NOT NULL;
  gone constant boolean := OLD.picture_deleted_at IS NULL AND NEW.picture_deleted_at IS NOT NULL;
BEGIN
  IF to_jsonb(NEW) = to_jsonb(OLD)
     OR to_jsonb(NEW) - steps <> to_jsonb(OLD) - steps
     OR (OLD.ended_at IS NOT NULL AND NEW.ended_at IS DISTINCT FROM OLD.ended_at)
     OR (NOT erases AND (NEW.erased_at, NEW.erased_by, NEW.erase_reason)
           IS DISTINCT FROM (OLD.erased_at, OLD.erased_by, OLD.erase_reason))
     OR (erases AND app.current_user_id() IS NULL)
     OR (OLD.picture_deleted_at IS NOT NULL
           AND NEW.picture_deleted_at IS DISTINCT FROM OLD.picture_deleted_at)
     OR (gone AND (OLD.erased_at IS NULL OR app.current_user_id() IS NOT NULL)) THEN
    RAISE EXCEPTION 'the request form can''t take this step' USING ERRCODE = '23514',
      CONSTRAINT = 'visit_request_forms_step';
  END IF;
  IF erases THEN
    NEW.erased_at := now();
    NEW.erased_by := app.current_user_id();
  END IF;
  IF gone THEN
    NEW.picture_deleted_at := now();
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER request_form_step BEFORE UPDATE ON app.visit_request_forms
  FOR EACH ROW EXECUTE FUNCTION app.tg_request_form_step();
REVOKE ALL ON FUNCTION app.tg_request_form_kind(), app.tg_request_form_step() FROM PUBLIC;

-- 3. The job ---------------------------------------------------------------------------------------
-- Every hour, like upkeep.tidy. Late by 3 hours is an alert.
INSERT INTO jobs.upkeep (topic, run_at, max_age, next_due)
  VALUES ('upkeep.erase', NULL, '3 hours', jobs.next_slot(NULL));
