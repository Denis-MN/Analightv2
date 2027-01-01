-- 0049 An issued PDF can't be swapped (SEC-C-81). REQ-LAB-10, REQ-FIN-08. Runs as
-- labflow_owner. Forward only.
--
-- The key that stores PDFs could write a new object over an old one. The bucket keeps
-- every version, so each PDF records the version it was stored as, and every link asks for
-- that one. sha256 was recorded already. Like the rest of the row it never changes.
ALTER TABLE app.files
  ADD COLUMN storage_version text,
  ADD CONSTRAINT files_storage_version_format CHECK (storage_version ~ '^[A-Za-z0-9._-]{1,200}$'),
  -- "null" is what S3 calls an object from before versioning, and that one can be replaced.
  ADD CONSTRAINT files_storage_version_real CHECK (storage_version <> 'null'),
  -- For new rows only: a few test PDFs on laptops are older. Nothing is live yet.
  ADD CONSTRAINT files_pdf_version CHECK (
    kind NOT IN ('report_pdf', 'invoice_pdf') OR storage_version IS NOT NULL) NOT VALID;
