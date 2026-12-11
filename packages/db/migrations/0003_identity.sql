-- 0003 Identity (P0-07). REQ-ACC-12 to ACC-15, ACC-18, NFR-07.
-- Design: architecture/21, approved in security/15. Runs as labflow_owner.
-- Forward only.
--
-- The identity schema holds user-level data: people, sessions, MFA, one-time
-- tokens, throttling and sign-in events. None of it belongs to a lab, so the
-- tenant RLS template doesn't apply. Instead labflow_app has NO grant on any
-- identity table. It reaches them only through the SECURITY DEFINER functions
-- below, each scoped to one job, called by withIdentity() in @labflow/db.
-- The schema guard pins the exact function list with signatures.
--
-- Secrets never reach this database in the clear. Session tokens, one-time
-- tokens, backup codes, captcha solutions and throttle keys arrive as hex
-- digests computed by the API. TOTP secrets arrive encrypted.

-- 1. Access ---------------------------------------------------------------------
REVOKE ALL ON SCHEMA identity FROM PUBLIC;
GRANT USAGE ON SCHEMA identity TO labflow_app;

CREATE DOMAIN identity.digest AS text CHECK (VALUE ~ '^[0-9a-f]{64}$');

CREATE TYPE identity.user_status AS ENUM ('active', 'disabled');
CREATE TYPE identity.session_state AS ENUM ('mfa_pending', 'active', 'locked', 'revoked');
CREATE TYPE identity.token_purpose AS ENUM (
  'verify_email', 'reset_password', 'setup_account', 'invitation'
);

-- 2. Users --------------------------------------------------------------------------
-- id is the login service's subject. Email is stored lower case.
CREATE TABLE identity.users (
  id uuid PRIMARY KEY,
  email text NOT NULL,
  full_name text NOT NULL,
  phone text,
  status identity.user_status NOT NULL DEFAULT 'active',
  email_verified_at timestamptz,
  last_login_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT users_email_key UNIQUE (email),
  CONSTRAINT users_email_format CHECK (
    email = lower(email) AND length(email) BETWEEN 3 AND 254 AND email ~ '^[^@\s]+@[^@\s]+$'),
  CONSTRAINT users_name_present CHECK (length(btrim(full_name)) BETWEEN 1 AND 200),
  CONSTRAINT users_phone_format CHECK (phone IS NULL OR phone ~ '^\+?[0-9 ]{7,20}$')
);

-- 3. Sessions -----------------------------------------------------------------------
-- The browser holds a random value. Only its SHA-256 is here. previous_hash is
-- the value before the last rotation, accepted for a short grace period.
CREATE TABLE identity.sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES identity.users (id),
  token_hash identity.digest NOT NULL,
  previous_hash identity.digest,
  rotated_at timestamptz NOT NULL DEFAULT now(),
  state identity.session_state NOT NULL,
  aal smallint NOT NULL DEFAULT 1,
  mfa_verified_at timestamptz,
  shared_computer boolean NOT NULL DEFAULT false,
  failed_mfa smallint NOT NULL DEFAULT 0,
  failed_unlocks smallint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  last_activity_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  revoked_reason text,
  user_agent text,
  ip inet,
  CONSTRAINT sessions_token_key UNIQUE (token_hash),
  CONSTRAINT sessions_previous_key UNIQUE (previous_hash),
  CONSTRAINT sessions_aal CHECK (aal IN (1, 2)),
  CONSTRAINT sessions_mfa_aal CHECK ((aal = 2) = (mfa_verified_at IS NOT NULL)),
  CONSTRAINT sessions_revoked
    CHECK ((state = 'revoked') = (revoked_at IS NOT NULL)
           AND (revoked_at IS NULL) = (revoked_reason IS NULL)),
  CONSTRAINT sessions_reason_format CHECK (revoked_reason ~ '^[a-z_]{1,32}$'),
  CONSTRAINT sessions_user_agent_length CHECK (length(user_agent) <= 512),
  CONSTRAINT sessions_lifetime CHECK (expires_at > created_at)
);
CREATE INDEX sessions_user ON identity.sessions (user_id) WHERE state <> 'revoked';

