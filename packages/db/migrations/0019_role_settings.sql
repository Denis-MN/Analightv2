-- 0019 Role settings (P1-03b). REQ-ACC-02, REQ-ACC-22, REQ-LAB-12, D-83.
-- Runs as labflow_owner. Forward only.
--
-- What a lab calls Lab Manager and Doctor, and whether it uses Lab Manager at
-- all. Names are for display. What a role may do is in code (roles.ts), and
-- audit events keep the role's own key.
CREATE TABLE app.lab_role_settings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  lab_manager_on boolean NOT NULL DEFAULT true,
  -- null: the usual name.
  lab_manager_name text,
  doctor_name text,
  version integer NOT NULL DEFAULT 1,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT lab_role_settings_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT lab_role_settings_one_per_lab UNIQUE (tenant_id),
  CONSTRAINT lab_role_settings_names CHECK (
    (lab_manager_name IS NULL
      OR (length(lab_manager_name) BETWEEN 2 AND 30 AND lab_manager_name !~ '[[:cntrl:]]'))
    AND (doctor_name IS NULL
      OR (length(doctor_name) BETWEEN 2 AND 30 AND doctor_name !~ '[[:cntrl:]]'))
    AND lower(coalesce(lab_manager_name, 'Lab Manager')) <> lower(coalesce(doctor_name, 'Doctor')))
);
SELECT platform.apply_tenant_rls('app.lab_role_settings');

-- Nobody holds Lab Manager in a lab that has it off. Both sides lock the lab's
-- own row first, so a role given while the switch is turned can't slip past:
-- the second one waits, then sees what the first did. Giving the role takes a
-- shared lock, so two people can be given it at once.
CREATE FUNCTION app.tg_lab_manager_off() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  PERFORM 1 FROM app.tenants t WHERE t.id = NEW.tenant_id FOR NO KEY UPDATE;
  -- Suspended members count: they come back with the roles they had.
  IF EXISTS (SELECT 1 FROM app.membership_roles r
               JOIN app.memberships m ON m.tenant_id = r.tenant_id AND m.id = r.membership_id
              WHERE r.tenant_id = NEW.tenant_id AND r.role = 'lab_manager'
                AND r.revoked_at IS NULL AND m.status <> 'removed') THEN
    RAISE EXCEPTION 'members still hold lab_manager' USING ERRCODE = '23514',
      CONSTRAINT = 'lab_role_settings_in_use';
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION app.tg_lab_manager_off() FROM PUBLIC;
CREATE TRIGGER lab_manager_off AFTER INSERT OR UPDATE ON app.lab_role_settings
  FOR EACH ROW WHEN (NOT NEW.lab_manager_on) EXECUTE FUNCTION app.tg_lab_manager_off();

CREATE FUNCTION app.tg_role_is_on() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  PERFORM 1 FROM app.tenants t WHERE t.id = NEW.tenant_id FOR SHARE;
  IF EXISTS (SELECT 1 FROM app.lab_role_settings s
              WHERE s.tenant_id = NEW.tenant_id AND NOT s.lab_manager_on) THEN
    RAISE EXCEPTION 'lab_manager is off in this lab' USING ERRCODE = '23514',
      CONSTRAINT = 'membership_roles_off';
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION app.tg_role_is_on() FROM PUBLIC;
CREATE TRIGGER role_is_on AFTER INSERT ON app.membership_roles
  FOR EACH ROW WHEN (NEW.role = 'lab_manager') EXECUTE FUNCTION app.tg_role_is_on();
