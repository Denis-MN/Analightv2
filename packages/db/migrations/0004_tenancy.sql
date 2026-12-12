-- 0004 Tenancy core (P0-08). REQ-ACC-01, 02, 06, 08, 09, 10, 11, REQ-SET-01, SET-06.
-- Design: architecture/03 §2.1, 04 §2.5 to 2.7 and §4, 05, 21 §7. Runs as
-- labflow_owner. Forward only.
--
-- What the role names mean is code, not data: the permission matrix lives in
-- @labflow/contracts (roles.ts), reviewed in pull requests and tested as a
-- matrix. The database stores which roles a member holds. So there are no
-- global roles or permissions tables, and no table joins the GLOBAL_TABLES list.

-- 1. Lab profile and region (REQ-SET-01, SET-06) ---------------------------------
ALTER TABLE app.tenants
  ADD COLUMN licence_number text,
  ADD COLUMN licence_verified_at timestamptz,
  ADD COLUMN licence_review_required boolean NOT NULL DEFAULT false,
  ADD COLUMN phone text,
  ADD COLUMN email text,
  ADD COLUMN address text,
  ADD COLUMN city text,
  ADD COLUMN po_box text,
  ADD COLUMN country_code text NOT NULL DEFAULT 'KE',
  ADD COLUMN currency text NOT NULL DEFAULT 'KES',
  ADD COLUMN timezone text NOT NULL DEFAULT 'Africa/Nairobi',
  ADD COLUMN version integer NOT NULL DEFAULT 1,
  ADD CONSTRAINT tenants_name_length CHECK (length(name) <= 120),
  ADD CONSTRAINT tenants_licence_length CHECK (licence_number IS NULL OR length(licence_number) BETWEEN 1 AND 60),
  ADD CONSTRAINT tenants_phone_format CHECK (phone IS NULL OR phone ~ '^\+?[0-9 ]{7,20}$'),
  ADD CONSTRAINT tenants_email_format CHECK (
    email IS NULL OR (email = lower(email) AND length(email) BETWEEN 3 AND 254 AND email ~ '^[^@\s]+@[^@\s]+$')),
  ADD CONSTRAINT tenants_address_length CHECK (address IS NULL OR length(address) <= 300),
  ADD CONSTRAINT tenants_city_length CHECK (city IS NULL OR length(city) <= 80),
  ADD CONSTRAINT tenants_po_box_length CHECK (po_box IS NULL OR length(po_box) <= 40),
  ADD CONSTRAINT tenants_country_format CHECK (country_code ~ '^[A-Z]{2}$'),
  ADD CONSTRAINT tenants_currency_format CHECK (currency ~ '^[A-Z]{3}$'),
  ADD CONSTRAINT tenants_timezone_length CHECK (length(timezone) BETWEEN 1 AND 64);

-- A Lab Admin edits the profile and region of their own lab (RLS keeps it to
-- that row). Status, slug and the licence review fields stay platform only.
GRANT UPDATE (name, licence_number, phone, email, address, city, po_box,
              country_code, currency, timezone, version, updated_at)
  ON app.tenants TO labflow_app;

-- Changing the licence number of a verified lab puts it back for review (SET-01).
CREATE FUNCTION app.tg_tenant_licence_review() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF NEW.licence_number IS DISTINCT FROM OLD.licence_number
     AND OLD.licence_verified_at IS NOT NULL THEN
    NEW.licence_review_required := true;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER tenant_licence_review BEFORE UPDATE OF licence_number ON app.tenants
  FOR EACH ROW EXECUTE FUNCTION app.tg_tenant_licence_review();

-- 2. Memberships (REQ-ACC-01, ACC-11) ---------------------------------------------
-- One row per person per lab. Never deleted: removal is a status, so the
-- person's name stays on past records. Invited people have an invitation, not
-- a membership, until they accept.
CREATE TYPE app.membership_status AS ENUM ('active', 'suspended', 'removed');

