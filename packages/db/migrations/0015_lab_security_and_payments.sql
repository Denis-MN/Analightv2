-- 0015 Lab security and payment settings (P1-02a). REQ-SET-03, REQ-SET-08,
-- REQ-ACC-18, SEC-B-17, SEC-B-27. Runs as labflow_owner. Forward only.
--
-- One table per settings page, so each has its own version and its own record of
-- who changed it last. A lab without a row has the defaults.

-- 1. Security (REQ-SET-08) ------------------------------------------------------------
CREATE TABLE app.lab_security_settings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  idle_minutes smallint NOT NULL DEFAULT 15,
  require_mfa boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT lab_security_settings_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT lab_security_settings_one_per_lab UNIQUE (tenant_id),
  -- SEC-B-17. The screen offers 5, 10, 15 and 30.
  CONSTRAINT lab_security_settings_idle CHECK (idle_minutes BETWEEN 5 AND 60)
);
SELECT platform.apply_tenant_rls('app.lab_security_settings');

-- 2. How patients pay this lab (REQ-SET-03) ----------------------------------------------
CREATE TABLE app.lab_payment_settings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  mpesa_kind text NOT NULL DEFAULT 'none',
  mpesa_number text,
  -- What the patient types as the account: this invoice's number, their patient
  -- ID, or one fixed number (a Paybill of a bank).
  mpesa_reference text,
  mpesa_account text,
  bank_name text,
  bank_branch text,
  bank_account_name text,
  bank_account_number text,
  version integer NOT NULL DEFAULT 1,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT lab_payment_settings_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT lab_payment_settings_one_per_lab UNIQUE (tenant_id),
  CONSTRAINT lab_payment_settings_mpesa CHECK (
    CASE mpesa_kind
      WHEN 'none' THEN num_nonnulls(mpesa_number, mpesa_reference, mpesa_account) = 0
      WHEN 'till' THEN mpesa_number IS NOT NULL AND num_nonnulls(mpesa_reference, mpesa_account) = 0
      WHEN 'paybill' THEN mpesa_number IS NOT NULL AND mpesa_reference IS NOT NULL
        AND (mpesa_reference = 'fixed') = (mpesa_account IS NOT NULL)
      ELSE false
    END),
  CONSTRAINT lab_payment_settings_reference CHECK (
    mpesa_reference IN ('invoice_number', 'patient_id', 'fixed')),
  CONSTRAINT lab_payment_settings_number CHECK (mpesa_number ~ '^[0-9]{5,8}$'),
  CONSTRAINT lab_payment_settings_account CHECK (mpesa_account ~ '^[A-Za-z0-9][A-Za-z0-9 -]{0,29}$'),
  CONSTRAINT lab_payment_settings_bank CHECK (
    num_nonnulls(bank_name, bank_account_name, bank_account_number) IN (0, 3)
    AND (bank_branch IS NULL OR bank_name IS NOT NULL)),
  CONSTRAINT lab_payment_settings_bank_length CHECK (
    length(bank_name) BETWEEN 1 AND 80 AND length(bank_branch) BETWEEN 1 AND 80
    AND length(bank_account_name) BETWEEN 1 AND 120),
  CONSTRAINT lab_payment_settings_bank_number CHECK (
    bank_account_number ~ '^[A-Za-z0-9][A-Za-z0-9 -]{0,33}$')
);
SELECT platform.apply_tenant_rls('app.lab_payment_settings');

-- 3. How long a session may sit idle (REQ-ACC-18) ---------------------------------------------
-- The check runs before the API knows which lab a request is for, and some
-- requests are for none. So the session carries the limit: the shortest one of
-- the labs it has opened. NULL until it opens one, and the API then uses 15. It
-- never grows within a session, so opening a second lab can't lengthen the first.
ALTER TABLE identity.sessions
  ADD COLUMN idle_minutes smallint,
  ADD CONSTRAINT sessions_idle CHECK (idle_minutes BETWEEN 5 AND 60);

-- As in 0013, and now also takes on the lab's idle limit, which it returns.
DROP FUNCTION identity.session_opened_lab(uuid);
CREATE FUNCTION identity.session_opened_lab(p_session uuid) RETURNS smallint
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_lab uuid := app.current_tenant_id();
  v_limit smallint;
  v_now smallint;
BEGIN
  -- RLS keeps this to the current lab.
  SELECT coalesce((SELECT l.idle_minutes FROM app.lab_security_settings l
                    WHERE l.tenant_id = v_lab), 15) INTO v_limit;
  UPDATE identity.sessions s
     SET last_lab_id = v_lab, idle_minutes = least(s.idle_minutes, v_limit)
   WHERE s.id = p_session AND s.user_id = app.current_user_id()
     AND (s.last_lab_id IS DISTINCT FROM v_lab
          OR s.idle_minutes IS DISTINCT FROM least(s.idle_minutes, v_limit))
     AND EXISTS (SELECT 1 FROM identity.user_labs l
                  WHERE l.user_id = s.user_id AND l.tenant_id = v_lab);
  SELECT s.idle_minutes INTO v_now FROM identity.sessions s
   WHERE s.id = p_session AND s.user_id = app.current_user_id();
  RETURN coalesce(v_now, v_limit);
END
$$;

-- A shorter limit reaches open sessions at once. A longer one starts at the next
-- sign in. Only sessions whose last lab is the one being changed.
CREATE FUNCTION identity.tg_lab_idle_limit() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
BEGIN
  UPDATE identity.sessions s SET idle_minutes = NEW.idle_minutes
   WHERE s.last_lab_id = NEW.tenant_id AND s.state <> 'revoked'
     AND coalesce(s.idle_minutes, 60) > NEW.idle_minutes;
  RETURN NULL;
END
$$;
CREATE TRIGGER lab_idle_limit AFTER INSERT OR UPDATE OF idle_minutes ON app.lab_security_settings
  FOR EACH ROW EXECUTE FUNCTION identity.tg_lab_idle_limit();

DROP FUNCTION identity.session_by_token(text);
CREATE FUNCTION identity.session_by_token(p_token_hash text)
  RETURNS TABLE (session_id uuid, user_id uuid, state identity.session_state, aal smallint,
                 mfa_verified_at timestamptz, shared_computer boolean, created_at timestamptz,
                 expires_at timestamptz, last_activity_at timestamptz, rotated_at timestamptz,
                 matched_previous boolean, now timestamptz, idle_minutes smallint)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
  SELECT s.id, s.user_id, s.state, s.aal, s.mfa_verified_at, s.shared_computer, s.created_at,
         s.expires_at, s.last_activity_at, s.rotated_at, s.token_hash <> p_token_hash,
         pg_catalog.now(), s.idle_minutes
    FROM identity.sessions s JOIN identity.users u ON u.id = s.user_id
   WHERE (s.token_hash = p_token_hash OR s.previous_hash = p_token_hash)
     AND s.state <> 'revoked' AND s.expires_at > pg_catalog.now() AND u.status = 'active'
$$;

REVOKE ALL ON FUNCTION identity.session_opened_lab(uuid), identity.session_by_token(text),
  identity.tg_lab_idle_limit() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.session_opened_lab(uuid), identity.session_by_token(text)
  TO labflow_app;
