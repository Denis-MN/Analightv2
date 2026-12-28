-- 0029 Request forms (P1-08c). REQ-ORD-07, D-105, SEC-B-33, security/43. Runs as
-- labflow_owner. Forward only.
--
-- A photo of the paper request a patient brought, kept with the visit. Never on the
-- report. The picture is a file of the lab, made new by the picture service.
ALTER TYPE app.file_kind ADD VALUE 'request_form';

-- One at a time for each visit. Another one, or none, ends the one before. Neither the
-- row nor the file is ever deleted, and the audit log says who did it.
CREATE TABLE app.visit_request_forms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  visit_id uuid NOT NULL,
  file_id uuid NOT NULL,
  added_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- null: on the visit now.
  ended_at timestamptz,
  CONSTRAINT visit_request_forms_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT visit_request_forms_visit_fk FOREIGN KEY (tenant_id, visit_id)
    REFERENCES app.visits (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT visit_request_forms_file_fk FOREIGN KEY (tenant_id, file_id)
    REFERENCES app.files (tenant_id, id) ON DELETE RESTRICT
);
SELECT platform.apply_tenant_rls('app.visit_request_forms');
CREATE UNIQUE INDEX visit_request_forms_now
  ON app.visit_request_forms (tenant_id, visit_id) WHERE ended_at IS NULL;
CREATE TRIGGER visit_request_form_ends AFTER UPDATE ON app.visit_request_forms
  FOR EACH ROW EXECUTE FUNCTION app.tg_only_ends();
