-- 0037 Patient billing (P1-12a). REQ-FIN-02, REQ-FIN-04 to 07, REQ-PRV-04, D-23, D-114.
-- Runs as labflow_owner. Forward only.
--
-- What is written down: prices and discounts Finance agreed, and payments. They are only
-- ever added, and a payment can be voided once. Every sum on the invoice (discount, total,
-- amount paid) and its status follow from them, in the database. Nobody sets one.

-- 1. The invoice --------------------------------------------------------------------------
-- No stored status: one that changes at midnight would be wrong until a job ran.
ALTER TABLE app.invoices
  DROP CONSTRAINT invoices_cancelled,
  DROP COLUMN status,
  ADD COLUMN discount numeric(14, 2) NOT NULL DEFAULT 0,
  ADD COLUMN amount_paid numeric(14, 2) NOT NULL DEFAULT 0,
  -- Emailed or printed for the patient (D-46). Set with the PDF, a later part of P1-12.
  ADD COLUMN sent_at timestamptz,
  ADD CONSTRAINT invoices_cancelled CHECK (
    (cancelled_at IS NULL) = (cancelled_by IS NULL)
    AND (cancelled_at IS NULL) = (cancel_reason IS NULL)),
  ADD CONSTRAINT invoices_discount CHECK (discount >= 0),
  -- An overpayment is refused (W-15).
  ADD CONSTRAINT invoices_paid_within_total CHECK (amount_paid BETWEEN 0 AND total),
  ADD CONSTRAINT invoices_cancelled_unpaid CHECK (cancelled_at IS NULL OR amount_paid = 0);

CREATE FUNCTION app.lab_today(p_tenant uuid) RETURNS date
  LANGUAGE sql STABLE
  SET search_path = pg_catalog
  AS $$
  SELECT (now() AT TIME ZONE t.timezone)::date FROM app.tenants t WHERE t.id = p_tenant
$$;

-- p_today: app.lab_today() of the lab. Past the due date with anything owed is overdue,
-- also when part of it is paid. Nothing owed is paid, also for a total of 0.
CREATE FUNCTION app.invoice_status(n app.invoices, p_today date) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog
  AS $$
  SELECT CASE
    WHEN n.cancelled_at IS NOT NULL THEN 'cancelled'
    WHEN n.amount_paid >= n.total THEN 'paid'
    WHEN n.due_date < p_today THEN 'overdue'
    WHEN n.amount_paid > 0 THEN 'partially_paid'
    WHEN n.sent_at IS NOT NULL THEN 'sent'
    ELSE 'pending' END
$$;

