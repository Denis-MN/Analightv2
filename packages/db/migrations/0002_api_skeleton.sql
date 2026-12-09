-- 0002 API skeleton (P0-06). REQ-ORD-05 (mechanism), REQ-CMP-01, SEC-C-20.
-- Runs as labflow_owner. Forward only.
--
-- What it gives:
--   * SEC-C-20: the stamp trigger now checks who wrote an event. Only the row
--     change trigger may write insert, update and delete events. Events the
--     app writes itself must use an app namespace and stay small.
--   * app.idempotency_keys: the first successful response to a POST with an
--     Idempotency-Key, so a retry gets the same answer instead of a second
--     order, invoice or payment (doc 06 section 2).

-- 1. SEC-C-20: who may write which event --------------------------------------------
-- pg_trigger_depth() is 1 when the caller inserts the event itself, and 2 or
-- more when audit.tg_record_change() writes it from a row trigger. The app
-- role can't create triggers or functions, so it can't fake the depth.
CREATE OR REPLACE FUNCTION audit.tg_stamp_event() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF abs(extract(epoch FROM NEW.occurred_at - clock_timestamp())) > 60 THEN
    RAISE EXCEPTION 'audit occurred_at is set by the database'
      USING ERRCODE = 'check_violation';
  END IF;
  IF pg_trigger_depth() < 2 THEN
    -- Written directly, by the app or the owner.
    IF NEW.action !~ '^(read|export|auth)\.[a-z0-9_.]{1,57}$' THEN
      RAISE EXCEPTION 'audit action must be read.*, export.* or auth.* when written directly'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.changes IS NOT NULL AND octet_length(NEW.changes::text) > 4096 THEN
      RAISE EXCEPTION 'audit changes written directly are limited to 4096 bytes'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.user_agent IS NOT NULL AND length(NEW.user_agent) > 512 THEN
    RAISE EXCEPTION 'audit user_agent is limited to 512 characters'
      USING ERRCODE = 'check_violation';
  END IF;
  NEW.seq := NULL;
  NEW.prev_hash := NULL;
  NEW.hash := NULL;
  NEW.actor_user_id := app.current_user_id();
  NEW.actor_type := CASE WHEN NEW.actor_user_id IS NULL THEN 'system' ELSE 'user' END;
  NEW.request_id := nullif(current_setting('app.request_id', true), '');
  RETURN NEW;
END
$$;

-- 2. Idempotency keys -------------------------------------------------------------
-- One row per lab, user and key. It is written in the same transaction as the
-- request's own work, so a failed request leaves no key and can be retried.
-- Only successful responses are kept. The app may read and insert, never
-- change or delete. Rows older than 24 hours are purged by a job (P0-10).
CREATE TABLE app.idempotency_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id),
  user_id uuid NOT NULL,
  key text NOT NULL,
  request_hash text NOT NULL,
  status_code smallint NOT NULL,
  response jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT idempotency_keys_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT idempotency_keys_key UNIQUE (tenant_id, user_id, key),
  CONSTRAINT idempotency_keys_key_format CHECK (key ~ '^[A-Za-z0-9_-]{16,128}$'),
  CONSTRAINT idempotency_keys_hash_format CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT idempotency_keys_success_only CHECK (status_code BETWEEN 200 AND 299)
);
SELECT platform.apply_tenant_rls('app.idempotency_keys');

CREATE INDEX idempotency_keys_created ON app.idempotency_keys (created_at);

GRANT SELECT, INSERT ON app.idempotency_keys TO labflow_app;
