-- 0022 Patients and the lab's privacy notice (P1-05a). REQ-PAT-01 to 04, 06,
-- D-11, D-23, D-30, D-35, D-47, D-87, D-105. Runs as labflow_owner. Forward only.

-- 1. The privacy notice -----------------------------------------------------------------
-- What the lab tells patients. The lab adapts our template and publishes it. A
-- published version never changes, because patients keep the one they were given.
CREATE TABLE app.privacy_notices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  number integer NOT NULL,
  who_we_are text NOT NULL,
  what_we_collect text NOT NULL,
  who_sees text NOT NULL,
  -- The line that must stay: results go back to the provider who asked for the
  -- tests, and how to object (D-87). The lab can reword it, never leave it out.
  provider_line text NOT NULL,
  how_long text NOT NULL,
  your_rights text NOT NULL,
  -- Counts the saves of a draft.
  version integer NOT NULL DEFAULT 1,
  updated_by uuid NOT NULL,
  -- null: still a draft.
  published_at timestamptz,
  published_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT privacy_notices_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT privacy_notices_number_key UNIQUE (tenant_id, number),
  CONSTRAINT privacy_notices_number_positive CHECK (number > 0),
  CONSTRAINT privacy_notices_texts CHECK (
    length(who_we_are) BETWEEN 1 AND 2000 AND length(what_we_collect) BETWEEN 1 AND 2000
    AND length(who_sees) BETWEEN 1 AND 2000 AND length(provider_line) BETWEEN 20 AND 1000
    AND length(how_long) BETWEEN 1 AND 2000 AND length(your_rights) BETWEEN 1 AND 2000),
  CONSTRAINT privacy_notices_published CHECK ((published_at IS NULL) = (published_by IS NULL))
);
SELECT platform.apply_tenant_rls('app.privacy_notices');
CREATE UNIQUE INDEX privacy_notices_one_draft ON app.privacy_notices (tenant_id)
  WHERE published_at IS NULL;

CREATE FUNCTION app.tg_privacy_notice_fixed() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF OLD.published_at IS NOT NULL OR (NEW.id, NEW.number) IS DISTINCT FROM (OLD.id, OLD.number) THEN
    RAISE EXCEPTION 'a published notice never changes' USING ERRCODE = '23514',
      CONSTRAINT = 'privacy_notices_fixed';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER privacy_notice_fixed BEFORE UPDATE ON app.privacy_notices
  FOR EACH ROW EXECUTE FUNCTION app.tg_privacy_notice_fixed();