CREATE TABLE app.memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES identity.users (id) ON DELETE RESTRICT,
  status app.membership_status NOT NULL DEFAULT 'active',
  display_name text,
  title text,
  registration_number text,
  joined_at timestamptz NOT NULL DEFAULT now(),
  suspended_at timestamptz,
  removed_at timestamptz,
  -- "Sign out of this lab" (SEC-B-12): sessions created before this time
  -- can't reach this lab. Other labs and the person's session are untouched.
  lab_signout_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT memberships_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT memberships_tenant_user_key UNIQUE (tenant_id, user_id),
  CONSTRAINT memberships_display_name_length CHECK (display_name IS NULL OR length(btrim(display_name)) BETWEEN 1 AND 120),
  CONSTRAINT memberships_title_length CHECK (title IS NULL OR length(btrim(title)) BETWEEN 1 AND 120),
  CONSTRAINT memberships_reg_no_length CHECK (registration_number IS NULL OR length(btrim(registration_number)) BETWEEN 1 AND 60),
  CONSTRAINT memberships_removed_at CHECK ((status = 'removed') = (removed_at IS NOT NULL))
);
SELECT platform.apply_tenant_rls('app.memberships');
CREATE INDEX memberships_tenant_status ON app.memberships (tenant_id, status);
CREATE INDEX memberships_user ON app.memberships (user_id, tenant_id);

-- 3. Roles held (REQ-ACC-02, ACC-09) -----------------------------------------------
-- Revoking sets revoked_at. Nothing is deleted, so the history of who held
-- what, and who granted it, stays.
CREATE TYPE app.role_key AS ENUM (
  'lab_admin', 'lab_manager', 'pathologist', 'lab_technician',
  'finance_officer', 'receptionist', 'auditor'
);

CREATE TABLE app.membership_roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  membership_id uuid NOT NULL,
  role app.role_key NOT NULL,
  granted_by uuid,
  granted_at timestamptz NOT NULL DEFAULT now(),
  revoked_by uuid,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT membership_roles_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT membership_roles_membership_fk FOREIGN KEY (tenant_id, membership_id)
    REFERENCES app.memberships (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT membership_roles_revoked CHECK ((revoked_at IS NULL) = (revoked_by IS NULL))
);
SELECT platform.apply_tenant_rls('app.membership_roles');
CREATE UNIQUE INDEX membership_roles_held ON app.membership_roles (tenant_id, membership_id, role)
  WHERE revoked_at IS NULL;

-- A revoked role stays revoked. Only revoked_at and revoked_by may be set, once.
CREATE FUNCTION app.tg_membership_role_change() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF OLD.revoked_at IS NOT NULL
     OR NEW.membership_id IS DISTINCT FROM OLD.membership_id
     OR NEW.role IS DISTINCT FROM OLD.role
     OR NEW.granted_by IS DISTINCT FROM OLD.granted_by
     OR NEW.granted_at IS DISTINCT FROM OLD.granted_at THEN
    RAISE EXCEPTION 'a role grant can only be revoked, once' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER membership_role_change BEFORE UPDATE ON app.membership_roles
  FOR EACH ROW EXECUTE FUNCTION app.tg_membership_role_change();

-- 4. A lab always keeps an active Lab Admin (D-09, REQ-ACC-10) -----------------------
-- Checked at COMMIT, so a swap inside one transaction works. Fires only on
-- changes that can take admin power away, so creating a lab and its first
-- member in two steps is fine.
CREATE FUNCTION app.tg_keep_lab_admin() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  -- A member leaving matters only if they held Lab Admin.
  IF TG_TABLE_NAME = 'memberships' AND NOT EXISTS (
    SELECT 1 FROM app.membership_roles r
     WHERE r.tenant_id = NEW.tenant_id AND r.membership_id = NEW.id
       AND r.role = 'lab_admin' AND r.revoked_at IS NULL) THEN
    RETURN NULL;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM app.memberships m
      JOIN app.membership_roles r ON r.tenant_id = m.tenant_id AND r.membership_id = m.id
     WHERE m.tenant_id = NEW.tenant_id AND m.status = 'active'
       AND r.role = 'lab_admin' AND r.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'LAST_LAB_ADMIN' USING ERRCODE = 'check_violation',
      DETAIL = 'A lab must keep at least one active Lab Admin';
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER keep_lab_admin_roles AFTER UPDATE OF revoked_at ON app.membership_roles
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (OLD.role = 'lab_admin' AND OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL)
  EXECUTE FUNCTION app.tg_keep_lab_admin();
