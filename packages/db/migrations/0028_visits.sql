-- 0028 Visits, orders and their invoice (P1-08a). REQ-ORD-01 to 05, REQ-ORD-07,
-- REQ-PRV-02, REQ-PRV-03, REQ-PAT-08, REQ-FIN-03, ADR-008, ADR-010, D-23, D-29,
-- D-87, D-105. Runs as labflow_owner. Forward only.
--
-- One visit holds what was ordered and the one invoice for it, saved together.
-- The API can add these rows and read them. It can't change or delete them. Each
-- later step (results, payments, cancelling) grants the one change it needs.

-- 1. Visit numbers: VIS-2026-0001, per lab and per year --------------------------------
ALTER TABLE app.tenant_counters DROP CONSTRAINT tenant_counters_kind;
ALTER TABLE app.tenant_counters ADD CONSTRAINT tenant_counters_kind CHECK (
  kind IN ('patient', 'visit', 'invoice', 'provider_invoice', 'report'));
CREATE OR REPLACE FUNCTION app.document_number(
  p_kind text, p_prefix text, p_period integer, p_value integer)
  RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog
  AS $$
  SELECT CASE p_kind
           WHEN 'patient' THEN p_prefix
           WHEN 'visit' THEN 'VIS-' || p_period
           WHEN 'invoice' THEN 'INV-' || p_period
           WHEN 'provider_invoice' THEN 'PRV-' || p_period
           WHEN 'report' THEN 'RPT-' || p_period
         END || '-' || lpad(p_value::text, greatest(4, length(p_value::text)), '0')
$$;

