-- 0011 Account self-service (P1-01b). REQ-ACC-17, REQ-ACC-19. Runs as
-- labflow_owner. Forward only.
--
-- A person changes their own name and phone, and makes new backup codes.
-- Same rules as 0003: SECURITY DEFINER, search_path pinned, names qualified,
-- EXECUTE for labflow_app only. Leaving a lab needs nothing here.

-- 1. The profile now includes the phone -------------------------------------------------
-- A new column in the answer needs a drop. Nothing else depends on it.
DROP FUNCTION identity.user_profile(uuid);
CREATE FUNCTION identity.user_profile(p_user uuid)
  RETURNS TABLE (email text, full_name text, status identity.user_status,
                 mfa_enabled boolean, email_verified boolean, codes_left integer, phone text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
  SELECT u.email, u.full_name, u.status,
         EXISTS (SELECT 1 FROM identity.mfa_factors f
                  WHERE f.user_id = u.id AND f.enabled_at IS NOT NULL),
         u.email_verified_at IS NOT NULL,
         (SELECT count(*)::int FROM identity.recovery_codes c
           WHERE c.user_id = u.id AND c.used_at IS NULL),
         u.phone
    FROM identity.users u WHERE u.id = p_user
$$;

-- 2. Name and phone ------------------------------------------------------------------------
-- A NULL name keeps the name. The phone changes only when p_set_phone says so,
-- because NULL is how a phone is taken off. False for an unknown or disabled user.
CREATE FUNCTION identity.profile_update(
  p_user uuid, p_full_name text, p_set_phone boolean, p_phone text)
  RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
BEGIN
  UPDATE identity.users u
     SET full_name = coalesce(p_full_name, u.full_name),
         phone = CASE WHEN p_set_phone THEN p_phone ELSE u.phone END,
         updated_at = now()
   WHERE u.id = p_user AND u.status = 'active';
  RETURN FOUND;
END
$$;

-- 3. New backup codes ----------------------------------------------------------------------
-- Every old code stops, used or not. The lock makes two calls at once take turns,
-- so a person never holds two sets. False when two-step sign in is off.
CREATE FUNCTION identity.recovery_codes_replace(p_user uuid, p_code_hashes text[])
  RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF cardinality(p_code_hashes) IS DISTINCT FROM 8 THEN
    RAISE EXCEPTION 'eight backup codes expected' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM 1 FROM identity.mfa_factors f
    WHERE f.user_id = p_user AND f.enabled_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  DELETE FROM identity.recovery_codes WHERE user_id = p_user;
  INSERT INTO identity.recovery_codes (user_id, code_hash)
    SELECT p_user, h::identity.digest FROM unnest(p_code_hashes) h;
  RETURN true;
END
$$;

REVOKE ALL ON FUNCTION identity.user_profile(uuid),
  identity.profile_update(uuid, text, boolean, text),
  identity.recovery_codes_replace(uuid, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.user_profile(uuid),
  identity.profile_update(uuid, text, boolean, text),
  identity.recovery_codes_replace(uuid, text[]) TO labflow_app;