CREATE CONSTRAINT TRIGGER keep_lab_admin_members AFTER UPDATE OF status ON app.memberships
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (OLD.status = 'active' AND NEW.status <> 'active')
  EXECUTE FUNCTION app.tg_keep_lab_admin();

-- 5. Invitations (D-25, D-38, REQ-ACC-06, SEC-B-35) -------------------------------------
-- The link token lives in identity.one_time_tokens (purpose invitation, 72
-- hours), so the invite page can show who invited whom before the person signs
-- in. This row is the lab's own record: who, which roles, status.
CREATE TYPE app.invitation_status AS ENUM ('pending', 'accepted', 'revoked');

CREATE TABLE app.invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  email text NOT NULL,
  roles app.role_key[] NOT NULL,
  token_hash text NOT NULL,
  status app.invitation_status NOT NULL DEFAULT 'pending',
  invited_by uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  accepted_by uuid,
  accepted_at timestamptz,
  revoked_by uuid,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT invitations_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT invitations_token_key UNIQUE (token_hash),
  CONSTRAINT invitations_token_format CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT invitations_email_format CHECK (
    email = lower(email) AND length(email) BETWEEN 3 AND 254 AND email ~ '^[^@\s]+@[^@\s]+$'),
  CONSTRAINT invitations_roles_present CHECK (cardinality(roles) BETWEEN 1 AND 7),
  CONSTRAINT invitations_lifetime CHECK (expires_at > created_at AND expires_at <= created_at + interval '72 hours'),
  CONSTRAINT invitations_accepted CHECK ((status = 'accepted') = (accepted_at IS NOT NULL)),
  CONSTRAINT invitations_revoked CHECK ((status = 'revoked') = (revoked_at IS NOT NULL))
);
SELECT platform.apply_tenant_rls('app.invitations');
CREATE INDEX invitations_tenant_created ON app.invitations (tenant_id, created_at DESC);
CREATE INDEX invitations_tenant_inviter ON app.invitations (tenant_id, invited_by, created_at);

-- 6. Which labs a person belongs to (for the lab picker) -----------------------------------
-- Memberships are tenant rows, so nothing can list one person's labs across
-- tenants. This index in identity holds only (user, lab) pairs, kept by a
-- trigger. The API reads it, then opens each lab with withTenant() and checks
-- the membership there, so the index is a pointer, never an authority.
CREATE TABLE identity.user_labs (
  user_id uuid NOT NULL REFERENCES identity.users (id),
  tenant_id uuid NOT NULL,
  PRIMARY KEY (user_id, tenant_id)
);

CREATE FUNCTION identity.tg_index_membership() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
BEGIN
  INSERT INTO identity.user_labs (user_id, tenant_id) VALUES (NEW.user_id, NEW.tenant_id)
    ON CONFLICT DO NOTHING;
  RETURN NULL;
END
$$;
CREATE TRIGGER membership_index AFTER INSERT ON app.memberships
  FOR EACH ROW EXECUTE FUNCTION identity.tg_index_membership();

-- 7. Invitation tokens carry the lab and a preview ---------------------------------------
-- details: lab name as the invitee may see it (SEC-B-03), inviter name, role
-- keys. No patient data, nothing secret.
ALTER TABLE identity.one_time_tokens
  ADD COLUMN tenant_id uuid,
  ADD COLUMN details jsonb,
  ADD CONSTRAINT one_time_tokens_invitation CHECK (
    (purpose = 'invitation') = (tenant_id IS NOT NULL AND details IS NOT NULL AND email IS NOT NULL));

