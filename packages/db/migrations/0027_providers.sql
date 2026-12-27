-- 0027 Providers (P1-07). REQ-PRV-01, REQ-PRV-02 (the usual provider), REQ-PAT-01.
-- Runs as labflow_owner. Forward only.
--
-- A provider pays for credit visits: an insurer, a hospital, a clinic or a
-- doctor. It is never deleted, only made inactive, with a reason.

CREATE TABLE app.providers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  name text NOT NULL,
  kind text NOT NULL,
  contact_name text,
  contact_phone text,
  -- Where invoices and statements go. A change is emailed to Lab Admins and
  -- Finance Officers by the API (security/17 section 4).
  billing_email text,
  address text,
  -- Sets the due date on each provider invoice (P1-13).
  terms_days integer NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- null: active.
  deactivated_at timestamptz,
  deactivated_by uuid,
  deactivation_reason text,
  version integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT providers_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT providers_name CHECK (length(name) BETWEEN 1 AND 200),
  CONSTRAINT providers_kind CHECK (kind IN ('insurance', 'hospital', 'clinic', 'doctor')),
  CONSTRAINT providers_contact_name CHECK (length(contact_name) BETWEEN 1 AND 200),
  CONSTRAINT providers_contact_phone CHECK (contact_phone ~ '^\+?[0-9 ]{7,20}$'),
  CONSTRAINT providers_billing_email CHECK (length(billing_email) BETWEEN 3 AND 254),
  CONSTRAINT providers_address CHECK (length(address) BETWEEN 1 AND 300),
  CONSTRAINT providers_terms CHECK (terms_days BETWEEN 1 AND 365),
  CONSTRAINT providers_deactivated CHECK (
    (deactivated_at IS NULL) = (deactivated_by IS NULL)
    AND (deactivated_at IS NULL) = (deactivation_reason IS NULL)),
  CONSTRAINT providers_deactivation_reason CHECK (length(deactivation_reason) BETWEEN 3 AND 200)
);
SELECT platform.apply_tenant_rls('app.providers');
-- The same name twice would send a bill to the wrong one. A hospital and a
-- doctor may share a name, because lists show the type next to it.
CREATE UNIQUE INDEX providers_name_key ON app.providers (tenant_id, kind, app.search_text(name));

-- Who usually pays for a patient. null: the patient, in cash. Only a default for
-- new visits (P1-08).
ALTER TABLE app.patients
  ADD COLUMN usual_provider_id uuid,
  -- The provider's own number for this patient. Never searched or matched.
  ADD COLUMN provider_member_number text,
  ADD CONSTRAINT patients_usual_provider_fk FOREIGN KEY (tenant_id, usual_provider_id)
    REFERENCES app.providers (tenant_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT patients_member_number CHECK (
    provider_member_number IS NULL
    OR (usual_provider_id IS NOT NULL AND length(provider_member_number) BETWEEN 1 AND 40));
CREATE INDEX patients_usual_provider ON app.patients (tenant_id, usual_provider_id)
  WHERE usual_provider_id IS NOT NULL;

CREATE FUNCTION app.tg_patient_provider() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  -- A provider that became inactive stays on the patients who have it.
  IF NEW.usual_provider_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.usual_provider_id IS DISTINCT FROM OLD.usual_provider_id)
     AND EXISTS (SELECT 1 FROM app.providers p
                  WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.usual_provider_id
                    AND p.deactivated_at IS NOT NULL) THEN
    RAISE EXCEPTION 'the provider is inactive' USING ERRCODE = '23514',
      CONSTRAINT = 'patients_provider_active';
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER patient_provider AFTER INSERT OR UPDATE ON app.patients
  FOR EACH ROW EXECUTE FUNCTION app.tg_patient_provider();
REVOKE ALL ON FUNCTION app.tg_patient_provider() FROM PUBLIC;
