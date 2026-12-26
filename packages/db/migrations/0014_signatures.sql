-- 0014 Own signature per lab (P1-01b). REQ-ACC-19, REQ-TEN-05, ADR-016.
-- Runs as labflow_owner. Forward only.
--
-- A membership points at the person's signature for that lab. A new picture is a
-- new file. The old file stays, because reports already released carry it.

ALTER TABLE app.memberships
  ADD COLUMN signature_file_id uuid,
  ADD CONSTRAINT memberships_signature_file FOREIGN KEY (tenant_id, signature_file_id)
    REFERENCES app.files (tenant_id, id) ON DELETE RESTRICT;

-- Only the person may add, replace or remove it: not a Lab Admin, and not a
-- mistake in the API. It must be a signature that same person uploaded.
-- The one exception is the owner with nobody at work, for the data migration
-- (architecture/09). The API and the worker never have that login.
-- It runs after the row is written, so the lab rules answer first.
CREATE FUNCTION app.tg_own_signature() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF current_user = 'labflow_owner' AND app.current_user_id() IS NULL THEN
    RETURN NULL;
  END IF;
  IF app.current_user_id() IS DISTINCT FROM NEW.user_id THEN
    RAISE EXCEPTION 'only the person can change their signature'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.signature_file_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM app.files f
     WHERE f.tenant_id = NEW.tenant_id AND f.id = NEW.signature_file_id
       AND f.kind = 'signature' AND f.uploaded_by = NEW.user_id) THEN
    RAISE EXCEPTION 'not a signature this person uploaded' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER memberships_signature_added AFTER INSERT ON app.memberships
  FOR EACH ROW WHEN (NEW.signature_file_id IS NOT NULL)
  EXECUTE FUNCTION app.tg_own_signature();
CREATE TRIGGER memberships_signature_changed AFTER UPDATE ON app.memberships
  FOR EACH ROW WHEN (NEW.signature_file_id IS DISTINCT FROM OLD.signature_file_id)
  EXECUTE FUNCTION app.tg_own_signature();
