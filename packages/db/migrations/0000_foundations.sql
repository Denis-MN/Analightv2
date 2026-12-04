-- 0000 Foundations (P0-03). REQ-TEN-01, REQ-TEN-03, REQ-NFR-06, REQ-NFR-08.
-- Runs as labflow_owner. Schemas app, audit and platform already exist and are
-- owned by labflow_owner (provisioning, SEC-C-05). Forward only: never edit an
-- applied migration, add a new one.

-- 1. Schema access ------------------------------------------------------------
-- labflow_app may use app only. audit gets its grants with the audit log (P0-05).
-- platform holds migration bookkeeping and helpers the app never touches.
REVOKE ALL ON SCHEMA app, audit, platform FROM PUBLIC;
GRANT USAGE ON SCHEMA app TO labflow_app;

-- 2. Default privileges for everything labflow_owner creates ------------------
-- Functions are not executable by everyone. Each grant is explicit.
ALTER DEFAULT PRIVILEGES FOR ROLE labflow_owner REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
-- Tables in app: read, insert, update. No DELETE (soft lifecycle, doc 03 section 1)
-- and never TRUNCATE, which skips RLS. A table that needs DELETE grants it itself.
ALTER DEFAULT PRIVILEGES FOR ROLE labflow_owner IN SCHEMA app
  GRANT SELECT, INSERT, UPDATE ON TABLES TO labflow_app;
ALTER DEFAULT PRIVILEGES FOR ROLE labflow_owner IN SCHEMA app
  GRANT USAGE ON SEQUENCES TO labflow_app;

-- 3. Tenant context -----------------------------------------------------------
-- withTenant() sets these with set_config(..., true), so they last for one
-- transaction only (doc 05 section 2.4). Unset means NULL, and NULL matches no row.
CREATE FUNCTION app.current_tenant_id() RETURNS uuid
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT nullif(pg_catalog.current_setting('app.tenant_id', true), '')::uuid $$;

CREATE FUNCTION app.current_user_id() RETURNS uuid
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT nullif(pg_catalog.current_setting('app.user_id', true), '')::uuid $$;

GRANT EXECUTE ON FUNCTION app.current_tenant_id(), app.current_user_id() TO labflow_app;

-- tenant_id never changes once written (doc 03 section 3).
CREATE FUNCTION app.tg_tenant_id_immutable() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
    RAISE EXCEPTION 'tenant_id cannot change on %', TG_TABLE_NAME
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

-- 4. RLS template -------------------------------------------------------------
-- Every tenant table in app calls this right after CREATE TABLE:
--   SELECT platform.apply_tenant_rls('app.some_table');
-- The table itself must have tenant_id uuid NOT NULL REFERENCES app.tenants (id),
-- UNIQUE (tenant_id, id), and composite FKs to other tenant tables (ADR-006).
-- The schema guard (packages/db/src/guard) checks all of this in CI, so a table
-- that skips the template fails the build.
CREATE FUNCTION platform.apply_tenant_rls(target regclass) RETURNS void
  LANGUAGE plpgsql
  AS $$
BEGIN
  EXECUTE pg_catalog.format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', target);
  EXECUTE pg_catalog.format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', target);
  EXECUTE pg_catalog.format(
    'CREATE POLICY tenant_isolation ON %s'
    ' USING (tenant_id = (SELECT app.current_tenant_id()))'
    ' WITH CHECK (tenant_id = (SELECT app.current_tenant_id()))',
    target);
  EXECUTE pg_catalog.format(
    'CREATE TRIGGER tenant_id_immutable BEFORE UPDATE OF tenant_id ON %s'
    ' FOR EACH ROW EXECUTE FUNCTION app.tg_tenant_id_immutable()',
    target);
END
$$;

-- 5. Tenants, the root of every tenant row ------------------------------------
-- Minimal here. P0-08 adds settings, licence, region and status history.
CREATE TYPE app.tenant_status AS ENUM (
  'pending_review', 'active', 'suspended', 'restoring', 'deactivated', 'closed'
);

CREATE TABLE app.tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL,
  name text NOT NULL,
  status app.tenant_status NOT NULL DEFAULT 'pending_review',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tenants_slug_key UNIQUE (slug),
  CONSTRAINT tenants_slug_format CHECK (slug ~ '^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$'),
  CONSTRAINT tenants_name_present CHECK (length(btrim(name)) > 0)
);

-- A lab sees only its own row. The key column is id, not tenant_id.
ALTER TABLE app.tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON app.tenants
  USING (id = (SELECT app.current_tenant_id()))
  WITH CHECK (id = (SELECT app.current_tenant_id()));

-- The app reads its lab. Creating labs and changing status are platform
-- actions (P0-08, Phase 3), so the default insert and update grants are removed.
REVOKE INSERT, UPDATE ON app.tenants FROM labflow_app;
