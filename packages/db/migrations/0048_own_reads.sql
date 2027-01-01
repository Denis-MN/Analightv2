-- 0048 Nobody moves what someone else has read (security/72). REQ-CMP-12. Runs as
-- labflow_owner. Forward only. As in 0046, and a change of another person's row is refused.
CREATE OR REPLACE FUNCTION app.tg_notification_read() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.user_id := coalesce(app.current_user_id(), NEW.user_id);
  ELSIF OLD.user_id IS DISTINCT FROM coalesce(app.current_user_id(), OLD.user_id) THEN
    RAISE EXCEPTION 'only your own' USING ERRCODE = '23514',
      CONSTRAINT = 'notification_reads_own';
  END IF;
  NEW.seen_at := least(NEW.seen_at, now());
  IF TG_OP = 'UPDATE' THEN
    NEW.seen_at := greatest(NEW.seen_at, OLD.seen_at);
  END IF;
  RETURN NEW;
END
$$;