-- 2. Prices and discounts agreed for one invoice. Never the catalogue (REQ-FIN-04) ---------
CREATE TABLE app.invoice_adjustments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  invoice_id uuid NOT NULL,
  -- 1, 2, 3 on each invoice. The last one of a line, or of the invoice, counts.
  number integer NOT NULL,
  -- price: of this line. The others are the discount on the whole invoice.
  kind text NOT NULL,
  invoice_line_id uuid,
  value numeric(12, 2) NOT NULL,
  -- Why the price changed, or the name of the discount.
  reason text,
  made_by uuid NOT NULL,
  made_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT invoice_adjustments_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT invoice_adjustments_number_key UNIQUE (tenant_id, invoice_id, number),
  CONSTRAINT invoice_adjustments_invoice_fk FOREIGN KEY (tenant_id, invoice_id)
    REFERENCES app.invoices (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT invoice_adjustments_line_fk FOREIGN KEY (tenant_id, invoice_line_id)
    REFERENCES app.invoice_lines (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT invoice_adjustments_kind CHECK (
    (kind = 'price') = (invoice_line_id IS NOT NULL)
    AND CASE kind
      WHEN 'price' THEN value >= 0
      WHEN 'discount_percent' THEN value > 0 AND value <= 100
      WHEN 'discount_amount' THEN value > 0
      WHEN 'discount_none' THEN value = 0
      ELSE false END),
  CONSTRAINT invoice_adjustments_reason CHECK (
    CASE WHEN kind = 'discount_none' THEN reason IS NULL
         ELSE reason IS NOT NULL AND length(reason) BETWEEN 3 AND 200 END)
);
SELECT platform.apply_tenant_rls('app.invoice_adjustments');
REVOKE UPDATE ON app.invoice_adjustments FROM labflow_app;

-- 3. Payments (REQ-FIN-05, REQ-FIN-06). One of a patient is for one invoice ---------------
CREATE TABLE app.payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  invoice_id uuid NOT NULL,
  amount numeric(12, 2) NOT NULL,
  method text NOT NULL,
  -- The M-Pesa code, or the number on the slip. Not from a person's document.
  reference text,
  paid_on date NOT NULL,
  recorded_by uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  voided_at timestamptz,
  voided_by uuid,
  void_reason text,
  CONSTRAINT payments_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT payments_invoice_fk FOREIGN KEY (tenant_id, invoice_id)
    REFERENCES app.invoices (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT payments_amount CHECK (amount > 0),
  CONSTRAINT payments_method CHECK (method IN ('cash', 'mpesa', 'card', 'bank')),
  CONSTRAINT payments_reference CHECK (length(reference) BETWEEN 1 AND 60),
  CONSTRAINT payments_mpesa CHECK (
    method <> 'mpesa' OR (reference IS NOT NULL AND reference ~ '^[A-Z0-9]{8,12}$')),
  CONSTRAINT payments_voided CHECK (
    (voided_at IS NULL) = (voided_by IS NULL) AND (voided_at IS NULL) = (void_reason IS NULL)),
  CONSTRAINT payments_void_reason CHECK (length(void_reason) BETWEEN 3 AND 200)
);
SELECT platform.apply_tenant_rls('app.payments');
REVOKE UPDATE ON app.payments FROM labflow_app;
GRANT UPDATE (voided_at, voided_by, void_reason) ON app.payments TO labflow_app;
CREATE INDEX payments_invoice ON app.payments (tenant_id, invoice_id);
CREATE INDEX payments_day ON app.payments (tenant_id, paid_on);
-- One code pays once in a lab. Voided, for example on the wrong invoice, it is free again.
CREATE UNIQUE INDEX payments_mpesa_once ON app.payments (tenant_id, reference)
  WHERE method = 'mpesa' AND voided_at IS NULL;

-- 4. The sums ---------------------------------------------------------------------------------
-- What the line asks: the last agreed price, or the catalogue's of that day.
CREATE FUNCTION app.tg_invoice_line_stamp() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  NEW.price := coalesce((
    SELECT a.value FROM app.invoice_adjustments a
     WHERE a.tenant_id = NEW.tenant_id AND a.invoice_line_id = NEW.id
     ORDER BY a.number DESC LIMIT 1), NEW.list_price);
  RETURN NEW;
END
$$;
CREATE TRIGGER invoice_line_stamp BEFORE INSERT OR UPDATE ON app.invoice_lines
  FOR EACH ROW EXECUTE FUNCTION app.tg_invoice_line_stamp();
GRANT UPDATE (price) ON app.invoice_lines TO labflow_app;

-- Any update of an invoice works its sums out again, whatever it was told.
CREATE FUNCTION app.tg_invoice_stamp() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_sum numeric;
  v_kind text;
  v_value numeric;
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.discount := 0;
    NEW.amount_paid := 0;
    NEW.sent_at := NULL;
    RETURN NEW;
  END IF;
  -- Fixed. The rules below refuse the update.
  IF OLD.cancelled_at IS NOT NULL THEN RETURN NEW; END IF;
  v_sum := app.invoice_sum(NEW.tenant_id, NEW.id);
  SELECT a.kind, a.value INTO v_kind, v_value
    FROM app.invoice_adjustments a
   WHERE a.tenant_id = NEW.tenant_id AND a.invoice_id = NEW.id AND a.invoice_line_id IS NULL
   ORDER BY a.number DESC LIMIT 1;
  -- Never more than the lines, so the total is never below 0.
  NEW.discount := CASE v_kind
    WHEN 'discount_percent' THEN round(v_sum * v_value / 100, 2)
    WHEN 'discount_amount' THEN least(v_value, v_sum)
    ELSE 0 END;
  NEW.total := v_sum - NEW.discount;
  NEW.amount_paid := (
    SELECT coalesce(sum(p.amount), 0) FROM app.payments p
     WHERE p.tenant_id = NEW.tenant_id AND p.invoice_id = NEW.id AND p.voided_at IS NULL);
  IF NEW.cancelled_at IS NOT NULL THEN
    NEW.cancelled_at := now();
    NEW.cancelled_by := coalesce(app.current_user_id(), NEW.cancelled_by);
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER invoice_stamp BEFORE INSERT OR UPDATE ON app.invoices
  FOR EACH ROW EXECUTE FUNCTION app.tg_invoice_stamp();
REVOKE UPDATE ON app.invoices FROM labflow_app;
GRANT UPDATE (total, cancelled_at, cancelled_by, cancel_reason) ON app.invoices TO labflow_app;

-- Was: nothing changes except that orders come off it (0030).
CREATE OR REPLACE FUNCTION app.tg_invoice_rules() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF OLD.cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION 'the invoice is cancelled' USING ERRCODE = '23514',
      CONSTRAINT = 'invoices_step';
  END IF;
  -- Prices, discounts and orders stand while any payment does.
  IF NEW.total <> OLD.total AND OLD.amount_paid > 0 AND NEW.amount_paid > 0 THEN
    RAISE EXCEPTION 'something is paid, so the total stands' USING ERRCODE = '23514',
      CONSTRAINT = 'invoices_paid_total';
  END IF;
  RETURN NULL;
END
$$;

-- As in 0030, and an invoice can now be cancelled while its orders go on (REQ-FIN-07).
CREATE OR REPLACE FUNCTION app.tg_order_on_invoice() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF NOT EXISTS (
       SELECT 1 FROM app.invoices n
        WHERE n.tenant_id = NEW.tenant_id AND n.visit_id = NEW.visit_id
          AND (n.cancelled_at IS NOT NULL
               OR n.total + n.discount = app.invoice_sum(n.tenant_id, n.id)
                  AND EXISTS (
                    SELECT 1 FROM app.orders o
                     WHERE o.tenant_id = n.tenant_id AND o.visit_id = n.visit_id
                       AND o.cancelled_at IS NULL))) THEN
    RAISE EXCEPTION 'the invoice doesn''t match the orders' USING ERRCODE = '23514',
      CONSTRAINT = 'orders_match_invoice';
  END IF;
  RETURN NULL;
END
$$;

-- 5. Writing one down -------------------------------------------------------------------------
CREATE FUNCTION app.tg_invoice_adjustment_stamp() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  NEW.made_at := now();
  NEW.made_by := coalesce(app.current_user_id(), NEW.made_by);
  -- They take turns on the invoice.
  PERFORM 1 FROM app.invoices n
   WHERE n.tenant_id = NEW.tenant_id AND n.id = NEW.invoice_id FOR NO KEY UPDATE;
  NEW.number := 1 + (SELECT count(*) FROM app.invoice_adjustments a
                      WHERE a.tenant_id = NEW.tenant_id AND a.invoice_id = NEW.invoice_id);
  RETURN NEW;
END
$$;
CREATE TRIGGER invoice_adjustment_stamp BEFORE INSERT ON app.invoice_adjustments
  FOR EACH ROW EXECUTE FUNCTION app.tg_invoice_adjustment_stamp();

CREATE FUNCTION app.tg_invoice_adjustment_applies() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.invoice_lines l
              WHERE l.tenant_id = NEW.tenant_id AND l.id = NEW.invoice_line_id
                AND l.invoice_id <> NEW.invoice_id) THEN
    RAISE EXCEPTION 'a line of another invoice' USING ERRCODE = '23514',
      CONSTRAINT = 'invoice_adjustments_own_line';
  END IF;
  IF EXISTS (SELECT 1 FROM app.invoice_lines l
               JOIN app.orders o ON o.tenant_id = l.tenant_id AND o.id = l.order_id
              WHERE l.tenant_id = NEW.tenant_id AND l.id = NEW.invoice_line_id
                AND o.cancelled_at IS NOT NULL) THEN
    RAISE EXCEPTION 'the order is cancelled' USING ERRCODE = '23514',
      CONSTRAINT = 'invoice_adjustments_line_live';
  END IF;
  UPDATE app.invoice_lines SET price = price
   WHERE tenant_id = NEW.tenant_id AND id = NEW.invoice_line_id;
  UPDATE app.invoices SET total = total
   WHERE tenant_id = NEW.tenant_id AND id = NEW.invoice_id;
  RETURN NULL;
