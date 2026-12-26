-- 0024 "Edit catalogue prices" never goes to a Technician or Doctor (P1-04c).
-- D-109, SEC-C-73, REQ-ACC-23, REQ-ACC-24. Runs as labflow_owner. Forward only.
--
-- The rule of 0021 with one more line. The same answer as refusedAddon() in
-- roles.ts: a test compares the two for every mix of roles.
CREATE OR REPLACE FUNCTION app.addon_refused(held text[], permission text) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog
  AS $$
  SELECT CASE
    WHEN 'lab_admin' = ANY (held) THEN false
    -- What a role already allows is never refused.
    WHEN held && CASE permission
           WHEN 'bookings.manage' THEN ARRAY['lab_manager', 'pathologist', 'lab_technician', 'receptionist']
           WHEN 'patients.create' THEN ARRAY['lab_manager', 'pathologist', 'lab_technician', 'receptionist']
           WHEN 'patients.update' THEN ARRAY['lab_manager', 'lab_technician', 'receptionist']
           WHEN 'orders.create' THEN ARRAY['lab_manager', 'pathologist', 'lab_technician', 'receptionist']
           WHEN 'billing.read' THEN ARRAY['lab_manager', 'pathologist', 'lab_technician', 'finance_officer', 'receptionist', 'auditor']
           WHEN 'billing.adjust' THEN ARRAY['finance_officer']
           WHEN 'billing.payments.record' THEN ARRAY['finance_officer', 'receptionist']
           WHEN 'providers.read' THEN ARRAY['lab_manager', 'finance_officer', 'receptionist', 'auditor']
           WHEN 'analytics.financial' THEN ARRAY['finance_officer', 'auditor']
           WHEN 'analytics.clinical' THEN ARRAY['lab_manager', 'pathologist', 'lab_technician', 'auditor']
           ELSE ARRAY[]::text[]
         END THEN false
    -- Built from result values (SEC-B-36): only for roles that read them.
    WHEN permission = 'analytics.clinical' THEN
      NOT held && ARRAY['lab_manager', 'pathologist', 'lab_technician', 'auditor']
    -- An Auditor changes nothing.
    WHEN 'auditor' = ANY (held) THEN
      permission NOT IN ('billing.read', 'providers.read', 'analytics.financial')
    -- D-84: a Lab Manager may, a Technician or Doctor never.
    WHEN permission = 'billing.payments.record' THEN
      NOT 'lab_manager' = ANY (held) OR held && ARRAY['pathologist', 'lab_technician']
    -- D-109: a price is money too. Never for a Technician or Doctor.
    WHEN permission = 'catalog.manage' THEN
      NOT held && ARRAY['lab_manager', 'finance_officer', 'receptionist']
      OR held && ARRAY['pathologist', 'lab_technician']
    WHEN permission = 'billing.adjust' THEN
      held && ARRAY['lab_manager', 'pathologist', 'lab_technician']
    ELSE false
  END
$$;