-- 4. MFA (TOTP run by the API, security/15 answer 2) ------------------------------------
CREATE TABLE identity.mfa_factors (
  user_id uuid PRIMARY KEY REFERENCES identity.users (id),
  secret_enc text NOT NULL,
  key_id text NOT NULL,
  -- The last accepted 30 second step. A code for this step or an older one is
  -- refused, so a code can't be replayed.
  last_step bigint NOT NULL DEFAULT 0,
  enabled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mfa_secret_format CHECK (secret_enc ~ '^[A-Za-z0-9_-]{40,200}$'),
  CONSTRAINT mfa_key_id_format CHECK (key_id ~ '^[a-z0-9_-]{1,32}$')
);

CREATE TABLE identity.recovery_codes (
  user_id uuid NOT NULL REFERENCES identity.users (id),
  code_hash identity.digest NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, code_hash)
);

-- 5. One-time tokens (verification, reset, setup, invitation) -------------------------
CREATE TABLE identity.one_time_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  purpose identity.token_purpose NOT NULL,
  token_hash identity.digest NOT NULL,
  user_id uuid REFERENCES identity.users (id),
  email text,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT one_time_tokens_hash_key UNIQUE (token_hash),
  CONSTRAINT one_time_tokens_subject CHECK (user_id IS NOT NULL OR email IS NOT NULL),
  CONSTRAINT one_time_tokens_email_format CHECK (email IS NULL OR email = lower(email)),
  CONSTRAINT one_time_tokens_lifetime
    CHECK (expires_at > created_at AND expires_at <= created_at + interval '72 hours')
);
CREATE INDEX one_time_tokens_user ON identity.one_time_tokens (user_id, purpose) WHERE used_at IS NULL;

-- 6. Throttling and captcha (security/15 C2: keys are HMACs, never raw emails) ---------
CREATE TABLE identity.throttle (
  key identity.digest PRIMARY KEY,
  failures integer NOT NULL DEFAULT 0 CHECK (failures >= 0),
  window_started_at timestamptz NOT NULL DEFAULT now(),
  not_before timestamptz,
  notified_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE identity.captcha_spent (
  solution_hash identity.digest PRIMARY KEY,
  expires_at timestamptz NOT NULL
);

-- 7. Sign-in events, one platform-wide hash chain (security/15 answer 6) --------------
CREATE TABLE identity.auth_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  seq bigint NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  user_id uuid REFERENCES identity.users (id),
  event text NOT NULL,
  session_id uuid,
  request_id text,
  ip inet,
  user_agent text,
  prev_hash identity.digest NOT NULL,
  hash identity.digest NOT NULL,
  CONSTRAINT auth_events_seq_key UNIQUE (seq),
  CONSTRAINT auth_events_event_format CHECK (event ~ '^auth\.[a-z_.]{1,59}$'),
  CONSTRAINT auth_events_user_agent_length CHECK (length(user_agent) <= 512)
);
CREATE INDEX auth_events_user ON identity.auth_events (user_id, occurred_at);

CREATE TABLE identity.auth_chain_head (
  only_row boolean PRIMARY KEY DEFAULT true CHECK (only_row),
  seq bigint NOT NULL CHECK (seq >= 0),
  hash identity.digest NOT NULL
);
INSERT INTO identity.auth_chain_head (seq, hash) VALUES (0, repeat('0', 64));

