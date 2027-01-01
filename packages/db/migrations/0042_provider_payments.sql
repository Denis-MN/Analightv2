-- P1-13b: what a provider pays on its invoice. REQ-PRV-06, REQ-FIN-05, REQ-FIN-06,
-- REQ-FIN-07, SEC-B-38, CR-02, W-35.
--
-- A payment is on one patient invoice, or on one provider invoice. One on a provider
-- invoice is split over the patient invoices on it, to the last cent. So every patient
-- invoice knows what is paid on it, and no money is ever without a place. A split can be
-- made again, with a reason. What it was stays.

-- 1. The payment -------------------------------------------------------------------------------
ALTER TABLE app.payments ALTER COLUMN invoice_id DROP NOT NULL;
ALTER TABLE app.payments ADD COLUMN provider_invoice_id uuid;
ALTER TABLE app.payments ADD CONSTRAINT payments_provider_invoice_fk
  FOREIGN KEY (tenant_id, provider_invoice_id)
  REFERENCES app.provider_invoices (tenant_id, id) ON DELETE RESTRICT;
-- On one of them. Never on both: the rules below.
ALTER TABLE app.payments ADD CONSTRAINT payments_on_something CHECK (
  num_nonnulls(invoice_id, provider_invoice_id) > 0);
ALTER TABLE app.payments DROP CONSTRAINT payments_method;
-- Providers pay by cheque, bank or M-Pesa, and always with its number (REQ-PRV-06).
ALTER TABLE app.payments ADD CONSTRAINT payments_method CHECK (
  CASE WHEN provider_invoice_id IS NULL THEN method IN ('cash', 'mpesa', 'card', 'bank')
       ELSE method IN ('cheque', 'bank', 'mpesa') AND reference IS NOT NULL END);
CREATE INDEX payments_provider_invoice ON app.payments (tenant_id, provider_invoice_id)
  WHERE provider_invoice_id IS NOT NULL;

ALTER TABLE app.provider_invoices ADD COLUMN amount_paid numeric(14, 2) NOT NULL DEFAULT 0;
ALTER TABLE app.provider_invoices ADD CONSTRAINT provider_invoices_paid_within_total
  CHECK (amount_paid BETWEEN 0 AND total);
ALTER TABLE app.provider_invoices ADD CONSTRAINT provider_invoices_cancelled_unpaid
  CHECK (cancelled_at IS NULL OR amount_paid = 0);

