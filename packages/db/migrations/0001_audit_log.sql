-- 0001 Audit log (P0-05). REQ-CMP-01, CTL-70, ADR-013, SEC-B-15, SEC-C-13.
-- Runs as labflow_owner. Forward only.
--
-- What it gives:
--   * audit.audit_events, partitioned by month, RLS forced on the parent and
--     on every partition. labflow_app may SELECT (its own lab) and INSERT.
--   * A row trigger on every tenant table that records only changed columns.
--     platform.apply_tenant_rls() now adds it, so new tables are audited too.
--   * A hash chain per lab. Each event's hash covers its content and the
--     previous event's hash. It is computed at COMMIT by a deferred trigger,
--     so the per-lab chain lock is held only for the last moment of a
--     transaction, after every other lock it needs is already held.
--   * No UPDATE, DELETE or TRUNCATE on events for anyone, owner included,
--     except the one sealing update at commit. Old months leave by DETACH
--     PARTITION under the retention policy, never by DELETE.

-- 1. Access ---------------------------------------------------------------------
GRANT USAGE ON SCHEMA audit TO labflow_app;

CREATE TYPE audit.actor_type AS ENUM ('user', 'platform_admin', 'system');

-- 2. Events -----------------------------------------------------------------------
CREATE TABLE audit.audit_events (
  id bigint GENERATED ALWAYS AS IDENTITY,
  tenant_id uuid NOT NULL REFERENCES app.tenants (id),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  seq bigint,
  actor_type audit.actor_type NOT NULL DEFAULT 'system',
  actor_user_id uuid,
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id uuid,
  changes jsonb,
  request_id text,
  ip inet,
  user_agent text,
  prev_hash text,
  hash text,
  PRIMARY KEY (id, occurred_at),
  CONSTRAINT audit_events_action_format CHECK (action ~ '^[a-z][a-z0-9_.]{0,63}$'),
  CONSTRAINT audit_events_entity_format CHECK (entity_type ~ '^[a-z][a-z0-9_.]{0,63}$'),
  CONSTRAINT audit_events_sealed_together
    CHECK ((seq IS NULL) = (hash IS NULL) AND (hash IS NULL) = (prev_hash IS NULL))
) PARTITION BY RANGE (occurred_at);

CREATE INDEX audit_events_tenant_seq ON audit.audit_events (tenant_id, seq);
CREATE INDEX audit_events_entity
  ON audit.audit_events (tenant_id, entity_type, entity_id, occurred_at);

ALTER TABLE audit.audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit.audit_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON audit.audit_events
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));

-- The app reads its own lab's history and writes read and export events.
GRANT SELECT, INSERT ON audit.audit_events TO labflow_app;

