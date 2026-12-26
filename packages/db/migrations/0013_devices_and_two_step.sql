-- 0013 Devices, two-step changes and review fixes (P1-01b). REQ-ACC-15 to 19,
-- SEC-C-57, SEC-C-60. Runs as labflow_owner. Forward only.
--
-- Same rules as 0003: SECURITY DEFINER, search_path pinned, names qualified,
-- EXECUTE for labflow_app only.

-- 1. A sign-in event can carry details (SEC-C-57) -----------------------------------------
-- Only for what we must be able to look up later, such as who was called what.
-- The hash covers details when there are any, so older events keep their hash.
ALTER TABLE identity.auth_events ADD COLUMN details jsonb;
CREATE OR REPLACE FUNCTION identity.auth_event_digest(
  prev text, e identity.auth_events, at_seq bigint)
  RETURNS text
  LANGUAGE sql STABLE
  SET search_path = pg_catalog
  AS $$
  SELECT encode(sha256(convert_to(prev || '|' || (jsonb_build_object(
    'seq', at_seq,
    'occurred_at', to_char(e.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'user_id', e.user_id,
    'event', e.event,
    'session_id', e.session_id,
    'request_id', e.request_id,
    'ip', e.ip::text,
    'user_agent', e.user_agent
  ) || CASE WHEN e.details IS NULL THEN '{}'::jsonb
            ELSE jsonb_build_object('details', e.details) END)::text, 'UTF8')), 'hex')
$$;

-- 2. A name or phone change writes its own event -------------------------------------------
-- In here, so the old name is read under the same lock that changes it. The
-- event holds both names, and only the fact that a phone changed.
DROP FUNCTION identity.profile_update(uuid, text, boolean, text);
CREATE FUNCTION identity.profile_update(
  p_user uuid, p_full_name text, p_set_phone boolean, p_phone text,
  p_session uuid, p_ip inet, p_user_agent text)
  RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
DECLARE
  old identity.users;
  now_ identity.users;
  v_details jsonb := '{}';
BEGIN
  SELECT u.* INTO old FROM identity.users u
   WHERE u.id = p_user AND u.status = 'active' FOR UPDATE;
  IF old.id IS NULL THEN
    RETURN false;
  END IF;
  UPDATE identity.users u
     SET full_name = coalesce(p_full_name, u.full_name),
         phone = CASE WHEN p_set_phone THEN p_phone ELSE u.phone END,
         updated_at = now()
   WHERE u.id = p_user
  RETURNING u.* INTO now_;
  IF now_.full_name <> old.full_name THEN
    v_details := jsonb_build_object('old_name', old.full_name, 'new_name', now_.full_name);
  END IF;
  IF now_.phone IS DISTINCT FROM old.phone THEN
    v_details := v_details || '{"phone_changed": true}';
  END IF;
  IF v_details <> '{}' THEN
    INSERT INTO identity.auth_events
        (user_id, event, session_id, ip, user_agent, details, seq, prev_hash, hash)
      VALUES (p_user, 'auth.profile_changed', p_session, p_ip, left(p_user_agent, 512), v_details,
              0, repeat('0', 64), repeat('0', 64));
  END IF;
  RETURN true;
END
$$;

-- 3. When two-step sign in was set up ---------------------------------------------------------
DROP FUNCTION identity.user_profile(uuid);
CREATE FUNCTION identity.user_profile(p_user uuid)
  RETURNS TABLE (email text, full_name text, status identity.user_status,
                 mfa_enabled boolean, email_verified boolean, codes_left integer, phone text,
                 mfa_enabled_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
  SELECT u.email, u.full_name, u.status, f.enabled_at IS NOT NULL,
         u.email_verified_at IS NOT NULL,
         (SELECT count(*)::int FROM identity.recovery_codes c
           WHERE c.user_id = u.id AND c.used_at IS NULL),
         u.phone, f.enabled_at
    FROM identity.users u LEFT JOIN identity.mfa_factors f ON f.user_id = u.id
   WHERE u.id = p_user
$$;

-- 4. Moving two-step sign in to a new phone (REQ-ACC-17) -----------------------------------------
-- The new secret waits beside the one in use. The old phone keeps working until
-- a code from the new one is accepted. An unfinished move ends after 15 minutes.
ALTER TABLE identity.mfa_factors
  ADD COLUMN pending_secret_enc text,
  ADD COLUMN pending_key_id text,
  ADD COLUMN pending_at timestamptz,
  ADD CONSTRAINT mfa_factors_pending CHECK (
    num_nulls(pending_secret_enc, pending_key_id, pending_at) IN (0, 3));

CREATE FUNCTION identity.mfa_move_begin(p_user uuid, p_secret_enc text, p_key_id text)
  RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
BEGIN
  UPDATE identity.mfa_factors
     SET pending_secret_enc = p_secret_enc, pending_key_id = p_key_id, pending_at = now()
   WHERE user_id = p_user AND enabled_at IS NOT NULL;
  RETURN FOUND;
END
$$;

CREATE FUNCTION identity.mfa_move_get(p_user uuid)
  RETURNS TABLE (secret_enc text, key_id text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
  SELECT f.pending_secret_enc, f.pending_key_id FROM identity.mfa_factors f
   WHERE f.user_id = p_user AND f.enabled_at IS NOT NULL
     AND f.pending_at > now() - interval '15 minutes'
$$;

-- p_secret_enc is the one the code was checked against. If another move started
-- since, it doesn't match and nothing changes. Every old backup code stops.
CREATE FUNCTION identity.mfa_move_finish(
  p_user uuid, p_secret_enc text, p_step bigint, p_code_hashes text[])
  RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF cardinality(p_code_hashes) IS DISTINCT FROM 8 THEN
    RAISE EXCEPTION 'eight backup codes expected' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE identity.mfa_factors
     SET secret_enc = pending_secret_enc, key_id = pending_key_id, last_step = p_step,
         enabled_at = now(), updated_at = now(),
         pending_secret_enc = NULL, pending_key_id = NULL, pending_at = NULL
   WHERE user_id = p_user AND enabled_at IS NOT NULL AND pending_secret_enc = p_secret_enc
     AND pending_at > now() - interval '15 minutes';
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  DELETE FROM identity.recovery_codes WHERE user_id = p_user;
  INSERT INTO identity.recovery_codes (user_id, code_hash)
    SELECT p_user, h::identity.digest FROM unnest(p_code_hashes) h;
  RETURN true;
END
$$;

-- 5. Turning two-step sign in off (REQ-ACC-15) -----------------------------------------------------
-- The API checks the person's roles. Platform owners are refused here, because
-- the API can't see that table. No session keeps the standing a code gave it.
CREATE FUNCTION identity.mfa_turn_off(p_user uuid) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM platform.owners o WHERE o.user_id = p_user) THEN
    RETURN false;
  END IF;
  DELETE FROM identity.mfa_factors WHERE user_id = p_user AND enabled_at IS NOT NULL;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  DELETE FROM identity.recovery_codes WHERE user_id = p_user;
  UPDATE identity.sessions SET aal = 1, mfa_verified_at = NULL WHERE user_id = p_user;
  RETURN true;
END
$$;

-- 6. The lab a device opened last ------------------------------------------------------------------
-- Only an id: the lab and person withTenant() set, never a caller's. No IP address in
-- the list any more: the screen doesn't show one.
ALTER TABLE identity.sessions ADD COLUMN last_lab_id uuid;
CREATE FUNCTION identity.session_opened_lab(p_session uuid) RETURNS void
  LANGUAGE sql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
  UPDATE identity.sessions s SET last_lab_id = app.current_tenant_id()
   WHERE s.id = p_session AND s.user_id = app.current_user_id()
     AND s.last_lab_id IS DISTINCT FROM app.current_tenant_id()
     AND EXISTS (SELECT 1 FROM identity.user_labs l
                  WHERE l.user_id = s.user_id AND l.tenant_id = app.current_tenant_id())
$$;

DROP FUNCTION identity.sessions_of_user(uuid);
CREATE FUNCTION identity.sessions_of_user(p_user uuid)
  RETURNS TABLE (session_id uuid, created_at timestamptz, last_activity_at timestamptz,
                 expires_at timestamptz, shared_computer boolean, user_agent text,
                 last_lab_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
  SELECT s.id, s.created_at, s.last_activity_at, s.expires_at, s.shared_computer,
         s.user_agent, s.last_lab_id
    FROM identity.sessions s
   WHERE s.user_id = p_user AND s.state <> 'revoked' AND s.expires_at > now()
   ORDER BY s.last_activity_at DESC
$$;

-- 7. Cancelling an email change says which addresses to tell (SEC-C-60) ---------------------------
-- As in 0010, but the answer is the new addresses that were cancelled. NULL when
-- the link does nothing.
DROP FUNCTION identity.email_change_cancel(text);
CREATE FUNCTION identity.email_change_cancel(p_cancel_hash text) RETURNS text[]
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
DECLARE
  c identity.email_changes;
  v_user uuid;
  v_told text[];
BEGIN
  -- The person's row first, as in 0010, so two calls can't deadlock.
  SELECT p.user_id INTO v_user FROM identity.email_change_cancel_peek(p_cancel_hash) p;
  PERFORM 1 FROM identity.users u WHERE u.id = v_user FOR UPDATE;
  SELECT x.* INTO c FROM identity.email_changes x
   WHERE x.cancel_hash = p_cancel_hash AND x.cancelled_at IS NULL AND x.cancel_until > now();
  IF c.id IS NULL THEN
    RETURN NULL;
  END IF;
  WITH ended AS (
    UPDATE identity.email_changes x SET cancelled_at = now()
     WHERE x.user_id = c.user_id AND x.id >= c.id AND x.cancelled_at IS NULL
    RETURNING x.new_email)
  SELECT coalesce(array_agg(DISTINCT e.new_email) FILTER (WHERE e.new_email <> c.old_email), '{}')
    INTO v_told FROM ended e;
  UPDATE identity.users u SET email = c.old_email
   WHERE u.id = c.user_id AND u.email <> c.old_email;
  UPDATE identity.one_time_tokens t SET used_at = now()
   WHERE t.user_id = c.user_id AND t.used_at IS NULL;
  PERFORM identity.sessions_revoke_user(c.user_id, NULL, 'email_change_cancelled');
  RETURN v_told;
END
$$;

REVOKE ALL ON FUNCTION identity.user_profile(uuid),
  identity.profile_update(uuid, text, boolean, text, uuid, inet, text),
  identity.mfa_move_begin(uuid, text, text), identity.mfa_move_get(uuid),
  identity.mfa_move_finish(uuid, text, bigint, text[]), identity.mfa_turn_off(uuid),
  identity.session_opened_lab(uuid), identity.sessions_of_user(uuid),
  identity.email_change_cancel(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.user_profile(uuid),
  identity.profile_update(uuid, text, boolean, text, uuid, inet, text),
  identity.mfa_move_begin(uuid, text, text), identity.mfa_move_get(uuid),
  identity.mfa_move_finish(uuid, text, bigint, text[]), identity.mfa_turn_off(uuid),
  identity.session_opened_lab(uuid), identity.sessions_of_user(uuid),
  identity.email_change_cancel(text) TO labflow_app;
