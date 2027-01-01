-- P1-13a: one invoice to a provider for many credit visits. REQ-PRV-05, REQ-PRV-04,
-- D-02, CR-02, W-35.
--
-- It lists patient invoices. Each is on one provider invoice at most, and from then on
-- its prices, its tests and who pays stand. Cancelling the provider invoice frees them.
-- It is made in one go: nothing is added to one that is out. Sums and days come from
-- here, whatever anyone says. Payments come with P1-13b.

CREATE TABLE app.provider_invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  invoice_number text NOT NULL,
  provider_id uuid NOT NULL,
  -- The first and last visit on it. null only until it has any.
  period_from date,
  period_to date,
  issue_date date NOT NULL,
  -- From the provider's terms on that day.
  due_date date NOT NULL,
  total numeric(14, 2) NOT NULL DEFAULT 0,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  cancelled_at timestamptz,
  cancelled_by uuid,
  cancel_reason text,
  CONSTRAINT provider_invoices_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT provider_invoices_number_key UNIQUE (tenant_id, invoice_number),
  CONSTRAINT provider_invoices_provider_fk FOREIGN KEY (tenant_id, provider_id)
    REFERENCES app.providers (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT provider_invoices_period CHECK (
    (period_from IS NULL) = (period_to IS NULL) AND period_from <= period_to),
  CONSTRAINT provider_invoices_due CHECK (due_date >= issue_date),
  CONSTRAINT provider_invoices_total CHECK (total >= 0),
  CONSTRAINT provider_invoices_cancelled CHECK (
    (cancelled_at IS NULL) = (cancelled_by IS NULL)
    AND (cancelled_at IS NULL) = (cancel_reason IS NULL)),
  CONSTRAINT provider_invoices_cancel_reason CHECK (length(cancel_reason) BETWEEN 3 AND 200)
);
SELECT platform.apply_tenant_rls('app.provider_invoices');
REVOKE UPDATE ON app.provider_invoices FROM labflow_app;
GRANT UPDATE (total, cancelled_at, cancelled_by, cancel_reason) ON app.provider_invoices
  TO labflow_app;
CREATE INDEX provider_invoices_newest
  ON app.provider_invoices (tenant_id, provider_id, issue_date DESC);

