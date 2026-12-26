-- 0020 Extra permissions (P1-03c). REQ-ACC-23, REQ-ACC-24, D-80, D-84, SEC-B-36.
-- Runs as labflow_owner. Forward only.
--
-- One more permission for one member, from a fixed list, with a reason and maybe
-- an end date. The API works out what a member may do on every request, so an
-- ended one stops working at once. The hourly tidy then marks it as ended, so
-- the audit log says so too.
CREATE TABLE app.membership_permission_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  membership_id uuid NOT NULL,
  permission text NOT NULL,
  reason text NOT NULL,
  granted_by uuid NOT NULL,
  granted_at timestamptz NOT NULL DEFAULT now(),
  -- null: no end. Otherwise midnight after the last day, in the lab's time zone.
  expires_at timestamptz,
  revoked_at timestamptz,
  -- null with revoked_at set: it reached its end date.
  revoked_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT membership_permission_grants_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT membership_permission_grants_membership_fk FOREIGN KEY (tenant_id, membership_id)
    REFERENCES app.memberships (tenant_id, id) ON DELETE RESTRICT,
  -- The same list as ADDON_PERMISSIONS in roles.ts. A change needs Security.
  CONSTRAINT membership_permission_grants_listed CHECK (permission IN (
    'bookings.manage', 'patients.create', 'patients.update', 'orders.create', 'catalog.manage',
    'billing.read', 'billing.adjust', 'billing.payments.record', 'providers.read',
    'analytics.financial', 'analytics.clinical')),
  CONSTRAINT membership_permission_grants_reason CHECK (
    length(reason) BETWEEN 3 AND 200 AND reason !~ '[[:cntrl:]]'),
  CONSTRAINT membership_permission_grants_end CHECK (expires_at > granted_at),
  CONSTRAINT membership_permission_grants_revoked CHECK (
    CASE WHEN revoked_at IS NULL THEN revoked_by IS NULL
         ELSE revoked_by IS NOT NULL OR (expires_at IS NOT NULL AND revoked_at = expires_at) END)
);
SELECT platform.apply_tenant_rls('app.membership_permission_grants');
CREATE UNIQUE INDEX membership_permission_grants_held
  ON app.membership_permission_grants (tenant_id, membership_id, permission)
  WHERE revoked_at IS NULL;

-- What was given, by whom, why and until when never changes. It can only end, once.
CREATE FUNCTION app.tg_permission_grant_change() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF OLD.revoked_at IS NOT NULL
     OR (NEW.id, NEW.membership_id, NEW.permission, NEW.reason, NEW.granted_by, NEW.granted_at,
         NEW.expires_at)
        IS DISTINCT FROM
        (OLD.id, OLD.membership_id, OLD.permission, OLD.reason, OLD.granted_by, OLD.granted_at,
         OLD.expires_at) THEN
    RAISE EXCEPTION 'an extra permission can only end, once' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.tg_permission_grant_change() FROM PUBLIC;
CREATE TRIGGER permission_grant_change BEFORE UPDATE ON app.membership_permission_grants
  FOR EACH ROW EXECUTE FUNCTION app.tg_permission_grant_change();

-- Results and money stay apart, whatever is given (REQ-ACC-23). The API says so
-- first (roles.ts, refusedAddon). This holds when a role and an extra permission
-- are given at the same moment. Checked at the end of the change, because one
-- change can swap roles and extra permissions together.
CREATE FUNCTION app.tg_permission_grant_rules() RETURNS trigger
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
  IF 'lab_admin' = ANY (held) THEN
    RETURN NULL;
  END IF;
  IF EXISTS (
    SELECT 1 FROM app.membership_permission_grants g
     WHERE g.tenant_id = NEW.tenant_id AND g.membership_id = NEW.membership_id
       AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now())
       AND CASE g.permission
             -- Built from result values (SEC-B-36): only for roles that read them.
             WHEN 'analytics.clinical' THEN
               NOT held && ARRAY['lab_manager', 'pathologist', 'lab_technician', 'auditor']
             -- D-84: a Lab Manager may, a Technician or Doctor never. Finance and
             -- Reception already do by role.
             WHEN 'billing.payments.record' THEN
               NOT held && ARRAY['finance_officer', 'receptionist']
               AND (NOT 'lab_manager' = ANY (held)
                    OR held && ARRAY['pathologist', 'lab_technician', 'auditor'])
             WHEN 'billing.adjust' THEN
               NOT 'finance_officer' = ANY (held)
               AND held && ARRAY['lab_manager', 'pathologist', 'lab_technician', 'auditor']
             ELSE false
           END) THEN
    RAISE EXCEPTION 'this extra permission can''t go with these roles' USING ERRCODE = '23514',
      CONSTRAINT = 'membership_permission_grants_mix';
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION app.tg_permission_grant_rules() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER permission_grant_given AFTER INSERT ON app.membership_permission_grants
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION app.tg_permission_grant_rules();
CREATE CONSTRAINT TRIGGER permission_grant_roles
  AFTER INSERT OR UPDATE OF revoked_at ON app.membership_roles
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION app.tg_permission_grant_rules();

-- The hourly tidy, as in 0009, now also marks extra permissions that ended.
CREATE OR REPLACE FUNCTION jobs.tidy_lab(p_tenant uuid) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
DECLARE
  n integer;
  total integer := 0;
BEGIN
  PERFORM set_config('app.tenant_id', p_tenant::text, true);
  DELETE FROM app.idempotency_keys
   WHERE tenant_id = p_tenant AND created_at < now() - interval '24 hours';
  GET DIAGNOSTICS n = ROW_COUNT;
  total := total + n;
  -- A row a job holds is waited for, then left if the job finished it.
  UPDATE app.outbox SET sealed = NULL, processed_at = now(), outcome = 'expired'
   WHERE tenant_id = p_tenant AND processed_at IS NULL AND expires_at <= now();
  GET DIAGNOSTICS n = ROW_COUNT;
  total := total + n;
  DELETE FROM app.outbox
   WHERE tenant_id = p_tenant AND processed_at < now() - interval '7 days';
  GET DIAGNOSTICS n = ROW_COUNT;
  total := total + n;
  UPDATE app.membership_permission_grants SET revoked_at = expires_at, updated_at = now()
   WHERE tenant_id = p_tenant AND revoked_at IS NULL AND expires_at <= now();
  GET DIAGNOSTICS n = ROW_COUNT;
  -- Seals the audit events of the ended ones now, while the lab is still set.
  -- At COMMIT there is none, and the whole tidy would fail.
  IF n > 0 THEN
    SET CONSTRAINTS audit.audit_seal IMMEDIATE;
  END IF;
  PERFORM set_config('app.tenant_id', '', true);
  RETURN total + n;
END
$$;
