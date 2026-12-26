-- 0016 Numbering (P1-02b). REQ-SET-04, D-11, ADR-010. Runs as labflow_owner.
-- Forward only.
--
-- A lab's own numbers: patients count on for ever behind the lab's prefix.
-- Invoices, provider invoices and reports start again every year. A number is
-- taken inside the transaction that uses it, so a rollback gives it back and
-- nothing is skipped. The API can't write a counter: it can only take the next.

-- 1. The lab's prefix -----------------------------------------------------------------
-- No row until the lab chooses one, and no patient can get a number before that.
CREATE TABLE app.lab_numbering_settings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  patient_prefix text NOT NULL,
  version integer NOT NULL DEFAULT 1,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT lab_numbering_settings_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT lab_numbering_settings_one_per_lab UNIQUE (tenant_id),
  -- Across all labs, on purpose. It tells a Lab Admin that a prefix is taken,
  -- never by whom.
  CONSTRAINT lab_numbering_settings_prefix_key UNIQUE (patient_prefix),
  CONSTRAINT lab_numbering_settings_prefix_format CHECK (patient_prefix ~ '^[A-Z]{2,5}$')
);
SELECT platform.apply_tenant_rls('app.lab_numbering_settings');

-- 2. The counters -----------------------------------------------------------------------
CREATE TABLE app.tenant_counters (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  kind text NOT NULL,
  -- The year in the lab's own time zone. 0 for patients, who never start again.
  period smallint NOT NULL,
  last_value integer NOT NULL,
  CONSTRAINT tenant_counters_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT tenant_counters_one_per_period UNIQUE (tenant_id, kind, period),
  CONSTRAINT tenant_counters_kind CHECK (
    kind IN ('patient', 'invoice', 'provider_invoice', 'report')),
  CONSTRAINT tenant_counters_period CHECK (
    CASE WHEN kind = 'patient' THEN period = 0 ELSE period BETWEEN 2000 AND 9999 END),
  CONSTRAINT tenant_counters_value CHECK (last_value > 0)
);
SELECT platform.apply_tenant_rls('app.tenant_counters');
REVOKE INSERT, UPDATE ON app.tenant_counters FROM labflow_app;

-- Numbers never go backwards, whoever asks (doc 13). Moving a lab in sets the
-- first value; a restore keeps the higher one.
CREATE FUNCTION app.tg_counter_forward() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF TG_OP = 'DELETE' OR NEW.last_value <= OLD.last_value
     OR NEW.kind <> OLD.kind OR NEW.period <> OLD.period THEN
    RAISE EXCEPTION 'a counter only goes up' USING ERRCODE = '23514',
      CONSTRAINT = 'tenant_counters_forward';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER counter_forward BEFORE UPDATE OR DELETE ON app.tenant_counters
  FOR EACH ROW EXECUTE FUNCTION app.tg_counter_forward();

-- 3. The prefix is fixed once a patient has a number (D-11) ---------------------------------
-- Sample patients have numbers of their own and never touch the counter. The row
-- is locked before this runs, and taking a number locks it too, so the two can't
-- pass each other.
CREATE FUNCTION app.tg_prefix_locked() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF NEW.patient_prefix <> OLD.patient_prefix AND EXISTS (
    SELECT 1 FROM app.tenant_counters c WHERE c.tenant_id = OLD.tenant_id AND c.kind = 'patient'
  ) THEN
    RAISE EXCEPTION 'the prefix is fixed once a patient has a number' USING ERRCODE = '23514',
      CONSTRAINT = 'lab_numbering_settings_locked';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER prefix_locked BEFORE UPDATE ON app.lab_numbering_settings
  FOR EACH ROW EXECUTE FUNCTION app.tg_prefix_locked();

-- 4. Taking and showing numbers -------------------------------------------------------------
-- Four digits, and more when the lab outgrows them. NULL for a patient without a prefix.
CREATE FUNCTION app.document_number(p_kind text, p_prefix text, p_period integer, p_value integer)
  RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog
  AS $$
  SELECT CASE p_kind
           WHEN 'patient' THEN p_prefix
           WHEN 'invoice' THEN 'INV-' || p_period
           WHEN 'provider_invoice' THEN 'PRV-' || p_period
           WHEN 'report' THEN 'RPT-' || p_period
         END || '-' || lpad(p_value::text, greatest(4, length(p_value::text)), '0')
$$;

-- The year a number taken now belongs to, in the current lab's time zone.
CREATE FUNCTION app.number_period(p_kind text) RETURNS integer
  LANGUAGE sql STABLE
  SET search_path = pg_catalog
  AS $$
  SELECT CASE WHEN p_kind = 'patient' THEN 0
              ELSE extract(year FROM now() AT TIME ZONE t.timezone)::integer END
    FROM app.tenants t WHERE t.id = app.current_tenant_id()
$$;

-- Takes the next number for the current lab. RLS is forced on the owner too, so
-- this can't reach another lab. The counter's row stays locked until the caller
-- commits or rolls back: one lab's registrations queue for a moment, no others do.
CREATE FUNCTION app.next_document_number(p_kind text) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_lab uuid := app.current_tenant_id();
  v_period integer := app.number_period(p_kind);
  v_prefix text;
  v_value integer;
BEGIN
  IF p_kind = 'patient' THEN
    SELECT s.patient_prefix INTO v_prefix FROM app.lab_numbering_settings s
     WHERE s.tenant_id = v_lab FOR SHARE;
    IF v_prefix IS NULL THEN
      RAISE EXCEPTION 'the lab has not chosen a patient ID prefix' USING ERRCODE = '23514',
        CONSTRAINT = 'lab_numbering_settings_missing';
    END IF;
  END IF;
  INSERT INTO app.tenant_counters AS c (tenant_id, kind, period, last_value)
       VALUES (v_lab, p_kind, v_period, 1)
  ON CONFLICT (tenant_id, kind, period) DO UPDATE SET last_value = c.last_value + 1
    RETURNING c.last_value INTO v_value;
  RETURN app.document_number(p_kind, v_prefix, v_period, v_value);
END
$$;

REVOKE ALL ON FUNCTION app.tg_counter_forward(), app.tg_prefix_locked(),
  app.document_number(text, text, integer, integer), app.number_period(text),
  app.next_document_number(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.document_number(text, text, integer, integer),
  app.number_period(text), app.next_document_number(text) TO labflow_app;
