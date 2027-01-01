-- 0039 Who pays for a visit can change until money is in (P1-12e). REQ-PRV-02, REQ-FIN-02,
-- D-87. Runs as labflow_owner. Forward only.
--
-- Each move is written down once, with what it was before and why. The visit and its
-- invoice follow from the last one, in the database. Nobody sets them.

-- The patient's wish stays when the visit becomes a cash one, in case it moves back.
ALTER TABLE app.visits
  DROP CONSTRAINT visits_withhold,
  ADD CONSTRAINT visits_withhold CHECK (
    NOT withhold_from_provider OR requested_by_provider_id IS NOT NULL);

CREATE TABLE app.visit_payer_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  visit_id uuid NOT NULL,
  -- 1, 2, 3 on each visit. The last one counts.
  number integer NOT NULL,
  payment_mode text NOT NULL,
  bill_to_provider_id uuid,
  provider_member_number text,
  -- Cash: when the patient has to pay by.
  due_date date,
  -- The patient asked not to share with the provider who requested the tests (D-87).
  -- true adds the wish. false leaves it as it is: nothing here takes it back.
  withhold_from_provider boolean NOT NULL DEFAULT false,
  -- As it was. null: a cash visit. Filled in here. Anything else than what was is refused.
  from_provider_id uuid,
  from_member_number text,
  reason text NOT NULL,
  made_by uuid NOT NULL,
  made_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT visit_payer_changes_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT visit_payer_changes_number_key UNIQUE (tenant_id, visit_id, number),
  CONSTRAINT visit_payer_changes_visit_fk FOREIGN KEY (tenant_id, visit_id)
    REFERENCES app.visits (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT visit_payer_changes_bill_to_fk FOREIGN KEY (tenant_id, bill_to_provider_id)
    REFERENCES app.providers (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT visit_payer_changes_from_fk FOREIGN KEY (tenant_id, from_provider_id)
    REFERENCES app.providers (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT visit_payer_changes_payment CHECK (
    CASE payment_mode
      WHEN 'cash' THEN bill_to_provider_id IS NULL AND provider_member_number IS NULL
                       AND due_date IS NOT NULL
      WHEN 'credit' THEN bill_to_provider_id IS NOT NULL AND due_date IS NULL
      ELSE false END),
  CONSTRAINT visit_payer_changes_member_number CHECK (
    length(provider_member_number) BETWEEN 1 AND 40),
  CONSTRAINT visit_payer_changes_reason CHECK (length(reason) BETWEEN 3 AND 200)
);
SELECT platform.apply_tenant_rls('app.visit_payer_changes');
REVOKE UPDATE ON app.visit_payer_changes FROM labflow_app;

-- 1. Writing one down -------------------------------------------------------------------------
CREATE FUNCTION app.tg_visit_payer_stamp() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  -- Nobody at work: only the owner, for the data migration (architecture/09).
  IF app.current_user_id() IS NULL AND current_user = 'labflow_owner' THEN RETURN NEW; END IF;
  NEW.made_at := now();
  NEW.made_by := coalesce(app.current_user_id(), NEW.made_by);
  -- They take turns on the invoice, with prices and payments.
  PERFORM 1 FROM app.invoices n
   WHERE n.tenant_id = NEW.tenant_id AND n.visit_id = NEW.visit_id FOR NO KEY UPDATE;
  NEW.number := 1 + (SELECT count(*) FROM app.visit_payer_changes c
                      WHERE c.tenant_id = NEW.tenant_id AND c.visit_id = NEW.visit_id);
  SELECT coalesce(NEW.from_provider_id, v.bill_to_provider_id),
         coalesce(NEW.from_member_number, v.provider_member_number)
    INTO NEW.from_provider_id, NEW.from_member_number
    FROM app.visits v WHERE v.tenant_id = NEW.tenant_id AND v.id = NEW.visit_id;
  RETURN NEW;
END
$$;
CREATE TRIGGER visit_payer_stamp BEFORE INSERT ON app.visit_payer_changes
  FOR EACH ROW EXECUTE FUNCTION app.tg_visit_payer_stamp();

CREATE FUNCTION app.tg_visit_payer_applies() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_invoice app.invoices;
BEGIN
  IF app.current_user_id() IS NULL AND current_user = 'labflow_owner' THEN RETURN NULL; END IF;
  SELECT * INTO v_invoice FROM app.invoices n
   WHERE n.tenant_id = NEW.tenant_id AND n.visit_id = NEW.visit_id;
  IF v_invoice.cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION 'the invoice is cancelled' USING ERRCODE = '23514',
      CONSTRAINT = 'visit_payer_changes_invoice_live';
  END IF;
  IF v_invoice.amount_paid > 0 THEN
    RAISE EXCEPTION 'something is paid, so who pays stands' USING ERRCODE = '23514',
      CONSTRAINT = 'visit_payer_changes_unpaid';
  END IF;
  IF NOT EXISTS (
       SELECT 1 FROM app.visits v
        WHERE v.tenant_id = NEW.tenant_id AND v.id = NEW.visit_id
          AND v.bill_to_provider_id IS NOT DISTINCT FROM NEW.from_provider_id
          AND v.provider_member_number IS NOT DISTINCT FROM NEW.from_member_number) THEN
    RAISE EXCEPTION 'not who paid before' USING ERRCODE = '23514',
      CONSTRAINT = 'visit_payer_changes_from';
  END IF;
  IF NEW.bill_to_provider_id IS NOT DISTINCT FROM NEW.from_provider_id
     AND NEW.provider_member_number IS NOT DISTINCT FROM NEW.from_member_number THEN
    RAISE EXCEPTION 'nothing changes' USING ERRCODE = '23514',
      CONSTRAINT = 'visit_payer_changes_changes';
  END IF;
  -- One made inactive may stay on the visits it has, and gets no new ones.
  IF NEW.bill_to_provider_id IS DISTINCT FROM NEW.from_provider_id AND EXISTS (
       SELECT 1 FROM app.providers p
        WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.bill_to_provider_id
          AND p.deactivated_at IS NOT NULL) THEN
    RAISE EXCEPTION 'the provider is inactive' USING ERRCODE = '23514',
      CONSTRAINT = 'visit_payer_changes_provider_active';
  END IF;
  IF NEW.due_date NOT BETWEEN app.lab_today(NEW.tenant_id)
                          AND app.lab_today(NEW.tenant_id) + 366 THEN
    RAISE EXCEPTION 'not a day to pay by' USING ERRCODE = '23514',
      CONSTRAINT = 'visit_payer_changes_due';
  END IF;
  UPDATE app.visits SET payment_mode = payment_mode
   WHERE tenant_id = NEW.tenant_id AND id = NEW.visit_id;
  UPDATE app.invoices SET payment_mode = payment_mode
   WHERE tenant_id = NEW.tenant_id AND visit_id = NEW.visit_id;
  RETURN NULL;
END
$$;
-- AFTER, so row level security and the foreign keys speak first.
CREATE TRIGGER visit_payer_applies AFTER INSERT ON app.visit_payer_changes
  FOR EACH ROW EXECUTE FUNCTION app.tg_visit_payer_applies();

-- 2. The visit and the invoice follow the last one, whatever they are told ----------------------
CREATE FUNCTION app.tg_visit_payer() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
DECLARE
  c app.visit_payer_changes;
BEGIN
  IF app.current_user_id() IS NULL AND current_user = 'labflow_owner' THEN RETURN NEW; END IF;
  SELECT * INTO c FROM app.visit_payer_changes x
   WHERE x.tenant_id = OLD.tenant_id AND x.visit_id = OLD.id ORDER BY x.number DESC LIMIT 1;
  IF NOT FOUND THEN
    NEW.payment_mode := OLD.payment_mode;
    NEW.bill_to_provider_id := OLD.bill_to_provider_id;
    NEW.provider_member_number := OLD.provider_member_number;
    NEW.withhold_from_provider := OLD.withhold_from_provider;
    RETURN NEW;
  END IF;
  NEW.payment_mode := c.payment_mode;
  NEW.bill_to_provider_id := c.bill_to_provider_id;
  NEW.provider_member_number := c.provider_member_number;
  NEW.withhold_from_provider := OLD.withhold_from_provider OR c.withhold_from_provider;
  RETURN NEW;
END
$$;
CREATE TRIGGER visit_payer BEFORE UPDATE OF
  payment_mode, bill_to_provider_id, provider_member_number, withhold_from_provider ON app.visits
  FOR EACH ROW EXECUTE FUNCTION app.tg_visit_payer();
GRANT UPDATE (payment_mode, bill_to_provider_id, provider_member_number, withhold_from_provider)
  ON app.visits TO labflow_app;

CREATE FUNCTION app.tg_invoice_payer() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
DECLARE
  c app.visit_payer_changes;
BEGIN
  IF app.current_user_id() IS NULL AND current_user = 'labflow_owner' THEN RETURN NEW; END IF;
  SELECT * INTO c FROM app.visit_payer_changes x
   WHERE x.tenant_id = OLD.tenant_id AND x.visit_id = OLD.visit_id ORDER BY x.number DESC LIMIT 1;
  IF NOT FOUND THEN
    NEW.payment_mode := OLD.payment_mode;
    NEW.bill_to_provider_id := OLD.bill_to_provider_id;
    NEW.due_date := OLD.due_date;
    RETURN NEW;
  END IF;
  NEW.payment_mode := c.payment_mode;
  NEW.bill_to_provider_id := c.bill_to_provider_id;
  NEW.due_date := c.due_date;
  RETURN NEW;
END
$$;
CREATE TRIGGER invoice_payer BEFORE UPDATE OF payment_mode, bill_to_provider_id, due_date
  ON app.invoices FOR EACH ROW EXECUTE FUNCTION app.tg_invoice_payer();
GRANT UPDATE (payment_mode, bill_to_provider_id, due_date) ON app.invoices TO labflow_app;

-- 3. A payment waits for a move, and then sees who pays now -------------------------------------
-- As in 0037, and it holds the invoice before it looks.
CREATE OR REPLACE FUNCTION app.tg_payment_applies() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_invoice app.invoices;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.voided_at IS NOT NULL OR NEW.voided_at IS NULL THEN
      RAISE EXCEPTION 'a payment can only be voided, once' USING ERRCODE = '23514',
        CONSTRAINT = 'payments_step';
    END IF;
  -- Nobody at work: only the owner, for the data migration (architecture/09).
  ELSIF app.current_user_id() IS NOT NULL OR current_user <> 'labflow_owner' THEN
    SELECT * INTO v_invoice FROM app.invoices n
     WHERE n.tenant_id = NEW.tenant_id AND n.id = NEW.invoice_id FOR NO KEY UPDATE;
    -- A credit invoice is paid through the provider's (REQ-PRV-06, P1-13).
    IF v_invoice.payment_mode <> 'cash' THEN
      RAISE EXCEPTION 'the provider pays this one' USING ERRCODE = '23514',
        CONSTRAINT = 'payments_cash_visit';
    END IF;
    -- Paid ahead is fine. Another year is a slip of the finger.
    IF NEW.paid_on NOT BETWEEN v_invoice.issue_date - 31 AND app.lab_today(NEW.tenant_id) THEN
      RAISE EXCEPTION 'not a day this can be paid on' USING ERRCODE = '23514',
        CONSTRAINT = 'payments_paid_on';
    END IF;
  END IF;
  UPDATE app.invoices SET total = total
   WHERE tenant_id = NEW.tenant_id AND id = NEW.invoice_id;
  RETURN NULL;
END
$$;

REVOKE ALL ON FUNCTION app.tg_visit_payer_stamp(), app.tg_visit_payer_applies(),
  app.tg_visit_payer(), app.tg_invoice_payer() FROM PUBLIC;