-- 2. How it is split ------------------------------------------------------------------------------
CREATE TABLE app.payment_splits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  payment_id uuid NOT NULL,
  invoice_id uuid NOT NULL,
  amount numeric(12, 2) NOT NULL,
  -- 1 when the payment is written down. Each change of the split is the next one.
  round integer NOT NULL,
  -- Why it was changed. null on the first.
  reason text,
  made_by uuid NOT NULL,
  made_at timestamptz NOT NULL DEFAULT now(),
  -- The last round of a payment that isn't voided.
  live boolean NOT NULL DEFAULT true,
  CONSTRAINT payment_splits_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT payment_splits_payment_fk FOREIGN KEY (tenant_id, payment_id)
    REFERENCES app.payments (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT payment_splits_invoice_fk FOREIGN KEY (tenant_id, invoice_id)
    REFERENCES app.invoices (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT payment_splits_amount CHECK (amount > 0),
  CONSTRAINT payment_splits_round CHECK (round > 0),
  CONSTRAINT payment_splits_reason CHECK (length(reason) BETWEEN 3 AND 200),
  CONSTRAINT payment_splits_once UNIQUE (tenant_id, payment_id, round, invoice_id)
);
SELECT platform.apply_tenant_rls('app.payment_splits');
REVOKE UPDATE ON app.payment_splits FROM labflow_app;
GRANT UPDATE (live) ON app.payment_splits TO labflow_app;
-- The daily money check looks for changes of a day.
CREATE INDEX payment_splits_changed ON app.payment_splits (tenant_id, made_at) WHERE round > 1;
CREATE INDEX payment_splits_invoice ON app.payment_splits (tenant_id, invoice_id) WHERE live;

-- 3. Everyone who touches a provider invoice's money takes turns on it, and then on the
-- patient invoices ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.tg_payment_stamp() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  PERFORM 1 FROM app.provider_invoices p
   WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.provider_invoice_id FOR NO KEY UPDATE;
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

-- As in 0039, and one on a provider invoice.
CREATE OR REPLACE FUNCTION app.tg_payment_applies() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_invoice app.invoices;
  v_on app.provider_invoices;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.voided_at IS NOT NULL OR NEW.voided_at IS NULL THEN
      RAISE EXCEPTION 'a payment can only be voided, once' USING ERRCODE = '23514',
        CONSTRAINT = 'payments_step';
    END IF;
  -- Nobody at work: only the owner, for the data migration (architecture/09).
  ELSIF app.current_user_id() IS NOT NULL OR current_user <> 'labflow_owner' THEN
    IF num_nonnulls(NEW.invoice_id, NEW.provider_invoice_id) <> 1 THEN
      RAISE EXCEPTION 'on one invoice only' USING ERRCODE = '23514',
        CONSTRAINT = 'payments_on_one';
    END IF;
    IF NEW.provider_invoice_id IS NOT NULL THEN
      SELECT * INTO v_on FROM app.provider_invoices p
       WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.provider_invoice_id;
      IF v_on.cancelled_at IS NOT NULL THEN
        RAISE EXCEPTION 'the provider invoice is cancelled' USING ERRCODE = '23514',
          CONSTRAINT = 'provider_invoices_step';
      END IF;
      IF NEW.paid_on NOT BETWEEN v_on.issue_date - 31 AND app.lab_today(NEW.tenant_id) THEN
        RAISE EXCEPTION 'not a day this can be paid on' USING ERRCODE = '23514',
          CONSTRAINT = 'payments_paid_on';
      END IF;
    ELSE
      SELECT * INTO v_invoice FROM app.invoices n
       WHERE n.tenant_id = NEW.tenant_id AND n.id = NEW.invoice_id FOR NO KEY UPDATE;
      -- A credit invoice is paid through the provider's.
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
  END IF;
  IF NEW.provider_invoice_id IS NULL THEN
    UPDATE app.invoices SET total = total
     WHERE tenant_id = NEW.tenant_id AND id = NEW.invoice_id;
  ELSE
    UPDATE app.provider_invoices SET total = total
     WHERE tenant_id = NEW.tenant_id AND id = NEW.provider_invoice_id;
    IF NEW.voided_at IS NOT NULL THEN
      UPDATE app.payment_splits SET live = live
       WHERE tenant_id = NEW.tenant_id AND payment_id = NEW.id AND live;
    END IF;
  END IF;
  RETURN NULL;
END
$$;

CREATE FUNCTION app.tg_payment_split_stamp() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF app.current_user_id() IS NULL AND current_user = 'labflow_owner' THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' THEN
    NEW.live := OLD.live
      AND EXISTS (SELECT 1 FROM app.payments y
                   WHERE y.tenant_id = NEW.tenant_id AND y.id = NEW.payment_id
                     AND y.voided_at IS NULL)
      AND NOT EXISTS (SELECT 1 FROM app.payment_splits s
                       WHERE s.tenant_id = NEW.tenant_id AND s.payment_id = NEW.payment_id
                         AND s.round > NEW.round);
    RETURN NEW;
  END IF;
  PERFORM 1 FROM app.provider_invoices p
    JOIN app.payments y ON y.tenant_id = p.tenant_id AND y.provider_invoice_id = p.id
   WHERE y.tenant_id = NEW.tenant_id AND y.id = NEW.payment_id FOR NO KEY UPDATE OF p;
  PERFORM 1 FROM app.invoices n
   WHERE n.tenant_id = NEW.tenant_id AND n.id = NEW.invoice_id FOR NO KEY UPDATE;
  NEW.made_at := now();
  NEW.made_by := coalesce(app.current_user_id(), NEW.made_by);
  NEW.live := true;
  -- now() is when the transaction began, so one round is what one transaction wrote.
  NEW.round := coalesce((
    SELECT max(s.round) + CASE WHEN max(s.made_at) = now() THEN 0 ELSE 1 END
      FROM app.payment_splits s
     WHERE s.tenant_id = NEW.tenant_id AND s.payment_id = NEW.payment_id), 1);
  IF NEW.round = 1 THEN NEW.reason := NULL; END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER payment_split_stamp BEFORE INSERT OR UPDATE ON app.payment_splits
  FOR EACH ROW EXECUTE FUNCTION app.tg_payment_split_stamp();

-- Only between the patient invoices of this one provider invoice (SEC-B-38).
CREATE FUNCTION app.tg_payment_split_rules() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF app.current_user_id() IS NULL AND current_user = 'labflow_owner' THEN RETURN NULL; END IF;
  IF NOT EXISTS (
       SELECT 1 FROM app.payments y
         JOIN app.provider_invoice_items i ON i.tenant_id = y.tenant_id
          AND i.provider_invoice_id = y.provider_invoice_id
        WHERE y.tenant_id = NEW.tenant_id AND y.id = NEW.payment_id
          AND i.invoice_id = NEW.invoice_id AND i.live) THEN
    RAISE EXCEPTION 'not on the provider invoice that is paid' USING ERRCODE = '23514',
      CONSTRAINT = 'payment_splits_same_invoice';
  END IF;
  IF NEW.round > 1 AND NEW.reason IS NULL THEN
    RAISE EXCEPTION 'a change needs a reason' USING ERRCODE = '23514',
      CONSTRAINT = 'payment_splits_why';
  END IF;
  IF EXISTS (SELECT 1 FROM app.payments y
              WHERE y.tenant_id = NEW.tenant_id AND y.id = NEW.payment_id
                AND y.voided_at IS NOT NULL) THEN
    RAISE EXCEPTION 'the payment is voided' USING ERRCODE = '23514',
      CONSTRAINT = 'payments_step';
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER payment_split_rules AFTER INSERT ON app.payment_splits
  FOR EACH ROW EXECUTE FUNCTION app.tg_payment_split_rules();

-- The round before stops counting, and every patient invoice in either adds up again.
CREATE FUNCTION app.tg_payment_split_applies() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF app.current_user_id() IS NULL AND current_user = 'labflow_owner' THEN RETURN NULL; END IF;
  IF TG_OP = 'INSERT' THEN
    UPDATE app.payment_splits s SET live = s.live
     WHERE s.live AND EXISTS (
       SELECT 1 FROM changed c
        WHERE c.tenant_id = s.tenant_id AND c.payment_id = s.payment_id AND c.round > s.round);
  END IF;
  UPDATE app.invoices n SET total = n.total
   WHERE (n.tenant_id, n.id) IN (SELECT c.tenant_id, c.invoice_id FROM changed c);
  RETURN NULL;
END
$$;
CREATE TRIGGER payment_split_added AFTER INSERT ON app.payment_splits
  REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_payment_split_applies();
CREATE TRIGGER payment_split_ended AFTER UPDATE ON app.payment_splits
  REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_payment_split_applies();

-- Looked at when the transaction ends: all of a payment is split, no more and no less.
CREATE FUNCTION app.tg_payment_split_adds_up() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_payment uuid := CASE TG_TABLE_NAME WHEN 'payments' THEN NEW.id
                         ELSE (to_jsonb(NEW) ->> 'payment_id')::uuid END;
BEGIN
  IF app.current_user_id() IS NULL AND current_user = 'labflow_owner' THEN RETURN NULL; END IF;
  IF EXISTS (SELECT 1 FROM app.payments y
              WHERE y.tenant_id = NEW.tenant_id AND y.id = v_payment
                AND y.provider_invoice_id IS NOT NULL AND y.voided_at IS NULL
                AND y.amount <> (SELECT coalesce(sum(s.amount), 0) FROM app.payment_splits s
                                  WHERE s.tenant_id = y.tenant_id AND s.payment_id = y.id
                                    AND s.live)) THEN
    RAISE EXCEPTION 'the split is not the payment' USING ERRCODE = '23514',
      CONSTRAINT = 'payment_splits_add_up';
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER payment_split_adds_up AFTER INSERT ON app.payments
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION app.tg_payment_split_adds_up();
CREATE CONSTRAINT TRIGGER payment_split_adds_up AFTER INSERT ON app.payment_splits
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION app.tg_payment_split_adds_up();

-- 4. The sums ----------------------------------------------------------------------------------
-- As in 0037, and what providers paid for it.
CREATE OR REPLACE FUNCTION app.tg_invoice_stamp() RETURNS trigger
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
     WHERE p.tenant_id = NEW.tenant_id AND p.invoice_id = NEW.id AND p.voided_at IS NULL) + (
    SELECT coalesce(sum(s.amount), 0) FROM app.payment_splits s
     WHERE s.tenant_id = NEW.tenant_id AND s.invoice_id = NEW.id AND s.live);
  IF NEW.cancelled_at IS NOT NULL THEN
    NEW.cancelled_at := now();
    NEW.cancelled_by := coalesce(app.current_user_id(), NEW.cancelled_by);
  END IF;
  RETURN NEW;