END
$$;
-- AFTER, so row level security and the foreign keys speak first.
CREATE TRIGGER invoice_adjustment_applies AFTER INSERT ON app.invoice_adjustments
  FOR EACH ROW EXECUTE FUNCTION app.tg_invoice_adjustment_applies();

CREATE FUNCTION app.tg_payment_stamp() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.recorded_at := now();
    NEW.recorded_by := coalesce(app.current_user_id(), NEW.recorded_by);
  ELSIF OLD.voided_at IS NULL AND NEW.voided_at IS NOT NULL THEN
    NEW.voided_at := now();
    NEW.voided_by := coalesce(app.current_user_id(), NEW.voided_by);
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER payment_stamp BEFORE INSERT OR UPDATE ON app.payments
  FOR EACH ROW EXECUTE FUNCTION app.tg_payment_stamp();

CREATE FUNCTION app.tg_payment_applies() RETURNS trigger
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
     WHERE n.tenant_id = NEW.tenant_id AND n.id = NEW.invoice_id;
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
CREATE TRIGGER payment_applies AFTER INSERT OR UPDATE ON app.payments
  FOR EACH ROW EXECUTE FUNCTION app.tg_payment_applies();

REVOKE ALL ON FUNCTION app.lab_today(uuid), app.invoice_status(app.invoices, date),
  app.tg_invoice_line_stamp(), app.tg_invoice_stamp(), app.tg_invoice_adjustment_stamp(),
  app.tg_invoice_adjustment_applies(), app.tg_payment_stamp(), app.tg_payment_applies()
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.lab_today(uuid), app.invoice_status(app.invoices, date)
  TO labflow_app;