-- 8. Functions labflow_app may call (added to IDENTITY_FUNCTIONS) ---------------------------
-- Same rules as 0003: SECURITY DEFINER, search_path pinned, names qualified,
-- EXECUTE for labflow_app only. The lab-scoped ones only act on the lab set by
-- withTenant(), read through app.current_tenant_id(); with no lab set they do
-- nothing. FORCE RLS applies to the owner too, so reads of app tables inside
-- them stay inside that lab.

-- The labs a person has a membership in. Pointers only (see 6).
CREATE FUNCTION identity.labs_of_user(p_user uuid)
  RETURNS TABLE (tenant_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
  SELECT l.tenant_id FROM identity.user_labs l WHERE l.user_id = p_user ORDER BY l.tenant_id
$$;

-- Name, email and MFA state of the members of the current lab only
-- (architecture/21 §2: a membership-scoped read).
CREATE FUNCTION identity.lab_member_profiles()
  RETURNS TABLE (user_id uuid, email text, full_name text, mfa_enabled boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
  SELECT u.id, u.email, u.full_name, coalesce(f.enabled_at IS NOT NULL, false)
    FROM app.memberships m
    JOIN identity.users u ON u.id = m.user_id
    LEFT JOIN identity.mfa_factors f ON f.user_id = u.id
   WHERE m.tenant_id = app.current_tenant_id()
$$;

-- Issues an invitation token for the current lab.
CREATE FUNCTION identity.invitation_issue(
  p_token_hash text, p_email text, p_tenant uuid, p_details jsonb, p_ttl interval)
  RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF p_tenant IS NULL OR p_tenant IS DISTINCT FROM app.current_tenant_id() THEN
    RAISE EXCEPTION 'invitation for another lab' USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO identity.one_time_tokens (purpose, token_hash, email, tenant_id, details, expires_at)
    VALUES ('invitation', p_token_hash, lower(p_email), p_tenant, p_details, now() + p_ttl);
END
$$;

-- What the invite page may show before sign in. state: live, expired or used
-- (used covers accepted and revoked: the page says the same for both).
CREATE FUNCTION identity.invitation_peek(p_token_hash text)
  RETURNS TABLE (tenant_id uuid, email text, details jsonb, expires_at timestamptz, state text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
  SELECT t.tenant_id, t.email, t.details, t.expires_at,
         CASE WHEN t.used_at IS NOT NULL THEN 'used'
              WHEN t.expires_at <= now() THEN 'expired'
              ELSE 'live' END
    FROM identity.one_time_tokens t
   WHERE t.token_hash = p_token_hash AND t.purpose = 'invitation'
$$;

-- Ends an invitation token of the current lab (revoke, resend).
CREATE FUNCTION identity.invitation_void(p_token_hash text)
  RETURNS boolean
  LANGUAGE sql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
  WITH v AS (
    UPDATE identity.one_time_tokens t SET used_at = now()
     WHERE t.token_hash = p_token_hash AND t.purpose = 'invitation'
       AND t.tenant_id = app.current_tenant_id() AND t.used_at IS NULL
    RETURNING 1)
  SELECT EXISTS (SELECT 1 FROM v)
$$;

REVOKE ALL ON FUNCTION identity.labs_of_user(uuid), identity.lab_member_profiles(),
  identity.invitation_issue(text, text, uuid, jsonb, interval),
  identity.invitation_peek(text), identity.invitation_void(text),
  identity.tg_index_membership() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.labs_of_user(uuid), identity.lab_member_profiles(),
  identity.invitation_issue(text, text, uuid, jsonb, interval),
  identity.invitation_peek(text), identity.invitation_void(text) TO labflow_app;