-- 2. Visits ------------------------------------------------------------------------------
CREATE TABLE app.visits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  visit_number text NOT NULL,
  patient_id uuid NOT NULL,
  -- null: the patient walked in.
  booking_id uuid,
  opened_by uuid NOT NULL,
  opened_at timestamptz NOT NULL DEFAULT now(),
  -- The age on this day picks the reference range (REQ-LAB-03).
  collected_at timestamptz NOT NULL,
  -- Who asked for the tests, as printed on the report. null: the patient (Self).
  -- For a provider, its name on that day. This never decides who pays (REQ-PRV-03).
  requested_by text,
  requested_by_provider_id uuid,
  facility text,
  payment_mode text NOT NULL,
  -- Credit only. The whole visit is billed to it, no co-pay (REQ-PRV-02).
  bill_to_provider_id uuid,
  provider_member_number text,
  -- The patient asked that the provider who requested the tests doesn't get them
  -- in the portal (D-87).
  withhold_from_provider boolean NOT NULL DEFAULT false,
  CONSTRAINT visits_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT visits_number_key UNIQUE (tenant_id, visit_number),
  -- Deferrable only so that the keys to the other tables are checked first: the
  -- isolation suite proves each of them with a second row.
  CONSTRAINT visits_booking_key UNIQUE (tenant_id, booking_id) DEFERRABLE,
  CONSTRAINT visits_patient_fk FOREIGN KEY (tenant_id, patient_id)
    REFERENCES app.patients (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT visits_booking_fk FOREIGN KEY (tenant_id, booking_id)
    REFERENCES app.bookings (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT visits_requested_by_fk FOREIGN KEY (tenant_id, requested_by_provider_id)
    REFERENCES app.providers (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT visits_bill_to_fk FOREIGN KEY (tenant_id, bill_to_provider_id)
    REFERENCES app.providers (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT visits_collected CHECK (collected_at <= opened_at),
  CONSTRAINT visits_requested_by CHECK (
    CASE WHEN requested_by IS NULL THEN requested_by_provider_id IS NULL AND facility IS NULL
         ELSE length(requested_by) BETWEEN 1 AND 200 END),
  CONSTRAINT visits_facility CHECK (length(facility) BETWEEN 1 AND 200),
  CONSTRAINT visits_payment CHECK (
    CASE payment_mode
      WHEN 'cash' THEN bill_to_provider_id IS NULL AND provider_member_number IS NULL
      WHEN 'credit' THEN bill_to_provider_id IS NOT NULL
      ELSE false END),
  CONSTRAINT visits_member_number CHECK (length(provider_member_number) BETWEEN 1 AND 40),
  CONSTRAINT visits_withhold CHECK (
    NOT withhold_from_provider
    OR (payment_mode = 'credit' AND requested_by_provider_id IS NOT NULL))
);
SELECT platform.apply_tenant_rls('app.visits');
REVOKE UPDATE ON app.visits FROM labflow_app;
CREATE INDEX visits_patient ON app.visits (tenant_id, patient_id, opened_at DESC);
CREATE INDEX visits_newest ON app.visits (tenant_id, opened_at DESC);

CREATE FUNCTION app.tg_visit_rules() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_patient record;
BEGIN
  SELECT p.deactivated_at IS NULL AS active,
         NOT p.birth_estimated
           AND (NEW.collected_at AT TIME ZONE t.timezone)::date < p.birth_date AS unborn
    INTO v_patient
    FROM app.patients p JOIN app.tenants t ON t.id = p.tenant_id
   WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.patient_id;
  IF NOT v_patient.active THEN
    RAISE EXCEPTION 'the patient is deactivated' USING ERRCODE = '23514',
      CONSTRAINT = 'visits_patient_active';
  END IF;
  IF v_patient.unborn THEN
    RAISE EXCEPTION 'collected before the patient was born' USING ERRCODE = '23514',
      CONSTRAINT = 'visits_collected_after_birth';
  END IF;
  -- The API also asks that it is arrived.
  IF NEW.booking_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM app.bookings b
        WHERE b.tenant_id = NEW.tenant_id AND b.id = NEW.booking_id
          AND b.patient_id = NEW.patient_id AND b.status <> 'cancelled') THEN
    RAISE EXCEPTION 'not a booking of this patient, or a cancelled one' USING ERRCODE = '23514',
      CONSTRAINT = 'visits_booking_patient';
  END IF;
  IF EXISTS (SELECT 1 FROM app.providers p
              WHERE p.tenant_id = NEW.tenant_id AND p.deactivated_at IS NOT NULL
                AND p.id IN (NEW.bill_to_provider_id, NEW.requested_by_provider_id)) THEN
    RAISE EXCEPTION 'the provider is inactive' USING ERRCODE = '23514',
      CONSTRAINT = 'visits_provider_active';
  END IF;
  RETURN NULL;
END
$$;
-- AFTER, so row level security and the foreign keys speak first.
CREATE TRIGGER visit_rules AFTER INSERT ON app.visits
  FOR EACH ROW EXECUTE FUNCTION app.tg_visit_rules();

-- 3. What was ordered: a test, or a package. One line in the cart and on the invoice -----
CREATE TABLE app.orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  visit_id uuid NOT NULL,
  catalog_item_id uuid NOT NULL,
  -- As in the catalogue on that day (REQ-CAT-05).
  code text NOT NULL,
  name text NOT NULL,
  is_package boolean NOT NULL,
  sort_order integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT orders_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT orders_once UNIQUE (tenant_id, visit_id, catalog_item_id),
  CONSTRAINT orders_visit_fk FOREIGN KEY (tenant_id, visit_id)
    REFERENCES app.visits (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT orders_item_fk FOREIGN KEY (tenant_id, catalog_item_id)
    REFERENCES app.catalog_items (tenant_id, id) ON DELETE RESTRICT
);
SELECT platform.apply_tenant_rls('app.orders');
REVOKE UPDATE ON app.orders FROM labflow_app;

-- 4. What the bench does: one row for a test, one for each test in a package ---------------
CREATE TABLE app.order_tests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  order_id uuid NOT NULL,
  catalog_item_id uuid NOT NULL,
  -- The test on that day: code, name, kind, unit, category, explanation,
  -- turnaround and ranges. A later change in the catalogue never touches it.
  snapshot jsonb NOT NULL,
  specimen text NOT NULL,
  sort_order integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT order_tests_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT order_tests_once UNIQUE (tenant_id, order_id, catalog_item_id),
  CONSTRAINT order_tests_order_fk FOREIGN KEY (tenant_id, order_id)
    REFERENCES app.orders (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT order_tests_item_fk FOREIGN KEY (tenant_id, catalog_item_id)
    REFERENCES app.catalog_items (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT order_tests_snapshot CHECK (snapshot ?& ARRAY['code', 'name', 'kind', 'ranges']),
  CONSTRAINT order_tests_specimen CHECK (length(specimen) BETWEEN 1 AND 60)
);
SELECT platform.apply_tenant_rls('app.order_tests');
REVOKE UPDATE ON app.order_tests FROM labflow_app;
CREATE INDEX order_tests_item ON app.order_tests (tenant_id, catalog_item_id);

-- 5. The invoice ----------------------------------------------------------------------------
CREATE TABLE app.invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  invoice_number text NOT NULL,
  visit_id uuid NOT NULL,
  -- As on the visit.
  payment_mode text NOT NULL,
  bill_to_provider_id uuid,
  status text NOT NULL DEFAULT 'pending',
  issue_date date NOT NULL,
  -- Credit: null. The provider invoice it goes on has the date (P1-13).
  due_date date,
  total numeric(14, 2) NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT invoices_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT invoices_number_key UNIQUE (tenant_id, invoice_number),
  CONSTRAINT invoices_one_per_visit UNIQUE (tenant_id, visit_id) DEFERRABLE,
  CONSTRAINT invoices_visit_fk FOREIGN KEY (tenant_id, visit_id)
    REFERENCES app.visits (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT invoices_bill_to_fk FOREIGN KEY (tenant_id, bill_to_provider_id)
    REFERENCES app.providers (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT invoices_payment CHECK (
    CASE payment_mode
      WHEN 'cash' THEN bill_to_provider_id IS NULL AND due_date IS NOT NULL
      WHEN 'credit' THEN bill_to_provider_id IS NOT NULL AND due_date IS NULL
      ELSE false END),
  CONSTRAINT invoices_status CHECK (
    status IN ('pending', 'sent', 'partially_paid', 'paid', 'overdue', 'cancelled')),
  CONSTRAINT invoices_due CHECK (due_date >= issue_date),
  CONSTRAINT invoices_total CHECK (total >= 0)
);
SELECT platform.apply_tenant_rls('app.invoices');
REVOKE UPDATE ON app.invoices FROM labflow_app;
CREATE INDEX invoices_newest ON app.invoices (tenant_id, issue_date DESC);

-- One line for each order. The tests in a package have none (REQ-ORD-03).
CREATE TABLE app.invoice_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  invoice_id uuid NOT NULL,
  order_id uuid NOT NULL,
  -- Never a result (REQ-ACC-23).
  code text NOT NULL,
  description text NOT NULL,
  -- The catalogue's price that day, and what this invoice asks. They differ once
  -- Finance agrees another price (REQ-PRV-04, P1-12).
  list_price numeric(12, 2) NOT NULL,
  price numeric(12, 2) NOT NULL,
  sort_order integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT invoice_lines_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT invoice_lines_one_per_order UNIQUE (tenant_id, order_id) DEFERRABLE,
  CONSTRAINT invoice_lines_invoice_fk FOREIGN KEY (tenant_id, invoice_id)
    REFERENCES app.invoices (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT invoice_lines_order_fk FOREIGN KEY (tenant_id, order_id)
    REFERENCES app.orders (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT invoice_lines_prices CHECK (list_price >= 0 AND price >= 0)
);
SELECT platform.apply_tenant_rls('app.invoice_lines');
REVOKE UPDATE ON app.invoice_lines FROM labflow_app;
CREATE INDEX invoice_lines_invoice ON app.invoice_lines (tenant_id, invoice_id);

REVOKE ALL ON FUNCTION app.tg_visit_rules() FROM PUBLIC;
