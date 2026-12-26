-- 0025 Bookings (P1-06a). REQ-PAT-07, REQ-PAT-08, D-23. Runs as labflow_owner.
-- Forward only.
--
-- Nothing here is ever deleted (D-23). A booking is cancelled, with a reason. A
-- test taken off a booking keeps its row, with when it ended.

CREATE TABLE app.bookings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  patient_id uuid NOT NULL,
  -- From now on when it is made or moved. The API checks that.
  scheduled_at timestamptz NOT NULL,
  -- completed: its visit's report is released. That comes with visits (P1-08).
  status text NOT NULL DEFAULT 'scheduled',
  notes text,
  booked_by uuid NOT NULL,
  booked_at timestamptz NOT NULL DEFAULT now(),
  arrived_at timestamptz,
  arrived_by uuid,
  cancelled_at timestamptz,
  cancelled_by uuid,
  cancel_reason text,
  version integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT bookings_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT bookings_patient_fk FOREIGN KEY (tenant_id, patient_id)
    REFERENCES app.patients (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT bookings_status CHECK (status IN ('scheduled', 'arrived', 'completed', 'cancelled')),
  CONSTRAINT bookings_notes CHECK (length(notes) BETWEEN 1 AND 500),
  CONSTRAINT bookings_arrived CHECK (
    (arrived_at IS NOT NULL) = (status IN ('arrived', 'completed'))
    AND (arrived_at IS NULL) = (arrived_by IS NULL)),
  CONSTRAINT bookings_cancelled CHECK (
    (cancelled_at IS NOT NULL) = (status = 'cancelled')
    AND (cancelled_at IS NULL) = (cancelled_by IS NULL)
    AND (cancelled_at IS NULL) = (cancel_reason IS NULL)),
  CONSTRAINT bookings_cancel_reason CHECK (length(cancel_reason) BETWEEN 3 AND 200)
);
SELECT platform.apply_tenant_rls('app.bookings');
CREATE INDEX bookings_by_time ON app.bookings (tenant_id, scheduled_at);
CREATE INDEX bookings_patient ON app.bookings (tenant_id, patient_id, scheduled_at DESC);

CREATE FUNCTION app.tg_booking_rules() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'scheduled' THEN
      RAISE EXCEPTION 'a booking starts as scheduled' USING ERRCODE = '23514',
        CONSTRAINT = 'bookings_step';
    END IF;
  ELSE
    IF (NEW.id, NEW.patient_id, NEW.booked_by, NEW.booked_at)
       IS DISTINCT FROM (OLD.id, OLD.patient_id, OLD.booked_by, OLD.booked_at) THEN
      RAISE EXCEPTION 'who was booked, and by whom, never changes' USING ERRCODE = '23514',
        CONSTRAINT = 'bookings_fixed';
    END IF;
    IF NEW.status <> OLD.status AND (OLD.status, NEW.status) NOT IN (
         ('scheduled', 'arrived'), ('scheduled', 'cancelled'), ('arrived', 'completed')) THEN
      RAISE EXCEPTION 'a booking never goes back' USING ERRCODE = '23514',
        CONSTRAINT = 'bookings_step';
    END IF;
    -- Once it is no longer scheduled, only its status can still move.
    IF OLD.status <> 'scheduled'
       AND (NEW.scheduled_at, NEW.notes, NEW.arrived_at, NEW.arrived_by, NEW.cancelled_at,
            NEW.cancelled_by, NEW.cancel_reason)
           IS DISTINCT FROM
           (OLD.scheduled_at, OLD.notes, OLD.arrived_at, OLD.arrived_by, OLD.cancelled_at,
            OLD.cancelled_by, OLD.cancel_reason) THEN
      RAISE EXCEPTION 'this booking can no longer change' USING ERRCODE = '23514',
        CONSTRAINT = 'bookings_step';
    END IF;
  END IF;
  -- Making one, or arriving.
  IF (TG_OP = 'INSERT' OR (OLD.status = 'scheduled' AND NEW.status = 'arrived'))
     AND EXISTS (SELECT 1 FROM app.patients p
                  WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.patient_id
                    AND p.deactivated_at IS NOT NULL) THEN
    RAISE EXCEPTION 'the patient is deactivated' USING ERRCODE = '23514',
      CONSTRAINT = 'bookings_patient_active';
  END IF;
  RETURN NULL;
END
$$;
-- AFTER, so row level security and the foreign keys speak first.
CREATE TRIGGER booking_rules AFTER INSERT OR UPDATE ON app.bookings
  FOR EACH ROW EXECUTE FUNCTION app.tg_booking_rules();

-- The booked tests and packages. Prices are set when the visit opens.
CREATE TABLE app.booking_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  booking_id uuid NOT NULL,
  catalog_item_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- null: on the booking now.
  ended_at timestamptz,
  CONSTRAINT booking_items_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT booking_items_booking_fk FOREIGN KEY (tenant_id, booking_id)
    REFERENCES app.bookings (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT booking_items_item_fk FOREIGN KEY (tenant_id, catalog_item_id)
    REFERENCES app.catalog_items (tenant_id, id) ON DELETE RESTRICT
);
SELECT platform.apply_tenant_rls('app.booking_items');
CREATE UNIQUE INDEX booking_items_now
  ON app.booking_items (tenant_id, booking_id, catalog_item_id) WHERE ended_at IS NULL;

CREATE FUNCTION app.tg_booking_item_rules() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.bookings b
              WHERE b.tenant_id = NEW.tenant_id AND b.id = NEW.booking_id
                AND b.status <> 'scheduled') THEN
    RAISE EXCEPTION 'this booking can no longer change' USING ERRCODE = '23514',
      CONSTRAINT = 'bookings_step';
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER booking_item_rules AFTER INSERT OR UPDATE ON app.booking_items
  FOR EACH ROW EXECUTE FUNCTION app.tg_booking_item_rules();
CREATE TRIGGER booking_item_ends AFTER UPDATE ON app.booking_items
  FOR EACH ROW EXECUTE FUNCTION app.tg_only_ends();

REVOKE ALL ON FUNCTION app.tg_booking_rules(), app.tg_booking_item_rules() FROM PUBLIC;