-- 2. Patients -----------------------------------------------------------------------------
-- A name as people type it: no case and no accents, so "zoe" finds "Zoë".
CREATE FUNCTION app.search_text(p text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  SET search_path = pg_catalog
  AS $$ SELECT lower(regexp_replace(normalize(p, NFKD), '[\u0300-\u036f]', '', 'g')) $$;

CREATE TABLE app.patients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  -- From app.next_document_number('patient'). Never changes.
  patient_number text NOT NULL,
  full_name text NOT NULL,
  -- Kept, because working it out for every row at every search is ten times slower.
  search_name text NOT NULL GENERATED ALWAYS AS (app.search_text(full_name)) STORED,
  -- Worked out from the age when the real date isn't known (D-47). The age then
  -- grows by itself, and is always shown as an estimate.
  birth_date date NOT NULL,
  birth_estimated boolean NOT NULL,
  sex text NOT NULL,
  -- International form, for example +254700000000.
  phone text NOT NULL,
  email text,
  residence text NOT NULL,
  kin_name text,
  kin_relation text,
  kin_phone text,
  -- Optional, only if the patient shows it (D-105). Never used to search or
  -- match, and never on a report.
  id_type text,
  id_number text,
  privacy_notice_id uuid NOT NULL,
  privacy_notice_given_at timestamptz NOT NULL DEFAULT now(),
  registered_by uuid NOT NULL,
  registered_at timestamptz NOT NULL DEFAULT now(),
  -- Patients are never deleted (REQ-PAT-06).
  deactivated_at timestamptz,
  deactivated_by uuid,
  deactivation_reason text,
  deactivation_note text,
  version integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT patients_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT patients_number_key UNIQUE (tenant_id, patient_number),
  CONSTRAINT patients_notice_fk FOREIGN KEY (tenant_id, privacy_notice_id)
    REFERENCES app.privacy_notices (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT patients_name CHECK (length(full_name) BETWEEN 1 AND 200),
  CONSTRAINT patients_birth CHECK (birth_date >= DATE '1880-01-01'),
  CONSTRAINT patients_sex CHECK (sex IN ('female', 'male', 'other')),
  CONSTRAINT patients_phone CHECK (phone ~ '^\+[1-9][0-9]{7,14}$'),
  CONSTRAINT patients_email CHECK (length(email) BETWEEN 3 AND 254),
  CONSTRAINT patients_residence CHECK (length(residence) BETWEEN 1 AND 200),
  CONSTRAINT patients_kin CHECK (
    CASE WHEN kin_name IS NULL THEN kin_relation IS NULL AND kin_phone IS NULL
         ELSE length(kin_name) BETWEEN 1 AND 200 AND kin_relation IS NOT NULL END),
  CONSTRAINT patients_kin_relation CHECK (
    kin_relation IN ('parent', 'spouse', 'child', 'sibling', 'guardian', 'other')),
  CONSTRAINT patients_kin_phone CHECK (kin_phone ~ '^\+[1-9][0-9]{7,14}$'),
  CONSTRAINT patients_id_type CHECK (
    id_type IN ('national_id', 'passport', 'birth_certificate', 'alien_number')),
  CONSTRAINT patients_id_number CHECK (
    (id_type IS NULL) = (id_number IS NULL) AND length(id_number) BETWEEN 1 AND 40),
  CONSTRAINT patients_deactivated CHECK (
    CASE WHEN deactivated_at IS NULL
         THEN deactivated_by IS NULL AND deactivation_reason IS NULL AND deactivation_note IS NULL
         ELSE deactivated_by IS NOT NULL AND deactivation_reason IS NOT NULL
              AND (deactivation_reason <> 'other' OR deactivation_note IS NOT NULL) END),
  CONSTRAINT patients_deactivation_reason CHECK (
    deactivation_reason IN ('duplicate', 'patient_request', 'mistake', 'other')),
  CONSTRAINT patients_deactivation_note CHECK (length(deactivation_note) BETWEEN 3 AND 200)
);
SELECT platform.apply_tenant_rls('app.patients');
CREATE INDEX patients_newest ON app.patients (tenant_id, registered_at DESC, id);
CREATE INDEX patients_phone_idx ON app.patients (tenant_id, phone);

CREATE FUNCTION app.tg_patient_rules() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_lab record;
BEGIN
  SELECT t.status, (now() AT TIME ZONE t.timezone)::date AS today INTO v_lab
    FROM app.tenants t WHERE t.id = NEW.tenant_id;
  IF TG_OP = 'INSERT' THEN
    -- No real patients before the licence is checked (D-30, SEC-B-03).
    IF v_lab.status <> 'active' THEN
      RAISE EXCEPTION 'the lab is not active' USING ERRCODE = '23514',
        CONSTRAINT = 'patients_lab_active';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM app.privacy_notices n
                    WHERE n.tenant_id = NEW.tenant_id AND n.id = NEW.privacy_notice_id
                      AND n.published_at IS NOT NULL) THEN
      RAISE EXCEPTION 'the notice is not published' USING ERRCODE = '23514',
        CONSTRAINT = 'patients_notice_published';
    END IF;
  ELSIF (NEW.id, NEW.patient_number, NEW.privacy_notice_id, NEW.privacy_notice_given_at,
         NEW.registered_by, NEW.registered_at)
        IS DISTINCT FROM
        (OLD.id, OLD.patient_number, OLD.privacy_notice_id, OLD.privacy_notice_given_at,
         OLD.registered_by, OLD.registered_at) THEN
    RAISE EXCEPTION 'how a patient was registered never changes' USING ERRCODE = '23514',
      CONSTRAINT = 'patients_registration_fixed';
  END IF;
  IF NEW.birth_date > v_lab.today THEN
    RAISE EXCEPTION 'born in the future' USING ERRCODE = '23514',
      CONSTRAINT = 'patients_birth_future';
  END IF;
  RETURN NULL;
END
$$;
-- AFTER, so row level security and the foreign keys speak first. The isolation
-- suite can then prove they work.
CREATE TRIGGER patient_rules AFTER INSERT OR UPDATE ON app.patients
  FOR EACH ROW EXECUTE FUNCTION app.tg_patient_rules();

REVOKE ALL ON FUNCTION app.tg_privacy_notice_fixed(), app.tg_patient_rules(),
  app.search_text(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.search_text(text) TO labflow_app;
