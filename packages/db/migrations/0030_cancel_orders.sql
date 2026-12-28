-- 0030 Cancelling an order (P1-08d). REQ-ORD-06, REQ-FIN-07, D-23, D-114. Runs as
-- labflow_owner. Forward only.
--
-- A cancelled order stays on the visit, with who, when and why. Its line no longer
-- counts on the invoice. When none is left, the invoice is cancelled too. A test in a
-- package has no order of its own, so it can't be cancelled alone.
--
-- Every order is still pending today: results come with P1-09, which must then refuse
-- to cancel an order that has any. P1-12 adds the steps for payments.

-- 1. Orders ------------------------------------------------------------------------------
ALTER TABLE app.orders
  ADD COLUMN cancelled_at timestamptz,
  ADD COLUMN cancelled_by uuid,
  ADD COLUMN cancel_reason text,
  ADD CONSTRAINT orders_cancelled CHECK (
    (cancelled_at IS NULL) = (cancelled_by IS NULL)
    AND (cancelled_at IS NULL) = (cancel_reason IS NULL)),
  ADD CONSTRAINT orders_cancel_reason CHECK (length(cancel_reason) BETWEEN 3 AND 200);
GRANT UPDATE (cancelled_at, cancelled_by, cancel_reason) ON app.orders TO labflow_app;

CREATE FUNCTION app.tg_order_cancels() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF OLD.cancelled_at IS NOT NULL OR NEW.cancelled_at IS NULL THEN
    RAISE EXCEPTION 'an order can only be cancelled, once' USING ERRCODE = '23514',
      CONSTRAINT = 'orders_step';
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER order_cancels AFTER UPDATE ON app.orders
  FOR EACH ROW EXECUTE FUNCTION app.tg_order_cancels();

-- 2. The invoice -------------------------------------------------------------------------
ALTER TABLE app.invoices
  ADD COLUMN cancelled_at timestamptz,
  ADD COLUMN cancelled_by uuid,
  ADD COLUMN cancel_reason text,
  ADD CONSTRAINT invoices_cancelled CHECK (
    (cancelled_at IS NOT NULL) = (status = 'cancelled')
    AND (cancelled_at IS NULL) = (cancelled_by IS NULL)
    AND (cancelled_at IS NULL) = (cancel_reason IS NULL)),
  ADD CONSTRAINT invoices_cancel_reason CHECK (length(cancel_reason) BETWEEN 3 AND 200);
GRANT UPDATE (status, total, cancelled_at, cancelled_by, cancel_reason)
  ON app.invoices TO labflow_app;

-- The price of every order on the visit that isn't cancelled.
CREATE FUNCTION app.invoice_sum(p_tenant uuid, p_invoice uuid) RETURNS numeric
  LANGUAGE sql STABLE
  SET search_path = pg_catalog
  AS $$
  SELECT coalesce(sum(l.price), 0)
    FROM app.invoice_lines l
    JOIN app.orders o ON o.tenant_id = l.tenant_id AND o.id = l.order_id
   WHERE l.tenant_id = p_tenant AND l.invoice_id = p_invoice AND o.cancelled_at IS NULL
$$;

-- Nothing about an invoice changes yet, except that orders come off it. Once anything
-- is paid, or it is cancelled, it is fixed.
CREATE FUNCTION app.tg_invoice_rules() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF OLD.status NOT IN ('pending', 'sent', 'overdue')
     OR NEW.status NOT IN (OLD.status, 'cancelled') THEN
    RAISE EXCEPTION 'the invoice can''t take this step' USING ERRCODE = '23514',
      CONSTRAINT = 'invoices_step';
  END IF;
  IF NEW.total <> app.invoice_sum(NEW.tenant_id, NEW.id) THEN
    RAISE EXCEPTION 'the total is not the sum of the lines' USING ERRCODE = '23514',
      CONSTRAINT = 'invoices_total_of_lines';
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER invoice_rules AFTER UPDATE ON app.invoices
  FOR EACH ROW EXECUTE FUNCTION app.tg_invoice_rules();

-- 3. Both change together, or neither. Checked at commit, when both are written ------------
CREATE FUNCTION app.tg_order_on_invoice() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF NOT EXISTS (
       SELECT 1 FROM app.invoices n
        WHERE n.tenant_id = NEW.tenant_id AND n.visit_id = NEW.visit_id
          AND n.total = app.invoice_sum(n.tenant_id, n.id)
          AND (n.status = 'cancelled' OR EXISTS (
                SELECT 1 FROM app.orders o
                 WHERE o.tenant_id = n.tenant_id AND o.visit_id = n.visit_id
                   AND o.cancelled_at IS NULL))) THEN
    RAISE EXCEPTION 'the invoice doesn''t match the orders' USING ERRCODE = '23514',
      CONSTRAINT = 'orders_match_invoice';
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER order_on_invoice AFTER UPDATE ON app.orders
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION app.tg_order_on_invoice();

REVOKE ALL ON FUNCTION app.tg_order_cancels(), app.tg_invoice_rules(), app.tg_order_on_invoice(),
  app.invoice_sum(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.invoice_sum(uuid, uuid) TO labflow_app;