CREATE FUNCTION identity.auth_event_digest(prev text, e identity.auth_events, at_seq bigint)
  RETURNS text
  LANGUAGE sql STABLE
  SET search_path = pg_catalog
  AS $$
  SELECT encode(sha256(convert_to(prev || '|' || jsonb_build_object(
    'seq', at_seq,
    'occurred_at', to_char(e.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'user_id', e.user_id,
    'event', e.event,
    'session_id', e.session_id,
    'request_id', e.request_id,
    'ip', e.ip::text,
    'user_agent', e.user_agent
  )::text, 'UTF8')), 'hex')
$$;

-- Every insert, whoever makes it, is stamped and chained here. The head row
-- lock serialises writers for the rest of the transaction, which stays short.
CREATE FUNCTION identity.tg_chain_auth_event() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
DECLARE
  head_seq bigint;
  head_hash text;
BEGIN
  IF abs(extract(epoch FROM NEW.occurred_at - clock_timestamp())) > 60 THEN
    RAISE EXCEPTION 'auth event time is set by the database' USING ERRCODE = 'check_violation';
  END IF;
  NEW.request_id := nullif(current_setting('app.request_id', true), '');
  SELECT h.seq, h.hash INTO head_seq, head_hash
    FROM identity.auth_chain_head h WHERE h.only_row FOR UPDATE;
  NEW.seq := head_seq + 1;
  NEW.prev_hash := head_hash;
  NEW.hash := identity.auth_event_digest(head_hash, NEW, head_seq + 1);
  UPDATE identity.auth_chain_head SET seq = NEW.seq, hash = NEW.hash WHERE only_row;
  RETURN NEW;
END
$$;
CREATE TRIGGER auth_events_chain BEFORE INSERT ON identity.auth_events
  FOR EACH ROW EXECUTE FUNCTION identity.tg_chain_auth_event();

CREATE FUNCTION identity.tg_append_only() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  RAISE EXCEPTION 'sign-in events are append only (%)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$$;
CREATE TRIGGER auth_events_append_only BEFORE UPDATE OR DELETE ON identity.auth_events
  FOR EACH ROW EXECUTE FUNCTION identity.tg_append_only();
CREATE TRIGGER auth_events_no_truncate BEFORE TRUNCATE ON identity.auth_events
  FOR EACH STATEMENT EXECUTE FUNCTION identity.tg_append_only();

-- The head only moves forward, one step at a time, and only from the chain trigger.
CREATE FUNCTION identity.tg_chain_head_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND pg_trigger_depth() > 1 AND NEW.seq = OLD.seq + 1 THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'the sign-in chain head only moves forward (%)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$$;
CREATE TRIGGER auth_chain_head_forward BEFORE UPDATE OR DELETE ON identity.auth_chain_head
  FOR EACH ROW EXECUTE FUNCTION identity.tg_chain_head_guard();
CREATE TRIGGER auth_chain_head_no_truncate BEFORE TRUNCATE ON identity.auth_chain_head
  FOR EACH STATEMENT EXECUTE FUNCTION identity.tg_chain_head_guard();

-- Checks the whole chain. No rows means intact. Owner only (tests, nightly job).
CREATE FUNCTION identity.verify_auth_chain() RETURNS TABLE (at_seq bigint, problem text)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog
  AS $$
DECLARE
  e identity.auth_events;
  expected_prev text := repeat('0', 64);
  expected_seq bigint := 1;
  head identity.auth_chain_head;
BEGIN
  FOR e IN SELECT * FROM identity.auth_events ORDER BY seq LOOP
    IF e.seq <> expected_seq THEN
      at_seq := e.seq; problem := 'gap before this event'; RETURN NEXT;
    END IF;
    IF e.prev_hash <> expected_prev THEN
      at_seq := e.seq; problem := 'prev_hash does not match'; RETURN NEXT;
    END IF;
    IF e.hash <> identity.auth_event_digest(e.prev_hash, e, e.seq) THEN
      at_seq := e.seq; problem := 'hash does not match content'; RETURN NEXT;
    END IF;
    expected_prev := e.hash;
    expected_seq := e.seq + 1;
  END LOOP;
  SELECT * INTO head FROM identity.auth_chain_head;
  IF head.seq <> expected_seq - 1 OR head.hash <> expected_prev THEN
    at_seq := head.seq; problem := 'chain head does not match the last event'; RETURN NEXT;
  END IF;
END
$$;

-- 8. Disabling a user ends every session (security/15 C1) ------------------------------
CREATE FUNCTION identity.tg_user_disabled() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF NEW.status = 'disabled' AND OLD.status IS DISTINCT FROM 'disabled' THEN
    UPDATE identity.sessions
       SET state = 'revoked', revoked_at = now(), revoked_reason = 'user_disabled'
     WHERE user_id = NEW.id AND state <> 'revoked';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER users_disabled BEFORE UPDATE ON identity.users
  FOR EACH ROW EXECUTE FUNCTION identity.tg_user_disabled();

-- 9. The functions labflow_app may call -------------------------------------------------
-- Every one: SECURITY DEFINER, search_path pinned to pg_catalog, every name
-- schema-qualified, EXECUTE for labflow_app only. Each touches the rows its
-- arguments name and nothing else. Nothing lists users or finds one by email
-- except login_lookup and register_user (security/15 answer 7).

-- Users ----------------------------------------------------------------------------------
CREATE FUNCTION identity.login_lookup(p_email text)
  RETURNS TABLE (user_id uuid, status identity.user_status, mfa_enabled boolean,
                 email_verified boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
  SELECT u.id, u.status,
         EXISTS (SELECT 1 FROM identity.mfa_factors f
                  WHERE f.user_id = u.id AND f.enabled_at IS NOT NULL),
         u.email_verified_at IS NOT NULL
    FROM identity.users u WHERE u.email = lower(p_email)
$$;

-- False when the email is already taken: the caller then sends a "you already
-- have an account" email and answers exactly as for a new one (SEC-B-32).
CREATE FUNCTION identity.register_user(p_id uuid, p_email text, p_full_name text, p_phone text)
  RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
BEGIN
  INSERT INTO identity.users (id, email, full_name, phone)
    VALUES (p_id, lower(p_email), p_full_name, p_phone)
    ON CONFLICT DO NOTHING;
  RETURN FOUND;
END
$$;

CREATE FUNCTION identity.user_profile(p_user uuid)
  RETURNS TABLE (email text, full_name text, status identity.user_status,
                 mfa_enabled boolean, email_verified boolean, codes_left integer)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
  SELECT u.email, u.full_name, u.status,
         EXISTS (SELECT 1 FROM identity.mfa_factors f
                  WHERE f.user_id = u.id AND f.enabled_at IS NOT NULL),
         u.email_verified_at IS NOT NULL,
         (SELECT count(*)::int FROM identity.recovery_codes c
           WHERE c.user_id = u.id AND c.used_at IS NULL)
    FROM identity.users u WHERE u.id = p_user
$$;

CREATE FUNCTION identity.mark_email_verified(p_user uuid) RETURNS void
  LANGUAGE sql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
  UPDATE identity.users SET email_verified_at = coalesce(email_verified_at, now())
   WHERE id = p_user
$$;

-- Sessions -------------------------------------------------------------------------------
CREATE FUNCTION identity.session_create(
  p_user uuid, p_token_hash text, p_mfa_pending boolean, p_shared boolean,
  p_lifetime interval, p_user_agent text, p_ip inet)
  RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
DECLARE
  new_id uuid;
BEGIN
  IF p_lifetime <= interval '0' OR p_lifetime > interval '12 hours' THEN
    RAISE EXCEPTION 'session lifetime out of range' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO identity.sessions
    (user_id, token_hash, state, shared_computer, expires_at, user_agent, ip)
  SELECT u.id, p_token_hash,
         CASE WHEN p_mfa_pending THEN 'mfa_pending' ELSE 'active' END::identity.session_state,
         p_shared, now() + p_lifetime, left(p_user_agent, 512), p_ip
    FROM identity.users u WHERE u.id = p_user AND u.status = 'active'
  RETURNING id INTO new_id;
  IF new_id IS NOT NULL AND NOT p_mfa_pending THEN
    UPDATE identity.users SET last_login_at = now() WHERE id = p_user;
  END IF;
  RETURN new_id;
END
$$;

-- The session for a cookie value, or nothing. matched_previous says the value
-- was the one before the last rotation: the caller decides between the grace
-- period and reuse. Revoked and expired sessions, and disabled users, give nothing.
CREATE FUNCTION identity.session_by_token(p_token_hash text)
  RETURNS TABLE (session_id uuid, user_id uuid, state identity.session_state, aal smallint,
                 mfa_verified_at timestamptz, shared_computer boolean, created_at timestamptz,
                 expires_at timestamptz, last_activity_at timestamptz, rotated_at timestamptz,
                 matched_previous boolean, now timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
  SELECT s.id, s.user_id, s.state, s.aal, s.mfa_verified_at, s.shared_computer, s.created_at,
         s.expires_at, s.last_activity_at, s.rotated_at, s.token_hash <> p_token_hash,
         pg_catalog.now()
    FROM identity.sessions s JOIN identity.users u ON u.id = s.user_id
   WHERE (s.token_hash = p_token_hash OR s.previous_hash = p_token_hash)
     AND s.state <> 'revoked' AND s.expires_at > pg_catalog.now() AND u.status = 'active'
$$;

-- Replaces the cookie value. Only the caller holding the current value wins a race.
CREATE FUNCTION identity.session_rotate(p_session uuid, p_current_hash text, p_new_hash text)
  RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
BEGIN
  UPDATE identity.sessions
     SET previous_hash = token_hash, token_hash = p_new_hash, rotated_at = now()
   WHERE id = p_session AND token_hash = p_current_hash AND state <> 'revoked';
  RETURN FOUND;
END
$$;

-- Records activity at most once a minute.
CREATE FUNCTION identity.session_touch(p_session uuid) RETURNS void
  LANGUAGE sql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
  UPDATE identity.sessions SET last_activity_at = now()
   WHERE id = p_session AND state = 'active' AND last_activity_at < now() - interval '1 minute'
$$;

-- A correct TOTP or backup code. Sign in: mfa_pending becomes active and gets
-- its full lifetime from creation. Step-up: the time is refreshed.
CREATE FUNCTION identity.session_mfa_passed(p_session uuid, p_lifetime interval)
  RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF p_lifetime <= interval '0' OR p_lifetime > interval '12 hours' THEN
    RAISE EXCEPTION 'session lifetime out of range' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE identity.sessions s
     SET expires_at = CASE WHEN s.state = 'mfa_pending' THEN s.created_at + p_lifetime
                           ELSE s.expires_at END,
         state = 'active', aal = 2, mfa_verified_at = now(), failed_mfa = 0,
         last_activity_at = now()
   WHERE s.id = p_session AND s.state IN ('mfa_pending', 'active');
  IF FOUND THEN
    UPDATE identity.users u SET last_login_at = now()
      FROM identity.sessions s WHERE s.id = p_session AND u.id = s.user_id;
  END IF;
  RETURN FOUND;
END
$$;

CREATE FUNCTION identity.session_lock(p_session uuid) RETURNS void
  LANGUAGE sql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
  UPDATE identity.sessions SET state = 'locked' WHERE id = p_session AND state = 'active'
$$;

CREATE FUNCTION identity.session_unlock(p_session uuid) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
BEGIN
  UPDATE identity.sessions SET state = 'active', failed_unlocks = 0, last_activity_at = now()
   WHERE id = p_session AND state = 'locked';
  RETURN FOUND;
END
$$;

-- Counts a wrong MFA code or unlock password. At p_max the session is revoked.
-- Returns the new count.
CREATE FUNCTION identity.session_failure(p_session uuid, p_kind text, p_max integer)
  RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
DECLARE
  n integer;
BEGIN
  IF p_kind = 'mfa' THEN
    UPDATE identity.sessions SET failed_mfa = failed_mfa + 1
     WHERE id = p_session AND state <> 'revoked' RETURNING failed_mfa INTO n;
  ELSIF p_kind = 'unlock' THEN
    UPDATE identity.sessions SET failed_unlocks = failed_unlocks + 1
     WHERE id = p_session AND state <> 'revoked' RETURNING failed_unlocks INTO n;
  ELSE
    RAISE EXCEPTION 'unknown failure kind' USING ERRCODE = 'check_violation';
  END IF;
  IF n >= p_max THEN
    UPDATE identity.sessions
       SET state = 'revoked', revoked_at = now(), revoked_reason = 'too_many_' || p_kind
     WHERE id = p_session;
  END IF;
  RETURN coalesce(n, p_max);
END
$$;

CREATE FUNCTION identity.session_revoke(p_session uuid, p_reason text) RETURNS void
  LANGUAGE sql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
  UPDATE identity.sessions SET state = 'revoked', revoked_at = now(), revoked_reason = p_reason
   WHERE id = p_session AND state <> 'revoked'
$$;

-- Ends every session of the user except p_keep (NULL ends all). Returns the count.
CREATE FUNCTION identity.sessions_revoke_user(p_user uuid, p_keep uuid, p_reason text)
  RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
DECLARE
  n integer;
BEGIN
  UPDATE identity.sessions SET state = 'revoked', revoked_at = now(), revoked_reason = p_reason
   WHERE user_id = p_user AND state <> 'revoked' AND id IS DISTINCT FROM p_keep;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;

-- The device list: the user's own live sessions only.
CREATE FUNCTION identity.sessions_of_user(p_user uuid)
  RETURNS TABLE (session_id uuid, created_at timestamptz, last_activity_at timestamptz,
                 expires_at timestamptz, shared_computer boolean, user_agent text, ip inet)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
  SELECT s.id, s.created_at, s.last_activity_at, s.expires_at, s.shared_computer,
         s.user_agent, s.ip
    FROM identity.sessions s
   WHERE s.user_id = p_user AND s.state <> 'revoked' AND s.expires_at > now()
   ORDER BY s.last_activity_at DESC
$$;

-- Revokes one of the user's own sessions. Another user's session id does nothing.
CREATE FUNCTION identity.session_revoke_own(p_user uuid, p_session uuid) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
BEGIN
  UPDATE identity.sessions
     SET state = 'revoked', revoked_at = now(), revoked_reason = 'signed_out_by_user'
   WHERE id = p_session AND user_id = p_user AND state <> 'revoked';
  RETURN FOUND;
END
$$;

-- MFA ------------------------------------------------------------------------------------
CREATE FUNCTION identity.mfa_get(p_user uuid)
  RETURNS TABLE (secret_enc text, key_id text, last_step bigint, enabled boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
  SELECT f.secret_enc, f.key_id, f.last_step, f.enabled_at IS NOT NULL
    FROM identity.mfa_factors f WHERE f.user_id = p_user
$$;

-- Starts or restarts enrolment. Refused once MFA is on: replacing an active
-- factor is a support action (REQ-ACC-17).
CREATE FUNCTION identity.mfa_begin(p_user uuid, p_secret_enc text, p_key_id text)
  RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
BEGIN
  INSERT INTO identity.mfa_factors AS f (user_id, secret_enc, key_id)
    VALUES (p_user, p_secret_enc, p_key_id)
    ON CONFLICT (user_id) DO UPDATE
      SET secret_enc = excluded.secret_enc, key_id = excluded.key_id, last_step = 0,
          updated_at = now()
      WHERE f.enabled_at IS NULL;
  RETURN FOUND;
END
$$;

-- Turns MFA on after a correct first code, and stores the backup codes.
CREATE FUNCTION identity.mfa_enable(p_user uuid, p_step bigint, p_code_hashes text[])
  RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF cardinality(p_code_hashes) <> 8 THEN
    RAISE EXCEPTION 'eight backup codes expected' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE identity.mfa_factors SET enabled_at = now(), last_step = p_step, updated_at = now()
   WHERE user_id = p_user AND enabled_at IS NULL AND last_step < p_step;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  DELETE FROM identity.recovery_codes WHERE user_id = p_user;
  INSERT INTO identity.recovery_codes (user_id, code_hash)
    SELECT p_user, h::identity.digest FROM unnest(p_code_hashes) h;
  RETURN true;
END
$$;

-- Accepts a TOTP step once. A step at or before the last accepted one is refused.
CREATE FUNCTION identity.mfa_accept_step(p_user uuid, p_step bigint) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
BEGIN
  UPDATE identity.mfa_factors SET last_step = p_step, updated_at = now()
   WHERE user_id = p_user AND enabled_at IS NOT NULL AND last_step < p_step;
  RETURN FOUND;
END
$$;

-- Spends one backup code. True once per code.
CREATE FUNCTION identity.recovery_code_use(p_user uuid, p_code_hash text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
BEGIN
  UPDATE identity.recovery_codes SET used_at = now()
   WHERE user_id = p_user AND code_hash = p_code_hash AND used_at IS NULL;
  RETURN FOUND;
END
$$;

-- One-time tokens ---------------------------------------------------------------------
-- Issuing a token for a user voids their earlier unused ones of the same purpose,
-- so only the newest reset or verification link works.
CREATE FUNCTION identity.token_issue(
  p_purpose identity.token_purpose, p_token_hash text, p_user uuid, p_email text,
  p_ttl interval)
  RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF p_user IS NOT NULL THEN
    UPDATE identity.one_time_tokens SET used_at = now()
     WHERE user_id = p_user AND purpose = p_purpose AND used_at IS NULL;
  END IF;
  INSERT INTO identity.one_time_tokens (purpose, token_hash, user_id, email, expires_at)
    VALUES (p_purpose, p_token_hash, p_user, lower(p_email), now() + p_ttl);
END
$$;

-- Who a live token belongs to, without spending it. A reset checks the new
-- password against the person's name and MFA state before the link is spent.
CREATE FUNCTION identity.token_peek(p_purpose identity.token_purpose, p_token_hash text)
  RETURNS TABLE (user_id uuid, email text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
  SELECT t.user_id, t.email FROM identity.one_time_tokens t
   WHERE t.token_hash = p_token_hash AND t.purpose = p_purpose
     AND t.used_at IS NULL AND t.expires_at > now()
$$;

-- Spends a token once. Wrong purpose, expired or used gives nothing.
CREATE FUNCTION identity.token_consume(p_purpose identity.token_purpose, p_token_hash text)
  RETURNS TABLE (user_id uuid, email text)
  LANGUAGE sql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
  UPDATE identity.one_time_tokens t SET used_at = now()
   WHERE t.token_hash = p_token_hash AND t.purpose = p_purpose
     AND t.used_at IS NULL AND t.expires_at > now()
  RETURNING t.user_id, t.email
$$;

-- Throttle ----------------------------------------------------------------------------
-- Counts one failure (or one attempt, for plain rate limits) inside a rolling
-- window. After p_free failures each one adds a delay that doubles from p_base
-- up to p_cap. notify is true once a day when failures reach p_notify_at.
CREATE FUNCTION identity.throttle_hit(
  p_key text, p_window interval, p_free integer, p_base interval, p_cap interval,
  p_notify_at integer)
  RETURNS TABLE (failures integer, not_before timestamptz, notify boolean)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
DECLARE
  t identity.throttle;
  delay interval;
  send boolean := false;
BEGIN
  INSERT INTO identity.throttle AS x (key, failures, window_started_at)
    VALUES (p_key, 1, now())
    ON CONFLICT (key) DO UPDATE
      SET failures = CASE WHEN x.window_started_at < now() - p_window THEN 1
                          ELSE x.failures + 1 END,
          window_started_at = CASE WHEN x.window_started_at < now() - p_window THEN now()
                                   ELSE x.window_started_at END,
          updated_at = now()
  RETURNING * INTO t;
  IF t.failures > p_free THEN
    delay := least(p_cap, p_base * power(2, least(t.failures - p_free - 1, 20)));
    UPDATE identity.throttle SET not_before = now() + delay WHERE key = p_key
      RETURNING * INTO t;
  END IF;
  IF p_notify_at > 0 AND t.failures >= p_notify_at
     AND (t.notified_at IS NULL OR t.notified_at < now() - interval '1 day') THEN
    UPDATE identity.throttle SET notified_at = now() WHERE key = p_key;
    send := true;
  END IF;
  failures := t.failures;
  not_before := t.not_before;
  notify := send;
  RETURN NEXT;
END
$$;

CREATE FUNCTION identity.throttle_status(p_key text, p_window interval)
  RETURNS TABLE (failures integer, not_before timestamptz, now timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
  SELECT coalesce((SELECT CASE WHEN t.window_started_at < pg_catalog.now() - p_window THEN 0
                               ELSE t.failures END
                     FROM identity.throttle t WHERE t.key = p_key), 0),
         (SELECT t.not_before FROM identity.throttle t
           WHERE t.key = p_key AND t.not_before > pg_catalog.now()),
         pg_catalog.now()
$$;

CREATE FUNCTION identity.throttle_clear(p_key text) RETURNS void
  LANGUAGE sql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
  UPDATE identity.throttle SET failures = 0, not_before = NULL, updated_at = now()
   WHERE key = p_key
$$;

-- Captcha -----------------------------------------------------------------------------
-- True the first time a solution is spent. Expired entries are cleared as it goes.
CREATE FUNCTION identity.captcha_spend(p_solution_hash text, p_expires_at timestamptz)
  RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF p_expires_at <= now() OR p_expires_at > now() + interval '10 minutes' THEN
    RETURN false;
  END IF;
  DELETE FROM identity.captcha_spent WHERE expires_at < now() - interval '1 minute';
  INSERT INTO identity.captcha_spent (solution_hash, expires_at)
    VALUES (p_solution_hash, p_expires_at)
    ON CONFLICT DO NOTHING;
  RETURN FOUND;
END
$$;

-- Events ------------------------------------------------------------------------------
CREATE FUNCTION identity.record_event(
  p_user uuid, p_event text, p_session uuid, p_ip inet, p_user_agent text)
  RETURNS void
  LANGUAGE sql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
  INSERT INTO identity.auth_events (user_id, event, session_id, ip, user_agent, seq, prev_hash, hash)
    VALUES (p_user, p_event, p_session, p_ip, left(p_user_agent, 512), 0,
            repeat('0', 64), repeat('0', 64))
$$;

-- 10. Grants --------------------------------------------------------------------------
-- Keep this list in step with IDENTITY_FUNCTIONS in the schema guard.
GRANT EXECUTE ON FUNCTION
  identity.login_lookup(text),
  identity.register_user(uuid, text, text, text),
  identity.user_profile(uuid),
  identity.mark_email_verified(uuid),
  identity.session_create(uuid, text, boolean, boolean, interval, text, inet),
  identity.session_by_token(text),
  identity.session_rotate(uuid, text, text),
  identity.session_touch(uuid),
  identity.session_mfa_passed(uuid, interval),
  identity.session_lock(uuid),
  identity.session_unlock(uuid),
  identity.session_failure(uuid, text, integer),
  identity.session_revoke(uuid, text),
  identity.sessions_revoke_user(uuid, uuid, text),
  identity.sessions_of_user(uuid),
  identity.session_revoke_own(uuid, uuid),
  identity.mfa_get(uuid),
  identity.mfa_begin(uuid, text, text),
  identity.mfa_enable(uuid, bigint, text[]),
  identity.mfa_accept_step(uuid, bigint),
  identity.recovery_code_use(uuid, text),
  identity.token_issue(identity.token_purpose, text, uuid, text, interval),
  identity.token_consume(identity.token_purpose, text),
  identity.token_peek(identity.token_purpose, text),
  identity.throttle_hit(text, interval, integer, interval, interval, integer),
  identity.throttle_status(text, interval),
  identity.throttle_clear(text),
  identity.captcha_spend(text, timestamptz),
  identity.record_event(uuid, text, uuid, inet, text)
TO labflow_app;
-- The app passes token_purpose values to two functions, so it needs the type.
GRANT USAGE ON TYPE identity.token_purpose TO labflow_app;
