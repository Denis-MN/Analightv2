-- 0031 Results (P1-09a). REQ-LAB-02, REQ-LAB-03, REQ-LAB-06, REQ-LAB-10, REQ-LAB-12,
-- REQ-ORD-06, D-04, ADR-009. Runs as labflow_owner. Forward only.
--
-- Every save is a new row. The API can add and read versions, never change or delete
-- one, so the history is what happened. The highest number is the result now, and a
-- test without a row is pending. Approving, sending back and amending (P1-10) add
-- tables of their own next to this one.
CREATE TABLE app.result_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  order_test_id uuid NOT NULL,
  version_no integer NOT NULL,
  -- As on the order's snapshot.
  kind text NOT NULL,
  -- As typed, so 4.0 stays 4.0. positive or negative for a binary test.
  result_value text NOT NULL,
  -- For trends and flags. Numbers only.
  numeric_value numeric(18, 6),
  -- Numbers with a range only.
  flag text,
  -- The one that gave the flag, whole. null: the test has none for this patient.
  range_used jsonb,
  -- Prints on the report. Plain text (REQ-LAB-12).
  note text,
  entered_by uuid NOT NULL,
  entered_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT result_versions_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT result_versions_number_key UNIQUE (tenant_id, order_test_id, version_no),
  CONSTRAINT result_versions_test_fk FOREIGN KEY (tenant_id, order_test_id)
    REFERENCES app.order_tests (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT result_versions_value CHECK (
    CASE kind
      WHEN 'number' THEN numeric_value IS NOT NULL
        AND result_value ~ '^-?[0-9]{1,12}(\.[0-9]{1,6})?$'
        AND result_value::numeric = numeric_value
      WHEN 'binary' THEN numeric_value IS NULL AND result_value IN ('positive', 'negative')
      WHEN 'text' THEN numeric_value IS NULL AND length(result_value) BETWEEN 1 AND 4000
      ELSE false END),
  CONSTRAINT result_versions_flag CHECK (
    flag IN ('critical_low', 'low', 'normal', 'high', 'critical_high')),
  CONSTRAINT result_versions_flag_of_range CHECK (
    (flag IS NULL) = (range_used IS NULL) AND (flag IS NULL OR kind = 'number')),
  CONSTRAINT result_versions_note CHECK (length(note) BETWEEN 1 AND 1000)
);
SELECT platform.apply_tenant_rls('app.result_versions');
REVOKE UPDATE ON app.result_versions FROM labflow_app;

-- When a test got its first result. null: pending. Set by the first version and by
-- nothing else, so the bench finds what is waiting without reading every result the
-- lab ever had.
ALTER TABLE app.order_tests ADD COLUMN entered_at timestamptz;
GRANT UPDATE (entered_at) ON app.order_tests TO labflow_app;
CREATE INDEX order_tests_pending ON app.order_tests (tenant_id, order_id) WHERE entered_at IS NULL;
CREATE INDEX order_tests_entered ON app.order_tests (tenant_id, entered_at)
  WHERE entered_at IS NOT NULL;

CREATE FUNCTION app.tg_order_test_entered() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.entered_at IS NULL THEN RETURN NULL; END IF;
  ELSIF OLD.entered_at IS NULL AND EXISTS (
          SELECT 1 FROM app.result_versions r
           WHERE r.tenant_id = NEW.tenant_id AND r.order_test_id = NEW.id
             AND r.version_no = 1 AND r.entered_at = NEW.entered_at) THEN
    RETURN NULL;
  END IF;
  RAISE EXCEPTION 'a test is entered by its first result' USING ERRCODE = '23514',
    CONSTRAINT = 'order_tests_entered_by_result';
END
$$;
CREATE TRIGGER order_test_entered AFTER INSERT OR UPDATE ON app.order_tests
  FOR EACH ROW EXECUTE FUNCTION app.tg_order_test_entered();

-- Who and when are the transaction's own, whatever was sent (REQ-LAB-10).
CREATE FUNCTION app.tg_result_stamp() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  NEW.entered_by := coalesce(app.current_user_id(), NEW.entered_by);
  NEW.entered_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER result_stamp BEFORE INSERT ON app.result_versions
  FOR EACH ROW EXECUTE FUNCTION app.tg_result_stamp();

CREATE FUNCTION app.tg_result_rules() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_kind text;
  v_cancelled boolean;
BEGIN
  -- Held, so cancelling the order waits for this result, or this result for that.
  SELECT t.snapshot ->> 'kind', o.cancelled_at IS NOT NULL INTO v_kind, v_cancelled
    FROM app.order_tests t
    JOIN app.orders o ON o.tenant_id = t.tenant_id AND o.id = t.order_id
   WHERE t.tenant_id = NEW.tenant_id AND t.id = NEW.order_test_id
     FOR SHARE OF o;
  IF v_cancelled THEN
    RAISE EXCEPTION 'the order is cancelled' USING ERRCODE = '23514',
      CONSTRAINT = 'result_versions_order_live';
  END IF;
  IF NEW.kind IS DISTINCT FROM v_kind THEN
    RAISE EXCEPTION 'not the kind of result this test has' USING ERRCODE = '23514',
      CONSTRAINT = 'result_versions_kind';
  END IF;
  IF NEW.version_no <> 1 + (
       SELECT count(*) FROM app.result_versions r
        WHERE r.tenant_id = NEW.tenant_id AND r.order_test_id = NEW.order_test_id
          AND r.id <> NEW.id) THEN
    RAISE EXCEPTION 'versions are numbered 1, 2, 3' USING ERRCODE = '23514',
      CONSTRAINT = 'result_versions_in_order';
  END IF;
  IF NEW.version_no = 1 THEN
    UPDATE app.order_tests SET entered_at = NEW.entered_at
     WHERE tenant_id = NEW.tenant_id AND id = NEW.order_test_id;
  END IF;
  RETURN NULL;
END
$$;
-- AFTER, so row level security and the foreign keys speak first.
CREATE TRIGGER result_rules AFTER INSERT ON app.result_versions
  FOR EACH ROW EXECUTE FUNCTION app.tg_result_rules();

-- Only a pending order can be cancelled (REQ-ORD-06): none of its tests has a result.
CREATE OR REPLACE FUNCTION app.tg_order_cancels() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF OLD.cancelled_at IS NOT NULL OR NEW.cancelled_at IS NULL THEN
    RAISE EXCEPTION 'an order can only be cancelled, once' USING ERRCODE = '23514',
      CONSTRAINT = 'orders_step';
  END IF;
  IF EXISTS (SELECT 1 FROM app.order_tests t
              WHERE t.tenant_id = NEW.tenant_id AND t.order_id = NEW.id
                AND t.entered_at IS NOT NULL) THEN
    RAISE EXCEPTION 'the order has results' USING ERRCODE = '23514',
      CONSTRAINT = 'orders_pending_only';
  END IF;
  RETURN NULL;
END
$$;

REVOKE ALL ON FUNCTION app.tg_result_stamp(), app.tg_result_rules(), app.tg_order_test_entered() FROM PUBLIC;
