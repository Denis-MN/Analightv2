-- 0021 The rule for extra permissions as one function (P1-03d). REQ-ACC-23,
-- security/36: an Auditor gets nothing that writes, in the database too.
-- Runs as labflow_owner. Forward only.
--
-- The same answer as refusedAddon() in roles.ts. A test compares the two for
-- every mix of roles and every permission on the list.
CREATE FUNCTION app.addon_refused(held text[], permission text) RETURNS boolean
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
    WHEN permission = 'billing.adjust' THEN
      held && ARRAY['lab_manager', 'pathologist', 'lab_technician']
    ELSE false
  END
$$;
REVOKE ALL ON FUNCTION app.addon_refused(text[], text) FROM PUBLIC;
-- The trigger below runs as whoever makes the change. This reads no table.
GRANT EXECUTE ON FUNCTION app.addon_refused(text[], text) TO labflow_app;

-- As in 0020, with the rule moved out.
CREATE OR REPLACE FUNCTION app.tg_permission_grant_rules() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
DECLARE
  held text[];
BEGIN
  PERFORM 1 FROM app.memberships m
    WHERE m.tenant_id = NEW.tenant_id AND m.id = NEW.membership_id FOR NO KEY UPDATE;
  SELECT coalesce(array_agg(r.role::text), '{}') INTO held FROM app.membership_roles r
   WHERE r.tenant_id = NEW.tenant_id AND r.membership_id = NEW.membership_id
     AND r.revoked_at IS NULL;
  IF EXISTS (
    SELECT 1 FROM app.membership_permission_grants g
     WHERE g.tenant_id = NEW.tenant_id AND g.membership_id = NEW.membership_id
       AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now())
       AND app.addon_refused(held, g.permission)) THEN
    RAISE EXCEPTION 'this extra permission can''t go with these roles' USING ERRCODE = '23514',
      CONSTRAINT = 'membership_permission_grants_mix';
  END IF;
  RETURN NULL;
END
$$;
