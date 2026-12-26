-- 0010 Email change (P1-01a). REQ-ACC-08, REQ-ACC-19, SEC-B-01, SEC-B-32,
-- security/15 C5, architecture/14 SEC-B-01 change 2. Runs as labflow_owner.
-- Forward only.
--
-- A person changes their own email. The new address gets a link to confirm it
-- (24 hours). The old address gets a link to cancel (7 days), which works
-- before and after the change took effect. Both ages are in here, so no caller
-- can change one.
--
-- one_time_tokens can't hold this: its links live 72 hours at most, and one
-- change needs two links and both addresses.

-- 1. The changes a person asked for ---------------------------------------------------
-- id gives the order. Only the newest change of a person can be confirmed.
-- Cancelling one also cancels every later one, so a thief who moved the account
-- twice loses it with one click from the first address.
CREATE TABLE identity.email_changes (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES identity.users (id),
  old_email text NOT NULL,
  new_email text NOT NULL,
  confirm_hash identity.digest NOT NULL,
  cancel_hash identity.digest NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  confirm_until timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  cancel_until timestamptz NOT NULL DEFAULT now() + interval '7 days',
  confirmed_at timestamptz,
  cancelled_at timestamptz,
  CONSTRAINT email_changes_confirm_key UNIQUE (confirm_hash),
  CONSTRAINT email_changes_cancel_key UNIQUE (cancel_hash),
  CONSTRAINT email_changes_differs CHECK (old_email <> new_email),
  CONSTRAINT email_changes_old_format CHECK (old_email = lower(old_email)),
  CONSTRAINT email_changes_new_format CHECK (
    new_email = lower(new_email) AND length(new_email) BETWEEN 3 AND 254
    AND new_email ~ '^[^@\s]+@[^@\s]+$'),
  CONSTRAINT email_changes_lifetime CHECK (
    confirm_until <= requested_at + interval '24 hours'
    AND cancel_until <= requested_at + interval '7 days')
);
CREATE INDEX email_changes_user ON identity.email_changes (user_id, id);
CREATE INDEX email_changes_old_email ON identity.email_changes (old_email)
  WHERE confirmed_at IS NOT NULL AND cancelled_at IS NULL;

-- 2. Functions labflow_app may call (added to IDENTITY_FUNCTIONS) -----------------------
-- Same rules as 0003: SECURITY DEFINER, search_path pinned, names qualified,
-- EXECUTE for labflow_app only.