-- 3. Chain heads: the latest seq and hash per lab ----------------------------------
CREATE TABLE audit.chain_heads (
  tenant_id uuid PRIMARY KEY REFERENCES app.tenants (id),
  seq bigint NOT NULL CHECK (seq >= 0),
  hash text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE audit.chain_heads ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit.chain_heads FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON audit.chain_heads
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
-- No grants to labflow_app. Only the sealing trigger touches it.

-- 4. Stamping: the database, not the caller, decides who, when and seal state -------
CREATE FUNCTION audit.tg_stamp_event() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF abs(extract(epoch FROM NEW.occurred_at - clock_timestamp())) > 60 THEN
    RAISE EXCEPTION 'audit occurred_at is set by the database'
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

CREATE TRIGGER audit_stamp BEFORE INSERT ON audit.audit_events
  FOR EACH ROW EXECUTE FUNCTION audit.tg_stamp_event();

-- 5. Append only --------------------------------------------------------------------
-- The only update allowed is sealing: an unsealed row gets seq, prev_hash and
-- hash, and nothing else changes. Rows are unsealed only inside the
-- transaction that wrote them, so no other session can ever reach one.
CREATE FUNCTION audit.tg_append_only() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  -- Nested, because OLD doesn't exist for TRUNCATE.
  IF TG_OP = 'UPDATE' THEN
    IF OLD.hash IS NULL AND NEW.hash IS NOT NULL
       AND to_jsonb(NEW) - ARRAY['seq', 'prev_hash', 'hash']
           = to_jsonb(OLD) - ARRAY['seq', 'prev_hash', 'hash'] THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'audit events are append only (%)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$$;

CREATE TRIGGER audit_append_only BEFORE UPDATE OR DELETE ON audit.audit_events
  FOR EACH ROW EXECUTE FUNCTION audit.tg_append_only();
CREATE TRIGGER audit_no_truncate BEFORE TRUNCATE ON audit.audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION audit.tg_append_only();

CREATE FUNCTION audit.tg_chain_head_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.seq = OLD.seq + 1 AND NEW.tenant_id = OLD.tenant_id THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'audit chain heads only move forward (%)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$$;
CREATE TRIGGER chain_head_forward BEFORE UPDATE OR DELETE ON audit.chain_heads
  FOR EACH ROW EXECUTE FUNCTION audit.tg_chain_head_guard();
CREATE TRIGGER chain_head_no_truncate BEFORE TRUNCATE ON audit.chain_heads
  FOR EACH STATEMENT EXECUTE FUNCTION audit.tg_chain_head_guard();

-- 6. Hash chain -------------------------------------------------------------------
-- The digest covers every meaningful field. Timestamps are written in UTC
-- with microseconds, and jsonb text is canonical, so the same event always
-- gives the same hash.
CREATE FUNCTION audit.event_digest(prev text, e audit.audit_events, at_seq bigint) RETURNS text
  LANGUAGE sql STABLE
  SET search_path = pg_catalog
  AS $$
  SELECT encode(sha256(convert_to(prev || '|' || jsonb_build_object(
    'seq', at_seq,
    'tenant_id', e.tenant_id,
    'occurred_at', to_char(e.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'actor_type', e.actor_type,
    'actor_user_id', e.actor_user_id,
    'action', e.action,
    'entity_type', e.entity_type,
    'entity_id', e.entity_id,
    'changes', e.changes,
    'request_id', e.request_id,
    'ip', e.ip::text,
    'user_agent', e.user_agent
  )::text, 'UTF8')), 'hex')
$$;

CREATE FUNCTION audit.tg_seal_event() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
DECLARE
  head_seq bigint;
  head_hash text;
  next_hash text;
BEGIN
  INSERT INTO audit.chain_heads (tenant_id, seq, hash)
    VALUES (NEW.tenant_id, 0, repeat('0', 64))
    ON CONFLICT (tenant_id) DO NOTHING;
  SELECT h.seq, h.hash INTO head_seq, head_hash
    FROM audit.chain_heads h WHERE h.tenant_id = NEW.tenant_id FOR UPDATE;
  IF head_seq IS NULL THEN
    RAISE EXCEPTION 'audit chain head missing for the lab' USING ERRCODE = 'insufficient_privilege';
  END IF;
  next_hash := audit.event_digest(head_hash, NEW, head_seq + 1);
  UPDATE audit.audit_events
     SET seq = head_seq + 1, prev_hash = head_hash, hash = next_hash
   WHERE id = NEW.id AND occurred_at = NEW.occurred_at;
  UPDATE audit.chain_heads
     SET seq = head_seq + 1, hash = next_hash, updated_at = now()
   WHERE tenant_id = NEW.tenant_id;
  RETURN NULL;
END
$$;

CREATE CONSTRAINT TRIGGER audit_seal AFTER INSERT ON audit.audit_events
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION audit.tg_seal_event();

-- Checks one lab's chain. Returns one row per problem; no rows means intact.
-- Run with that lab's context set (RLS applies). Used by tests now and by the
-- nightly verify job later (P0-10).
CREATE FUNCTION audit.verify_chain(p_tenant uuid)
  RETURNS TABLE (at_seq bigint, problem text)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog
  AS $$
DECLARE
  e audit.audit_events;
  expected bigint := 0;
  prev text := repeat('0', 64);
  head_seq bigint;
  head_hash text;
BEGIN
  FOR e IN
    SELECT * FROM audit.audit_events ev WHERE ev.tenant_id = p_tenant
     ORDER BY ev.seq NULLS FIRST, ev.id
  LOOP
    expected := expected + 1;
    IF e.seq IS NULL THEN
      at_seq := NULL; problem := 'unsealed event ' || e.id; RETURN NEXT;
      CONTINUE;
    END IF;
    IF e.seq <> expected THEN
      at_seq := e.seq; problem := 'expected seq ' || expected; RETURN NEXT;
      expected := e.seq;
    END IF;
    IF e.prev_hash <> prev THEN
      at_seq := e.seq; problem := 'prev_hash does not match the previous event'; RETURN NEXT;
    END IF;
    IF e.hash <> audit.event_digest(e.prev_hash, e, e.seq) THEN
      at_seq := e.seq; problem := 'content does not match its hash'; RETURN NEXT;
    END IF;
    prev := e.hash;
  END LOOP;

  SELECT h.seq, h.hash INTO head_seq, head_hash
    FROM audit.chain_heads h WHERE h.tenant_id = p_tenant;
  IF coalesce(head_seq, 0) <> expected OR coalesce(head_hash, repeat('0', 64)) <> prev THEN
    at_seq := head_seq; problem := 'chain head does not match the last event'; RETURN NEXT;
  END IF;
END
$$;

-- 7. Monthly partitions ------------------------------------------------------------
-- Bounds are UTC month starts. Each partition gets RLS forced, the tenant
-- policy and its own TRUNCATE guard (statement triggers aren't inherited).
-- No grants: the app reaches events only through the parent.
CREATE FUNCTION audit.ensure_partitions(from_month date, months integer) RETURNS integer
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
DECLARE
  m date;
  part text;
  made integer := 0;
BEGIN
  FOR i IN 0 .. months - 1 LOOP
    m := (date_trunc('month', from_month) + make_interval(months => i))::date;
    part := 'audit_events_' || to_char(m, 'YYYY_MM');
    IF to_regclass('audit.' || part) IS NULL THEN
      EXECUTE format(
        'CREATE TABLE audit.%I PARTITION OF audit.audit_events FOR VALUES FROM (%L) TO (%L)',
        part, to_char(m, 'YYYY-MM-DD') || ' 00:00:00+00',
        to_char((m + interval '1 month')::date, 'YYYY-MM-DD') || ' 00:00:00+00');
      EXECUTE format('ALTER TABLE audit.%I ENABLE ROW LEVEL SECURITY', part);
      EXECUTE format('ALTER TABLE audit.%I FORCE ROW LEVEL SECURITY', part);
      EXECUTE format(
        'CREATE POLICY tenant_isolation ON audit.%I'
        ' USING (tenant_id = (SELECT app.current_tenant_id()))'
        ' WITH CHECK (tenant_id = (SELECT app.current_tenant_id()))', part);
      EXECUTE format(
        'CREATE TRIGGER audit_no_truncate BEFORE TRUNCATE ON audit.%I'
        ' FOR EACH STATEMENT EXECUTE FUNCTION audit.tg_append_only()', part);
      made := made + 1;
    END IF;
  END LOOP;
  RETURN made;
END
$$;

-- This month and the next 12. A worker job keeps a year ahead (P0-10).
SELECT audit.ensure_partitions(current_date, 13);

-- 8. Row change trigger -----------------------------------------------------------
-- Records insert, update and delete on a tenant table. Only changed columns
-- go into changes, as {"column": [old, new]}, to limit copies of patient data.
-- An update that changes nothing writes no event. Definer so it can write the
-- event whatever the caller's grants; RLS still applies to the insert.
CREATE FUNCTION audit.tg_record_change() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
DECLARE
  key_column text := coalesce(TG_ARGV[0], 'tenant_id');
  old_row jsonb := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) END;
  new_row jsonb := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) END;
  any_row jsonb := coalesce(new_row, old_row);
  diff jsonb;
BEGIN
  SELECT jsonb_object_agg(k, jsonb_build_array(old_row -> k, new_row -> k))
    INTO diff
    FROM jsonb_object_keys(any_row) AS k
   WHERE coalesce(old_row -> k, 'null'::jsonb) IS DISTINCT FROM coalesce(new_row -> k, 'null'::jsonb);
  IF diff IS NULL THEN
    RETURN NULL;
  END IF;
  INSERT INTO audit.audit_events (tenant_id, action, entity_type, entity_id, changes)
    VALUES ((any_row ->> key_column)::uuid, lower(TG_OP), TG_TABLE_NAME,
            (any_row ->> 'id')::uuid, diff);
  RETURN NULL;
END
$$;

-- The RLS template now audits every table it sets up.
CREATE OR REPLACE FUNCTION platform.apply_tenant_rls(target regclass) RETURNS void
  LANGUAGE plpgsql
  AS $$
BEGIN
  EXECUTE pg_catalog.format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', target);
  EXECUTE pg_catalog.format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', target);
  EXECUTE pg_catalog.format(
    'CREATE POLICY tenant_isolation ON %s'
    ' USING (tenant_id = (SELECT app.current_tenant_id()))'
    ' WITH CHECK (tenant_id = (SELECT app.current_tenant_id()))',
    target);
  EXECUTE pg_catalog.format(
    'CREATE TRIGGER tenant_id_immutable BEFORE UPDATE OF tenant_id ON %s'
    ' FOR EACH ROW EXECUTE FUNCTION app.tg_tenant_id_immutable()',
    target);
  EXECUTE pg_catalog.format(
    'CREATE TRIGGER audit_row_change AFTER INSERT OR UPDATE OR DELETE ON %s'
    ' FOR EACH ROW EXECUTE FUNCTION audit.tg_record_change()',
    target);
END
$$;

-- app.tenants predates the template change. Its key column is id.
CREATE TRIGGER audit_row_change AFTER INSERT OR UPDATE OR DELETE ON app.tenants
  FOR EACH ROW EXECUTE FUNCTION audit.tg_record_change('id');