CREATE TABLE app.provider_invoice_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  provider_invoice_id uuid NOT NULL,
  invoice_id uuid NOT NULL,
  -- What the patient invoice came to. It can't change while this is live.
  amount numeric(14, 2) NOT NULL,
  -- false once the provider invoice is cancelled.
  live boolean NOT NULL DEFAULT true,
  CONSTRAINT provider_invoice_items_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT provider_invoice_items_provider_invoice_fk
    FOREIGN KEY (tenant_id, provider_invoice_id)
    REFERENCES app.provider_invoices (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT provider_invoice_items_invoice_fk FOREIGN KEY (tenant_id, invoice_id)
    REFERENCES app.invoices (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT provider_invoice_items_amount CHECK (amount >= 0)
);
SELECT platform.apply_tenant_rls('app.provider_invoice_items');
REVOKE UPDATE ON app.provider_invoice_items FROM labflow_app;
GRANT UPDATE (live) ON app.provider_invoice_items TO labflow_app;
CREATE INDEX provider_invoice_items_of
  ON app.provider_invoice_items (tenant_id, provider_invoice_id);
-- A visit is billed once (REQ-PRV-05).
CREATE UNIQUE INDEX provider_invoice_items_once ON app.provider_invoice_items (tenant_id, invoice_id)
  WHERE live;

-- 1. The provider invoice ---------------------------------------------------------------------
CREATE FUNCTION app.tg_provider_invoice_stamp() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  -- Nobody at work: only the owner, for the data migration (architecture/09).
  IF app.current_user_id() IS NULL AND current_user = 'labflow_owner' THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.created_at := now();
    NEW.created_by := coalesce(app.current_user_id(), NEW.created_by);
    NEW.issue_date := app.lab_today(NEW.tenant_id);
    NEW.due_date := NEW.issue_date + coalesce((
      SELECT p.terms_days FROM app.providers p
       WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.provider_id), 0);
    NEW.period_from := NULL;
    NEW.period_to := NULL;
    NEW.total := 0;
    NEW.cancelled_at := NULL;
    NEW.cancelled_by := NULL;
    NEW.cancel_reason := NULL;
    RETURN NEW;
  END IF;
  -- Fixed. The rules below refuse the update.
  IF OLD.cancelled_at IS NOT NULL THEN RETURN NEW; END IF;
  SELECT coalesce(sum(i.amount), 0), min(n.issue_date), max(n.issue_date)
    INTO NEW.total, NEW.period_from, NEW.period_to
    FROM app.provider_invoice_items i
    JOIN app.invoices n ON n.tenant_id = i.tenant_id AND n.id = i.invoice_id
   WHERE i.tenant_id = NEW.tenant_id AND i.provider_invoice_id = NEW.id;
  IF NEW.cancelled_at IS NOT NULL THEN
    NEW.cancelled_at := now();
    NEW.cancelled_by := coalesce(app.current_user_id(), NEW.cancelled_by);
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER provider_invoice_stamp BEFORE INSERT OR UPDATE ON app.provider_invoices
  FOR EACH ROW EXECUTE FUNCTION app.tg_provider_invoice_stamp();

CREATE FUNCTION app.tg_provider_invoice_rules() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF app.current_user_id() IS NULL AND current_user = 'labflow_owner' THEN RETURN NULL; END IF;
  IF TG_OP = 'INSERT' THEN
    -- Only a verified lab gives out invoices (D-02).
    IF NOT EXISTS (SELECT 1 FROM app.tenants t
                    WHERE t.id = NEW.tenant_id AND t.status = 'active') THEN
      RAISE EXCEPTION 'the lab is not active' USING ERRCODE = '23514',
        CONSTRAINT = 'provider_invoices_lab_active';
    END IF;
    RETURN NULL;
  END IF;
  IF OLD.cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION 'the provider invoice is cancelled' USING ERRCODE = '23514',
      CONSTRAINT = 'provider_invoices_step';
  END IF;
  IF NEW.cancelled_at IS NOT NULL THEN
    UPDATE app.provider_invoice_items SET live = live
     WHERE tenant_id = NEW.tenant_id AND provider_invoice_id = NEW.id;
  END IF;
  RETURN NULL;
END
$$;
-- AFTER, so row level security and the foreign keys speak first.
CREATE TRIGGER provider_invoice_rules AFTER INSERT OR UPDATE ON app.provider_invoices
  FOR EACH ROW EXECUTE FUNCTION app.tg_provider_invoice_rules();

-- Looked at when the transaction ends: one with nothing on it would only waste a number.
CREATE FUNCTION app.tg_provider_invoice_not_empty() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF app.current_user_id() IS NULL AND current_user = 'labflow_owner' THEN RETURN NULL; END IF;
  IF NOT EXISTS (SELECT 1 FROM app.provider_invoice_items i
                  WHERE i.tenant_id = NEW.tenant_id AND i.provider_invoice_id = NEW.id) THEN
    RAISE EXCEPTION 'nothing is on it' USING ERRCODE = '23514',
      CONSTRAINT = 'provider_invoices_not_empty';
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER provider_invoice_not_empty AFTER INSERT ON app.provider_invoices
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION app.tg_provider_invoice_not_empty();

-- 2. What is on it ------------------------------------------------------------------------------
CREATE FUNCTION app.tg_provider_invoice_item_stamp() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF app.current_user_id() IS NULL AND current_user = 'labflow_owner' THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' THEN
    NEW.live := OLD.live AND EXISTS (
      SELECT 1 FROM app.provider_invoices p
       WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.provider_invoice_id
         AND p.cancelled_at IS NULL);
    RETURN NEW;
  END IF;
  NEW.live := true;
  -- Prices, moves and cancelling take turns with this on the patient invoice.
  PERFORM 1 FROM app.invoices n
   WHERE n.tenant_id = NEW.tenant_id AND n.id = NEW.invoice_id FOR NO KEY UPDATE;
  SELECT n.total INTO NEW.amount FROM app.invoices n
   WHERE n.tenant_id = NEW.tenant_id AND n.id = NEW.invoice_id;
  -- Not in this lab: the foreign key says so.
  NEW.amount := coalesce(NEW.amount, 0);
  RETURN NEW;
END
$$;
CREATE TRIGGER provider_invoice_item_stamp BEFORE INSERT OR UPDATE ON app.provider_invoice_items
  FOR EACH ROW EXECUTE FUNCTION app.tg_provider_invoice_item_stamp();

CREATE FUNCTION app.tg_provider_invoice_item_rules() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_on app.provider_invoices;
  v_invoice app.invoices;
BEGIN
  IF app.current_user_id() IS NULL AND current_user = 'labflow_owner' THEN RETURN NULL; END IF;
  SELECT * INTO v_on FROM app.provider_invoices p
   WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.provider_invoice_id;
  -- now() is when the transaction began, so this is the one that made it.
  IF v_on.created_at <> now() OR v_on.cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION 'it is out already' USING ERRCODE = '23514',
      CONSTRAINT = 'provider_invoice_items_made_together';
  END IF;
  SELECT * INTO v_invoice FROM app.invoices n
   WHERE n.tenant_id = NEW.tenant_id AND n.id = NEW.invoice_id;
  IF v_invoice.bill_to_provider_id IS DISTINCT FROM v_on.provider_id THEN
    RAISE EXCEPTION 'this provider doesn''t pay for it' USING ERRCODE = '23514',
      CONSTRAINT = 'provider_invoice_items_same_provider';
  END IF;
  IF v_invoice.cancelled_at IS NOT NULL OR v_invoice.total = 0 THEN
    RAISE EXCEPTION 'nothing is owed on it' USING ERRCODE = '23514',
      CONSTRAINT = 'provider_invoice_items_owed';
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER provider_invoice_item_rules AFTER INSERT ON app.provider_invoice_items
  FOR EACH ROW EXECUTE FUNCTION app.tg_provider_invoice_item_rules();

CREATE FUNCTION app.tg_provider_invoice_sum() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF app.current_user_id() IS NULL AND current_user = 'labflow_owner' THEN RETURN NULL; END IF;
  UPDATE app.provider_invoices p SET total = p.total
   WHERE (p.tenant_id, p.id) IN (SELECT a.tenant_id, a.provider_invoice_id FROM added a);
  RETURN NULL;
END
$$;
CREATE TRIGGER provider_invoice_sum AFTER INSERT ON app.provider_invoice_items
  REFERENCING NEW TABLE AS added
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_provider_invoice_sum();

-- 3. What is billed stands ------------------------------------------------------------------------
-- Prices, discounts, orders, who pays and cancelling (REQ-PRV-04, W-15).
CREATE FUNCTION app.tg_billed_stands() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_invoice uuid;
BEGIN
  IF app.current_user_id() IS NULL AND current_user = 'labflow_owner' THEN RETURN NULL; END IF;
  IF TG_TABLE_NAME = 'invoices' THEN
    IF (NEW.total, NEW.payment_mode, NEW.bill_to_provider_id, NEW.cancelled_at)
       IS NOT DISTINCT FROM
       (OLD.total, OLD.payment_mode, OLD.bill_to_provider_id, OLD.cancelled_at) THEN
      RETURN NULL;
    END IF;
    v_invoice := NEW.id;
  ELSIF TG_TABLE_NAME = 'invoice_adjustments' THEN
    v_invoice := NEW.invoice_id;
  ELSE
    -- orders, visit_payer_changes. They take turns with billing it.
    SELECT n.id INTO v_invoice FROM app.invoices n
     WHERE n.tenant_id = NEW.tenant_id AND n.visit_id = NEW.visit_id FOR NO KEY UPDATE;
  END IF;
  IF EXISTS (SELECT 1 FROM app.provider_invoice_items i
              WHERE i.tenant_id = NEW.tenant_id AND i.invoice_id = v_invoice AND i.live) THEN
    RAISE EXCEPTION 'it is on a provider invoice' USING ERRCODE = '23514',
      CONSTRAINT = 'invoices_billed';
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER billed_stands AFTER UPDATE ON app.invoices
  FOR EACH ROW EXECUTE FUNCTION app.tg_billed_stands();
CREATE TRIGGER billed_stands AFTER INSERT ON app.invoice_adjustments
  FOR EACH ROW EXECUTE FUNCTION app.tg_billed_stands();
CREATE TRIGGER billed_stands AFTER INSERT ON app.visit_payer_changes
  FOR EACH ROW EXECUTE FUNCTION app.tg_billed_stands();
CREATE TRIGGER billed_stands AFTER UPDATE OF cancelled_at ON app.orders
  FOR EACH ROW EXECUTE FUNCTION app.tg_billed_stands();

-- 4. A new patient invoice is the sum of its lines (SEC-C-77) ------------------------------------------
-- Looked at when the transaction ends, because its lines come after it.
CREATE FUNCTION app.tg_new_invoice_adds_up() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF app.current_user_id() IS NULL AND current_user = 'labflow_owner' THEN RETURN NULL; END IF;
  IF EXISTS (SELECT 1 FROM app.invoices n
              WHERE n.tenant_id = NEW.tenant_id AND n.id = NEW.id
                AND n.cancelled_at IS NULL
                AND n.total + n.discount <> app.invoice_sum(n.tenant_id, n.id)) THEN
    RAISE EXCEPTION 'the lines add up to something else' USING ERRCODE = '23514',
      CONSTRAINT = 'invoices_add_up';
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER new_invoice_adds_up AFTER INSERT ON app.invoices
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION app.tg_new_invoice_adds_up();
REVOKE ALL ON FUNCTION app.tg_new_invoice_adds_up() FROM PUBLIC;

-- 5. Its status, worked out when read, like a patient invoice's -------------------------------------
CREATE FUNCTION app.provider_invoice_status(p app.provider_invoices, p_today date) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog
  AS $$
  SELECT CASE
    WHEN p.cancelled_at IS NOT NULL THEN 'cancelled'
    WHEN p.due_date < p_today THEN 'overdue'
    ELSE 'issued' END
$$;

REVOKE ALL ON FUNCTION app.tg_provider_invoice_stamp(), app.tg_provider_invoice_rules(),
  app.tg_provider_invoice_not_empty(), app.tg_provider_invoice_item_stamp(),
  app.tg_provider_invoice_item_rules(), app.tg_provider_invoice_sum(), app.tg_billed_stands(),
  app.provider_invoice_status(app.provider_invoices, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.provider_invoice_status(app.provider_invoices, date) TO labflow_app;
