-- 0005 Files (P0-09). REQ-TEN-05, REQ-SET-01, SEC-C-32.
-- Design: ADR-016, architecture/03 §2.5, 05 layer 8. Runs as labflow_owner.
-- Forward only.

-- 1. File records -----------------------------------------------------------------
-- One row per stored object. The bytes live in private object storage. The
-- key is made by the API, never taken from a caller. A row never changes: a
-- new version of a document is a new file.
CREATE TYPE app.file_kind AS ENUM (
  'report_pdf', 'invoice_pdf', 'signature', 'logo', 'licence_certificate', 'export'
);

CREATE TABLE app.files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  kind app.file_kind NOT NULL,
  storage_key text NOT NULL,
  mime_type text NOT NULL,
  size_bytes bigint NOT NULL,
  sha256 text NOT NULL,
  -- Null when the system made the file and no person asked for it.
  uploaded_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT files_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT files_storage_key_key UNIQUE (storage_key),
  -- The key sits under the row's own lab, so a row can't point at another lab's
  -- file even if the API is wrong (doc 05 layer 8).
  CONSTRAINT files_storage_key_in_lab CHECK (
    starts_with(storage_key, 'tenants/' || tenant_id::text || '/' || kind::text || '/')
    AND storage_key ~ '^tenants/[0-9a-f-]{36}/[a-z_]+/[0-9]{4}/[0-9]{2}/[0-9a-f-]{36}\.[a-z0-9]{2,5}$'),
  CONSTRAINT files_mime_format CHECK (mime_type ~ '^[a-z]+/[a-z0-9.+-]{1,80}$'),
  CONSTRAINT files_size CHECK (size_bytes > 0),
  CONSTRAINT files_sha256_format CHECK (sha256 ~ '^[0-9a-f]{64}$')
);
SELECT platform.apply_tenant_rls('app.files');
REVOKE UPDATE ON app.files FROM labflow_app;
CREATE INDEX files_tenant_kind ON app.files (tenant_id, kind, created_at DESC);

-- 2. Renaming a verified lab puts it back for review (SEC-C-32) ----------------------
-- Otherwise an approved lab could take the name of a well-known one (SEC-B-34).
CREATE OR REPLACE FUNCTION app.tg_tenant_licence_review() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF OLD.licence_verified_at IS NOT NULL
     AND (NEW.licence_number IS DISTINCT FROM OLD.licence_number
          OR NEW.name IS DISTINCT FROM OLD.name) THEN
    NEW.licence_review_required := true;
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER tenant_licence_review ON app.tenants;
CREATE TRIGGER tenant_licence_review BEFORE UPDATE OF licence_number, name ON app.tenants
  FOR EACH ROW EXECUTE FUNCTION app.tg_tenant_licence_review();
