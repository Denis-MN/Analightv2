-- P1-12g: the daily money check (D-125, SEC-C-82, D-128). REQ-FIN-06, REQ-FIN-07.
--
-- Every active Lab Admin gets one email after a day with voided payments, write offs or
-- cancelled orders. This table remembers which days were told, so no day is told twice
-- and a day missed while the worker was down is still told. What happened is not kept
-- here: it is worked out from the payments, invoices and orders each time.

CREATE TABLE app.daily_money_emails (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  -- A day in the lab's own time zone.
  day date NOT NULL,
  told_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT daily_money_emails_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT daily_money_emails_once UNIQUE (tenant_id, day)
);
SELECT platform.apply_tenant_rls('app.daily_money_emails');
REVOKE UPDATE ON app.daily_money_emails FROM labflow_app;

-- A day that isn't over can't be marked as told: what comes after would go unseen.
CREATE FUNCTION app.tg_daily_money_over() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF NEW.day >= app.lab_today(NEW.tenant_id) THEN
    RAISE EXCEPTION 'the day is not over' USING ERRCODE = '23514',
      CONSTRAINT = 'daily_money_emails_over';
  END IF;
  NEW.told_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER daily_money_over BEFORE INSERT ON app.daily_money_emails
  FOR EACH ROW EXECUTE FUNCTION app.tg_daily_money_over();
REVOKE ALL ON FUNCTION app.tg_daily_money_over() FROM PUBLIC;

CREATE INDEX payments_voided ON app.payments (tenant_id, voided_at) WHERE voided_at IS NOT NULL;
CREATE INDEX invoices_cancelled ON app.invoices (tenant_id, cancelled_at)
  WHERE cancelled_at IS NOT NULL;
CREATE INDEX orders_cancelled ON app.orders (tenant_id, cancelled_at)
  WHERE cancelled_at IS NOT NULL;
CREATE INDEX invoice_adjustments_made ON app.invoice_adjustments (tenant_id, made_at);
CREATE INDEX visit_payer_changes_made ON app.visit_payer_changes (tenant_id, made_at);

-- Every hour, because labs can be in different time zones. Late by 3 hours is an alert.
INSERT INTO jobs.upkeep (topic, run_at, max_age, next_due)
  VALUES ('upkeep.money', NULL, '3 hours', jobs.next_slot(NULL));
