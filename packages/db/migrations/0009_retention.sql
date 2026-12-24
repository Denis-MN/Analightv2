-- 0009 Retention (P0-10b). D-88 (approved by the PO, 24 December 2026), SEC-B-41,
-- REQ-CMP-04, architecture/23 section 6. Runs as labflow_owner. Forward only.
--
-- The hourly tidy now also deletes finished outbox rows after 7 days, and
-- sessions and one-time tokens 30 days after they ended. Same functions, same
-- rights. The ages are in here, so no caller can shorten one.
--
-- Sign-in events (2 years) are a hash chain and can't be deleted row by row.
-- They come with the closed-lab purge in P3-08 (architecture/23 section 7).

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
  PERFORM set_config('app.tenant_id', '', true);
  RETURN total + n;
END
$$;

CREATE OR REPLACE FUNCTION jobs.tidy_identity() RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
DECLARE
  n integer;
  total integer := 0;
BEGIN
  UPDATE identity.email_outbox SET sealed = NULL, processed_at = now(), outcome = 'expired'
   WHERE processed_at IS NULL AND expires_at <= now();
  GET DIAGNOSTICS n = ROW_COUNT;
  total := total + n;
  DELETE FROM identity.email_outbox WHERE processed_at < now() - interval '7 days';
  GET DIAGNOSTICS n = ROW_COUNT;
  total := total + n;
  DELETE FROM identity.captcha_spent WHERE expires_at < now() - interval '1 minute';
  GET DIAGNOSTICS n = ROW_COUNT;
  total := total + n;
  DELETE FROM identity.throttle WHERE updated_at < now() - interval '7 days';
  GET DIAGNOSTICS n = ROW_COUNT;
  total := total + n;
  -- least() skips NULL: the end is the sign out or the expiry, whichever came first.
  DELETE FROM identity.sessions
   WHERE least(revoked_at, expires_at) < now() - interval '30 days';
  GET DIAGNOSTICS n = ROW_COUNT;
  total := total + n;
  DELETE FROM identity.one_time_tokens
   WHERE least(used_at, expires_at) < now() - interval '30 days';
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN total + n;
END
$$;
