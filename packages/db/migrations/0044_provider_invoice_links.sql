-- 0044 Sending a provider its invoice (P1-13e). REQ-PRV-05, REQ-CMP-04, D-34, D-120, SEC-C-77,
-- architecture/25, security/50. Runs as labflow_owner. Forward only.
--
-- An email says that an invoice is ready. Its link, and a code sent to the same address, open
-- the PDF. One row for each time it was sent. Nobody is signed in on that page, so the rules
-- are kept here too.

CREATE TABLE app.provider_invoice_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  provider_invoice_id uuid NOT NULL,
  -- The exact PDF that was sent. A later one needs a new link.
  document_id uuid NOT NULL,
  -- The billing email at that moment. Codes go here and nowhere else.
  sent_to text NOT NULL,
  sent_by uuid NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  -- SHA-256 of 256 random bits. The token is in the email only.
  token_hash text NOT NULL,
  -- An HMAC with a key the database doesn't have, tied to this row.
  code_hash text,
  code_sent_at timestamptz,
  code_sends integer NOT NULL DEFAULT 0,
  code_tries integer NOT NULL DEFAULT 0,
  -- The link is used. "Download again" works until grant_expires_at.
  opened_at timestamptz,
  grant_hash text,
  grant_expires_at timestamptz,
  downloads integer NOT NULL DEFAULT 0,
  -- The network address of the last one who used the page.
  last_from inet,
  ended_at timestamptz,
  ended_why text,
  CONSTRAINT provider_invoice_links_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT provider_invoice_links_invoice_fk FOREIGN KEY (tenant_id, provider_invoice_id)
    REFERENCES app.provider_invoices (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT provider_invoice_links_document_fk FOREIGN KEY (tenant_id, document_id)
    REFERENCES app.invoice_documents (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT provider_invoice_links_hashes CHECK (
    token_hash ~ '^[0-9a-f]{64}$' AND code_hash ~ '^[0-9a-f]{64}$' AND grant_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT provider_invoice_links_code_sends CHECK (code_sends BETWEEN 0 AND 3),
  CONSTRAINT provider_invoice_links_code_tries CHECK (code_tries BETWEEN 0 AND 5),
  CONSTRAINT provider_invoice_links_downloads CHECK (downloads BETWEEN 0 AND 5),
  CONSTRAINT provider_invoice_links_opened CHECK (
    num_nonnulls(opened_at, grant_hash, grant_expires_at) IN (0, 3)
    AND (opened_at IS NOT NULL OR downloads = 0)),
  CONSTRAINT provider_invoice_links_ended CHECK (
    (ended_at IS NULL) = (ended_why IS NULL)
    AND ended_why IN ('replaced', 'cancelled', 'email_changed', 'provider_inactive', 'tries'))
);
SELECT platform.apply_tenant_rls('app.provider_invoice_links');
REVOKE UPDATE ON app.provider_invoice_links FROM labflow_app;
GRANT UPDATE (code_hash, code_sent_at, code_sends, code_tries, opened_at, grant_hash,
  grant_expires_at, downloads, last_from, ended_at, ended_why) ON app.provider_invoice_links
  TO labflow_app;
CREATE INDEX provider_invoice_links_of
  ON app.provider_invoice_links (tenant_id, provider_invoice_id, sent_at DESC);
-- One that can still be used for each invoice.
CREATE UNIQUE INDEX provider_invoice_links_one_live
  ON app.provider_invoice_links (tenant_id, provider_invoice_id)
  WHERE ended_at IS NULL AND opened_at IS NULL;

-- 1. Sending ----------------------------------------------------------------------------------
CREATE FUNCTION app.tg_provider_invoice_link_stamp() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  -- Nobody at work: only the owner, for the data migration (architecture/09).
  IF app.current_user_id() IS NULL AND current_user = 'labflow_owner' THEN RETURN NEW; END IF;
  NEW.sent_by := coalesce(app.current_user_id(), NEW.sent_by);
  NEW.sent_at := now();
  NEW.expires_at := now() + interval '48 hours';
  NEW.code_hash := NULL; NEW.code_sent_at := NULL; NEW.code_sends := 0; NEW.code_tries := 0;
  NEW.opened_at := NULL; NEW.grant_hash := NULL; NEW.grant_expires_at := NULL;
  NEW.downloads := 0; NEW.last_from := NULL; NEW.ended_at := NULL; NEW.ended_why := NULL;
  -- The provider's address, whatever the API says. Held until the end, so it can't change in
  -- between, and two people who send wait for each other.
  NEW.sent_to := coalesce((
    SELECT r.billing_email FROM app.providers r
     WHERE r.tenant_id = NEW.tenant_id AND r.id = (
       SELECT b.provider_id FROM app.provider_invoices b
        WHERE b.tenant_id = NEW.tenant_id AND b.id = NEW.provider_invoice_id)
       FOR NO KEY UPDATE), '');
  RETURN NEW;
END
$$;
CREATE TRIGGER provider_invoice_link_stamp BEFORE INSERT ON app.provider_invoice_links
  FOR EACH ROW EXECUTE FUNCTION app.tg_provider_invoice_link_stamp();

CREATE FUNCTION app.tg_provider_invoice_link_rules() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_invoice app.provider_invoices;
  v_document app.invoice_documents;
BEGIN
  IF app.current_user_id() IS NULL AND current_user = 'labflow_owner' THEN RETURN NULL; END IF;
  IF NOT EXISTS (SELECT 1 FROM app.memberships m
                  WHERE m.tenant_id = NEW.tenant_id AND m.user_id = app.current_user_id()
                    AND m.status = 'active') THEN
    RAISE EXCEPTION 'only a member can send an invoice' USING ERRCODE = '23514',
      CONSTRAINT = 'provider_invoice_links_member';
  END IF;
  -- D-02.
  IF NOT EXISTS (SELECT 1 FROM app.tenants t
                  WHERE t.id = NEW.tenant_id AND t.status = 'active') THEN
    RAISE EXCEPTION 'this lab can not issue invoices' USING ERRCODE = '23514',
      CONSTRAINT = 'provider_invoice_links_lab_active';
  END IF;
  SELECT * INTO v_invoice FROM app.provider_invoices b
   WHERE b.tenant_id = NEW.tenant_id AND b.id = NEW.provider_invoice_id FOR NO KEY UPDATE;
  IF v_invoice.cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION 'it is cancelled' USING ERRCODE = '23514',
      CONSTRAINT = 'provider_invoice_links_cancelled';
  END IF;
  IF NEW.sent_to = '' OR EXISTS (
       SELECT 1 FROM app.providers r
        WHERE r.tenant_id = NEW.tenant_id AND r.id = v_invoice.provider_id
          AND r.deactivated_at IS NOT NULL) THEN
    RAISE EXCEPTION 'nowhere to send it' USING ERRCODE = '23514',
      CONSTRAINT = 'provider_invoice_links_no_address';
  END IF;
  SELECT * INTO v_document FROM app.invoice_documents d
   WHERE d.tenant_id = NEW.tenant_id AND d.id = NEW.document_id;
  IF v_document.provider_invoice_id IS DISTINCT FROM NEW.provider_invoice_id
     OR v_document.file_id IS NULL THEN
    RAISE EXCEPTION 'not a PDF of this invoice' USING ERRCODE = '23514',
      CONSTRAINT = 'provider_invoice_links_document';
  END IF;
  -- Nobody's mailbox is flooded (security/50, change 6).
  IF (SELECT count(*) FROM app.provider_invoice_links l
        JOIN app.provider_invoices b ON b.tenant_id = l.tenant_id AND b.id = l.provider_invoice_id
       WHERE l.tenant_id = NEW.tenant_id AND b.provider_id = v_invoice.provider_id
         AND l.sent_at > now() - interval '1 hour') > 5 THEN
    RAISE EXCEPTION 'sent too often' USING ERRCODE = '23514',
      CONSTRAINT = 'provider_invoice_links_too_often';
  END IF;
  RETURN NULL;
END
$$;
-- AFTER, so row level security and the foreign keys speak first.
CREATE TRIGGER provider_invoice_link_rules AFTER INSERT ON app.provider_invoice_links
  FOR EACH ROW EXECUTE FUNCTION app.tg_provider_invoice_link_rules();

-- 2. Using it ---------------------------------------------------------------------------------
-- Ended is ended, used is used, and no count goes down. Every time is the database's.
CREATE FUNCTION app.tg_provider_invoice_link_use() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF OLD.ended_at IS NOT NULL
     OR NEW.code_sends < OLD.code_sends OR NEW.code_tries < OLD.code_tries
     OR NEW.downloads < OLD.downloads THEN
    RAISE EXCEPTION 'this link is over' USING ERRCODE = '23514',
      CONSTRAINT = 'provider_invoice_links_over';
  END IF;
  IF NEW.ended_why IS NOT NULL THEN
    NEW.ended_at := now();
    NEW.code_hash := NULL;
    RETURN NEW;
  END IF;
  NEW.ended_at := NULL;
  -- In brackets: PL/pgSQL ends an IF at its first THEN.
  IF (CASE WHEN OLD.opened_at IS NULL THEN OLD.expires_at ELSE OLD.grant_expires_at END) <= now() THEN
    RAISE EXCEPTION 'this link is over' USING ERRCODE = '23514',
      CONSTRAINT = 'provider_invoice_links_over';
  END IF;
  IF OLD.opened_at IS NOT NULL THEN
    NEW.opened_at := OLD.opened_at;
    NEW.grant_hash := OLD.grant_hash;
    NEW.grant_expires_at := OLD.grant_expires_at;
    NEW.code_hash := NULL;
    NEW.code_sends := OLD.code_sends;
    NEW.code_tries := OLD.code_tries;
  ELSIF NEW.opened_at IS NOT NULL THEN
    -- Never without a code that was sent, and a try that was counted.
    IF OLD.code_hash IS NULL OR OLD.code_tries = 0
       OR OLD.code_sent_at <= now() - interval '10 minutes' THEN
      RAISE EXCEPTION 'no code was given' USING ERRCODE = '23514',
        CONSTRAINT = 'provider_invoice_links_code_first';
    END IF;
    NEW.opened_at := now();
    NEW.grant_expires_at := now() + interval '15 minutes';
    NEW.code_hash := NULL;
  ELSIF NEW.code_sends > OLD.code_sends THEN
    IF OLD.code_sent_at > now() - interval '1 minute' THEN
      RAISE EXCEPTION 'a code was just sent' USING ERRCODE = '23514',
        CONSTRAINT = 'provider_invoice_links_code_wait';
    END IF;
    NEW.code_sent_at := now();
  ELSE
    NEW.code_sent_at := OLD.code_sent_at;
    NEW.code_hash := OLD.code_hash;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER provider_invoice_link_use BEFORE UPDATE ON app.provider_invoice_links
  FOR EACH ROW EXECUTE FUNCTION app.tg_provider_invoice_link_use();

-- 3. What ends it at once -----------------------------------------------------------------------
CREATE FUNCTION app.tg_provider_invoice_links_end() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_why constant text := CASE
    WHEN TG_TABLE_NAME = 'provider_invoices' THEN 'cancelled'
    WHEN to_jsonb(NEW) ->> 'deactivated_at' IS NOT NULL THEN 'provider_inactive'
    ELSE 'email_changed' END;
BEGIN
  UPDATE app.provider_invoice_links l SET ended_why = v_why
   WHERE l.tenant_id = NEW.tenant_id AND l.ended_at IS NULL
     AND (l.opened_at IS NULL OR l.grant_expires_at > now())
     AND (l.provider_invoice_id = NEW.id OR l.provider_invoice_id IN (
       SELECT b.id FROM app.provider_invoices b
        WHERE b.tenant_id = NEW.tenant_id AND b.provider_id = NEW.id));
  RETURN NULL;
END
$$;
CREATE TRIGGER provider_invoice_links_end AFTER UPDATE OF cancelled_at ON app.provider_invoices
  FOR EACH ROW WHEN (NEW.cancelled_at IS NOT NULL AND OLD.cancelled_at IS NULL)
  EXECUTE FUNCTION app.tg_provider_invoice_links_end();
CREATE TRIGGER provider_invoice_links_end
  AFTER UPDATE OF billing_email, deactivated_at ON app.providers
  FOR EACH ROW WHEN (NEW.billing_email IS DISTINCT FROM OLD.billing_email
    OR (NEW.deactivated_at IS NOT NULL AND OLD.deactivated_at IS NULL))
  EXECUTE FUNCTION app.tg_provider_invoice_links_end();

-- 4. From a token to its lab ---------------------------------------------------------------------
-- The page knows no lab. This holds pointers only. labflow_app can't read it, only ask the one
-- question below.
CREATE TABLE identity.provider_invoice_links (
  token_hash text PRIMARY KEY,
  tenant_id uuid NOT NULL,
  link_id uuid NOT NULL
);

CREATE FUNCTION identity.tg_index_provider_invoice_link() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
BEGIN
  INSERT INTO identity.provider_invoice_links (token_hash, tenant_id, link_id)
    VALUES (NEW.token_hash, NEW.tenant_id, NEW.id);
  RETURN NULL;
END
$$;
CREATE TRIGGER provider_invoice_link_index AFTER INSERT ON app.provider_invoice_links
  FOR EACH ROW EXECUTE FUNCTION identity.tg_index_provider_invoice_link();

-- The lab and the link, and only while it can still be used: not ended, in a lab that is
-- active, and within its 48 hours, or the 15 minutes after it was opened. Otherwise nothing,
-- the same as for a token that never was.
CREATE FUNCTION identity.provider_invoice_link(p_token_hash text)
  RETURNS TABLE (tenant_id uuid, link_id uuid)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_at identity.provider_invoice_links;
  v_lab constant text := coalesce(current_setting('app.tenant_id', true), '');
BEGIN
  SELECT * INTO v_at FROM identity.provider_invoice_links x WHERE x.token_hash = p_token_hash;
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM set_config('app.tenant_id', v_at.tenant_id::text, true);
  RETURN QUERY
    SELECT l.tenant_id, l.id
      FROM app.provider_invoice_links l
      JOIN app.tenants t ON t.id = l.tenant_id AND t.status = 'active'
     WHERE l.tenant_id = v_at.tenant_id AND l.id = v_at.link_id AND l.ended_at IS NULL
       AND CASE WHEN l.opened_at IS NULL THEN l.expires_at ELSE l.grant_expires_at END > now();
  PERFORM set_config('app.tenant_id', v_lab, true);
END
$$;

REVOKE ALL ON FUNCTION app.tg_provider_invoice_link_stamp(), app.tg_provider_invoice_link_rules(),
  app.tg_provider_invoice_link_use(), app.tg_provider_invoice_links_end(),
  identity.tg_index_provider_invoice_link(), identity.provider_invoice_link(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.provider_invoice_link(text) TO labflow_app;
