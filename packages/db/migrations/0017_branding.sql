-- 0017 Branding (P1-02c). REQ-SET-02, REQ-LAB-12, D-24. Runs as labflow_owner.
-- Forward only.
--
-- What a lab puts on its reports and invoices. The logo is a file of the lab. A
-- new logo is a new file, and the old one stays: papers already issued carry it.
CREATE TABLE app.lab_branding_settings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  logo_file_id uuid,
  report_header text,
  report_footer text,
  invoice_footer text,
  version integer NOT NULL DEFAULT 1,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT lab_branding_settings_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT lab_branding_settings_one_per_lab UNIQUE (tenant_id),
  CONSTRAINT lab_branding_settings_logo FOREIGN KEY (tenant_id, logo_file_id)
    REFERENCES app.files (tenant_id, id) ON DELETE RESTRICT,
  -- Plain text (REQ-LAB-12). A new line is the only control character.
  CONSTRAINT lab_branding_settings_header CHECK (
    report_header ~ '^[^\x01-\x1f\x7f]+(\n[^\x01-\x1f\x7f]+)?$' AND length(report_header) <= 200),
  CONSTRAINT lab_branding_settings_report_footer CHECK (
    report_footer ~ '^[^\x01-\x09\x0b-\x1f\x7f]+$' AND length(report_footer) BETWEEN 1 AND 300),
  CONSTRAINT lab_branding_settings_invoice_footer CHECK (
    invoice_footer ~ '^[^\x01-\x09\x0b-\x1f\x7f]+$' AND length(invoice_footer) BETWEEN 1 AND 300)
);
SELECT platform.apply_tenant_rls('app.lab_branding_settings');

-- Only a logo can be the logo: never a report, or somebody's signature. It runs
-- after the row is written, so the lab rules answer first.
CREATE FUNCTION app.tg_branding_logo() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.files f
                  WHERE f.tenant_id = NEW.tenant_id AND f.id = NEW.logo_file_id
                    AND f.kind = 'logo') THEN
    RAISE EXCEPTION 'not a logo of this lab' USING ERRCODE = '23514',
      CONSTRAINT = 'lab_branding_settings_logo_kind';
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION app.tg_branding_logo() FROM PUBLIC;
CREATE TRIGGER branding_logo AFTER INSERT OR UPDATE OF logo_file_id ON app.lab_branding_settings
  FOR EACH ROW WHEN (NEW.logo_file_id IS NOT NULL) EXECUTE FUNCTION app.tg_branding_logo();