-- True while another person could still take this address back by cancelling.
-- Without this, someone could sign up with it and block the cancel link.
CREATE FUNCTION identity.email_held(p_email text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
  SELECT EXISTS (
    SELECT 1 FROM identity.email_changes c
     WHERE c.old_email = lower(p_email) AND c.confirmed_at IS NOT NULL
       AND c.cancelled_at IS NULL AND c.cancel_until > now())
$$;

-- Records a change. available is false when the address has an account or is
-- held: the caller then sends that address other words and answers the same
-- (SEC-B-32). The row is written either way, so the cancel link always works.
-- Nothing when the user is unknown, disabled, or already has this address.
CREATE FUNCTION identity.email_change_start(
  p_user uuid, p_new_email text, p_confirm_hash text, p_cancel_hash text)
  RETURNS TABLE (old_email text, available boolean)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_old text;
BEGIN
  SELECT u.email INTO v_old FROM identity.users u
   WHERE u.id = p_user AND u.status = 'active' FOR UPDATE;
  IF v_old IS NULL OR v_old = lower(p_new_email) THEN
    RETURN;
  END IF;
  INSERT INTO identity.email_changes (user_id, old_email, new_email, confirm_hash, cancel_hash)
    VALUES (p_user, v_old, lower(p_new_email), p_confirm_hash, p_cancel_hash);
  old_email := v_old;
  available := NOT EXISTS (SELECT 1 FROM identity.users u WHERE u.email = lower(p_new_email))
    AND NOT EXISTS (
      SELECT 1 FROM identity.email_changes c
       WHERE c.old_email = lower(p_new_email) AND c.user_id <> p_user
         AND c.confirmed_at IS NOT NULL AND c.cancelled_at IS NULL AND c.cancel_until > now());
  RETURN NEXT;
END
$$;

-- The new address a live link would set, for this person only, without
-- spending the link. Nothing when the address was taken in the meantime.
CREATE FUNCTION identity.email_change_peek(p_user uuid, p_confirm_hash text) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
  SELECT c.new_email FROM identity.email_changes c
   WHERE c.confirm_hash = p_confirm_hash AND c.user_id = p_user
     AND c.confirmed_at IS NULL AND c.cancelled_at IS NULL AND c.confirm_until > now()
     AND NOT EXISTS (SELECT 1 FROM identity.email_changes n
                      WHERE n.user_id = c.user_id AND n.id > c.id)
     AND NOT EXISTS (SELECT 1 FROM identity.users u WHERE u.email = c.new_email)
     AND NOT EXISTS (
       SELECT 1 FROM identity.email_changes h
        WHERE h.old_email = c.new_email AND h.user_id <> c.user_id
          AND h.confirmed_at IS NOT NULL AND h.cancelled_at IS NULL AND h.cancel_until > now())
$$;

-- Makes the change. Returns the old address, or NULL when it can't be made.
-- Open reset and confirm links went to the old address, so they end here.
CREATE FUNCTION identity.email_change_confirm(p_user uuid, p_confirm_hash text) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_old text;
  v_new text;
BEGIN
  SELECT u.email INTO v_old FROM identity.users u
   WHERE u.id = p_user AND u.status = 'active' FOR UPDATE;
  v_new := identity.email_change_peek(p_user, p_confirm_hash);
  IF v_old IS NULL OR v_new IS NULL THEN
    RETURN NULL;
  END IF;
  BEGIN
    UPDATE identity.users SET email = v_new, email_verified_at = now() WHERE id = p_user;
  EXCEPTION WHEN unique_violation THEN
    RETURN NULL;
  END;
  UPDATE identity.email_changes SET confirmed_at = now() WHERE confirm_hash = p_confirm_hash;
  UPDATE identity.one_time_tokens SET used_at = now()
   WHERE user_id = p_user AND used_at IS NULL;
  RETURN v_old;
END
$$;

-- Whose account a live cancel link belongs to, and the address it goes back to.
CREATE FUNCTION identity.email_change_cancel_peek(p_cancel_hash text)
  RETURNS TABLE (user_id uuid, old_email text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
  SELECT c.user_id, c.old_email FROM identity.email_changes c
   WHERE c.cancel_hash = p_cancel_hash AND c.cancelled_at IS NULL AND c.cancel_until > now()
$$;

-- Cancels this change and every later one, puts the old address back, and ends
-- every session and open link of the person. True once per link.
CREATE FUNCTION identity.email_change_cancel(p_cancel_hash text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
DECLARE
  c identity.email_changes;
  v_user uuid;
BEGIN
  -- The person's row first, as in the functions above, so two calls can't deadlock.
  SELECT p.user_id INTO v_user FROM identity.email_change_cancel_peek(p_cancel_hash) p;
  PERFORM 1 FROM identity.users u WHERE u.id = v_user FOR UPDATE;
  SELECT x.* INTO c FROM identity.email_changes x
   WHERE x.cancel_hash = p_cancel_hash AND x.cancelled_at IS NULL AND x.cancel_until > now();
  IF c.id IS NULL THEN
    RETURN false;
  END IF;
  UPDATE identity.email_changes x SET cancelled_at = now()
   WHERE x.user_id = c.user_id AND x.id >= c.id AND x.cancelled_at IS NULL;
  UPDATE identity.users u SET email = c.old_email
   WHERE u.id = c.user_id AND u.email <> c.old_email;
  UPDATE identity.one_time_tokens t SET used_at = now()
   WHERE t.user_id = c.user_id AND t.used_at IS NULL;
  PERFORM identity.sessions_revoke_user(c.user_id, NULL, 'email_change_cancelled');
  RETURN true;
END
$$;

REVOKE ALL ON FUNCTION identity.email_held(text),
  identity.email_change_start(uuid, text, text, text),
  identity.email_change_peek(uuid, text), identity.email_change_confirm(uuid, text),
  identity.email_change_cancel_peek(text), identity.email_change_cancel(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.email_held(text),
  identity.email_change_start(uuid, text, text, text),
  identity.email_change_peek(uuid, text), identity.email_change_confirm(uuid, text),
  identity.email_change_cancel_peek(text), identity.email_change_cancel(text) TO labflow_app;

-- 3. Retention ---------------------------------------------------------------------------
-- These rows are links too, so they follow the one-time token rule of D-88:
-- deleted 30 days after they ended. Everything else is as in 0009.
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
  total := total + n;
  DELETE FROM identity.email_changes
   WHERE least(cancelled_at, cancel_until) < now() - interval '30 days';
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN total + n;
END
$$;
