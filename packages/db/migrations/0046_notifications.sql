-- 0046 Notifications (P1-15e). REQ-CMP-12. Runs as labflow_owner. Forward only.
--
-- A notification is not stored: it is worked out from what is here already, so it can never
-- disagree with the page it opens. Only how far each person has read is kept. One row for
-- each person and kind, and no text, so nothing about a patient can end up here.
CREATE TABLE app.notification_reads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  user_id uuid NOT NULL,
  kind text NOT NULL,
  -- What happened at this moment or before has been read.
  seen_at timestamptz NOT NULL,
  CONSTRAINT notification_reads_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT notification_reads_once UNIQUE (tenant_id, user_id, kind),
  CONSTRAINT notification_reads_kind CHECK (
    kind IN ('to_check', 'to_approve', 'sent_back', 'payment_details'))
);
SELECT platform.apply_tenant_rls('app.notification_reads');
REVOKE UPDATE ON app.notification_reads FROM labflow_app;
GRANT UPDATE (seen_at) ON app.notification_reads TO labflow_app;

-- Each person for themselves, never ahead of the clock, and never back to unread.
CREATE FUNCTION app.tg_notification_read() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF NEW.user_id IS DISTINCT FROM coalesce(app.current_user_id(), NEW.user_id) THEN
    RAISE EXCEPTION 'only your own' USING ERRCODE = '42501';
  END IF;
  NEW.seen_at := least(NEW.seen_at, now());
  IF TG_OP = 'UPDATE' THEN
    NEW.seen_at := greatest(NEW.seen_at, OLD.seen_at);
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER notification_read BEFORE INSERT OR UPDATE ON app.notification_reads
  FOR EACH ROW EXECUTE FUNCTION app.tg_notification_read();
REVOKE ALL ON FUNCTION app.tg_notification_read() FROM PUBLIC;
