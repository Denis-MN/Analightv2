-- 0026 Imports into the catalogue (P1-04d). REQ-CAT-06, D-110.
-- Runs as labflow_owner. Forward only.
--
-- One row for each import: who, when, the name of the file and how many tests.
-- The file itself is never kept. The row is also the one entry for the import in
-- the audit log. Every test and price it changed has its own, as always.
CREATE TABLE app.catalog_imports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  file_name text NOT NULL,
  added integer NOT NULL,
  updated integer NOT NULL,
  imported_by uuid NOT NULL,
  imported_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT catalog_imports_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT catalog_imports_file_name CHECK (length(file_name) BETWEEN 1 AND 120),
  CONSTRAINT catalog_imports_counts CHECK (
    added >= 0 AND updated >= 0 AND added + updated BETWEEN 1 AND 2000)
);
SELECT platform.apply_tenant_rls('app.catalog_imports');
-- What happened doesn't change.
REVOKE UPDATE ON app.catalog_imports FROM labflow_app;