END
$$;

-- As in 0041, and what is paid on it.
CREATE OR REPLACE FUNCTION app.tg_provider_invoice_stamp() RETURNS trigger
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
    NEW.amount_paid := 0;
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
  NEW.amount_paid := (
    SELECT coalesce(sum(y.amount), 0) FROM app.payments y
     WHERE y.tenant_id = NEW.tenant_id AND y.provider_invoice_id = NEW.id
       AND y.voided_at IS NULL);
  IF NEW.cancelled_at IS NOT NULL THEN
    NEW.cancelled_at := now();
    NEW.cancelled_by := coalesce(app.current_user_id(), NEW.cancelled_by);
  END IF;
  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION app.provider_invoice_status(p app.provider_invoices, p_today date)
  RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog
  AS $$
  SELECT CASE
    WHEN p.cancelled_at IS NOT NULL THEN 'cancelled'
    WHEN p.amount_paid >= p.total THEN 'paid'
    WHEN p.due_date < p_today THEN 'overdue'
    WHEN p.amount_paid > 0 THEN 'partially_paid'
    ELSE 'issued' END
$$;

REVOKE ALL ON FUNCTION app.tg_payment_split_stamp(), app.tg_payment_split_rules(),
  app.tg_payment_split_applies(), app.tg_payment_split_adds_up() FROM PUBLIC;
