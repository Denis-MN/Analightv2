-- 0008 Upkeep (P0-10b). REQ-CMP-01, REQ-TEN-06, REQ-NFR-06, architecture/23,
-- SEC-C-22, SEC-C-23, SEC-C-36, SEC-B-42. Runs as labflow_owner. Forward only.
--
-- What it gives:
--   * jobs.labs: every lab's id, so a job can visit each lab in turn.
--   * jobs.upkeep: when each upkeep job is due and when it last worked.
--   * The definer functions labflow_jobs calls for upkeep. Ages are fixed in
--     here, so a compromised worker can't ask for a shorter one.
--   * The maintenance queue.
--
-- Not here: deleting old outbox rows, sessions, tokens and sign-in events. Those
-- periods wait for the PO (D-88).

-- 1. Every lab's id ---------------------------------------------------------------------
-- A pointer, never a permission: each lab is still opened in its own context.
CREATE TABLE jobs.labs (
  tenant_id uuid PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE FUNCTION jobs.tg_index_lab() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
BEGIN
  INSERT INTO jobs.labs (tenant_id) VALUES (NEW.id) ON CONFLICT DO NOTHING;
  RETURN NULL;
END
$$;
CREATE TRIGGER tenants_index AFTER INSERT ON app.tenants
  FOR EACH ROW EXECUTE FUNCTION jobs.tg_index_lab();

-- Labs that exist already. FORCE RLS hides them from the owner too, so it is
-- lifted for this one statement. Nobody else can see the table meanwhile: the
-- ALTER holds an exclusive lock until this migration commits.
ALTER TABLE app.tenants NO FORCE ROW LEVEL SECURITY;
INSERT INTO jobs.labs (tenant_id) SELECT id FROM app.tenants;
ALTER TABLE app.tenants FORCE ROW LEVEL SECURITY;

CREATE FUNCTION jobs.lab_ids() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$ SELECT l.tenant_id FROM jobs.labs l ORDER BY l.tenant_id $$;

-- 2. When upkeep runs -------------------------------------------------------------------
-- run_at is East Africa Time. NULL means every hour, on the hour.
CREATE TABLE jobs.upkeep (
  topic text PRIMARY KEY,
  run_at time,
  max_age interval NOT NULL,
  next_due timestamptz NOT NULL,
  last_ok_at timestamptz,
  held_until timestamptz,
  since timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT upkeep_topic_format CHECK (topic ~ '^upkeep\.[a-z_]{1,32}$')
);

CREATE FUNCTION jobs.next_slot(p_run_at time) RETURNS timestamptz
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
  SELECT CASE
    WHEN p_run_at IS NULL THEN date_trunc('hour', now()) + interval '1 hour'
    WHEN now() < t.today THEN t.today
    ELSE t.today + interval '1 day' END
  FROM (SELECT ((now() AT TIME ZONE 'Africa/Nairobi')::date + coalesce(p_run_at, '00:00'))
               AT TIME ZONE 'Africa/Nairobi' AS today) t
$$;

INSERT INTO jobs.upkeep (topic, run_at, max_age, next_due)
  SELECT v.topic, v.run_at::time, v.max_age::interval, jobs.next_slot(v.run_at::time)
    FROM (VALUES ('upkeep.tidy', NULL, '3 hours'),
                 ('upkeep.partitions', '01:00', '36 hours'),
                 ('upkeep.anchor', '02:00', '36 hours'),
                 ('upkeep.sweep', '03:00', '36 hours')) v (topic, run_at, max_age);

-- A platform job has no lab. These topics are the only ones.
ALTER TABLE jobs.pending DROP CONSTRAINT pending_platform_topics;
ALTER TABLE jobs.pending ADD CONSTRAINT pending_platform_topics CHECK (
  (tenant_id IS NULL) = (topic = 'email.identity' OR topic LIKE 'upkeep.%'));

-- Writes a pointer for each job that is due and sets its next time. Two workers
-- can't both do it, and hours missed while no worker ran become one run.
CREATE FUNCTION jobs.upkeep_due() RETURNS integer
  LANGUAGE sql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
  WITH due AS (
    UPDATE jobs.upkeep u SET next_due = jobs.next_slot(u.run_at)
     WHERE u.next_due <= now() AND (u.held_until IS NULL OR u.held_until <= now())
    RETURNING u.topic),
  added AS (
    INSERT INTO jobs.pending (outbox_id, tenant_id, topic)
      SELECT gen_random_uuid(), NULL, d.topic FROM due d
    RETURNING 1)
  SELECT count(*)::integer FROM added
$$;

CREATE FUNCTION jobs.upkeep_done(p_topic text) RETURNS void
  LANGUAGE sql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$ UPDATE jobs.upkeep SET last_ok_at = now() WHERE topic = p_topic $$;

-- One row per job: its last good run, and whether that is too long ago.
CREATE FUNCTION jobs.upkeep_health()
  RETURNS TABLE (topic text, last_ok_at timestamptz, overdue boolean, held boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
  SELECT u.topic, u.last_ok_at,
         coalesce(u.last_ok_at, u.since) < now() - u.max_age AND NOT h.held, h.held
    FROM jobs.upkeep u
   CROSS JOIN LATERAL (SELECT coalesce(u.held_until > now(), false) AS held) h
   ORDER BY u.topic
$$;

-- After a restore, good files can look like files without a record (SEC-B-42).
-- The worker may only lengthen the hold. A person ends it, as the owner.
CREATE FUNCTION jobs.hold_sweep() RETURNS void
  LANGUAGE sql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
  UPDATE jobs.upkeep SET held_until = greatest(held_until, now() + interval '7 days')
   WHERE topic = 'upkeep.sweep'
$$;

-- 3. Audit partitions (SEC-C-23) -----------------------------------------------------------
-- Months after this one that already have a partition, without a gap.
CREATE FUNCTION jobs.partition_months_left() RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
  SELECT coalesce(min(m.n) - 1, 24)::integer FROM generate_series(1, 24) m (n)
   WHERE to_regclass('audit.audit_events_' || to_char(
     date_trunc('month', now() AT TIME ZONE 'UTC') + make_interval(months => m.n), 'YYYY_MM')) IS NULL
$$;

-- This month and the next 12. Returns how many it made.
CREATE FUNCTION jobs.ensure_partitions() RETURNS integer
  LANGUAGE sql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$ SELECT audit.ensure_partitions((now() AT TIME ZONE 'UTC')::date, 13) $$;

-- 4. Checking the hash chains (SEC-C-22) ------------------------------------------------------
-- Returns positions and hashes only, never an event. p_anchor_seq asks for the
-- hash now stored at that position, to compare with the last anchor.
-- The lab context is local to the transaction and cleared before returning.
CREATE FUNCTION jobs.check_lab_chain(p_tenant uuid, p_anchor_seq bigint)
  RETURNS TABLE (seq bigint, hash text, problems integer, anchor_hash text)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
BEGIN
  PERFORM set_config('app.tenant_id', p_tenant::text, true);
  RETURN QUERY
    SELECT coalesce(h.seq, 0), coalesce(h.hash, repeat('0', 64)),
           (SELECT count(*)::integer FROM audit.verify_chain(p_tenant)),
           (SELECT e.hash FROM audit.audit_events e
             WHERE e.tenant_id = p_tenant AND e.seq = p_anchor_seq LIMIT 1)
      FROM (SELECT 1) one LEFT JOIN audit.chain_heads h ON h.tenant_id = p_tenant;
  PERFORM set_config('app.tenant_id', '', true);
END
$$;

CREATE FUNCTION jobs.check_auth_chain(p_anchor_seq bigint)
  RETURNS TABLE (seq bigint, hash text, problems integer, anchor_hash text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
  SELECT h.seq, h.hash, (SELECT count(*)::integer FROM identity.verify_auth_chain()),
         (SELECT e.hash FROM identity.auth_events e WHERE e.seq = p_anchor_seq)
    FROM identity.auth_chain_head h
$$;

-- 5. Hourly tidy --------------------------------------------------------------------------
-- One lab: stored responses past 24 hours (security/14), and sealed emails whose
-- link has expired. The second closes the gap left when a worker dies on an
-- email's last try. A row a job holds is waited for, then left if finished.
CREATE FUNCTION jobs.tidy_lab(p_tenant uuid) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
DECLARE
  dropped integer;
  erased integer;
BEGIN
  PERFORM set_config('app.tenant_id', p_tenant::text, true);
  DELETE FROM app.idempotency_keys
   WHERE tenant_id = p_tenant AND created_at < now() - interval '24 hours';
  GET DIAGNOSTICS dropped = ROW_COUNT;
  UPDATE app.outbox SET sealed = NULL, processed_at = now(), outcome = 'expired'
   WHERE tenant_id = p_tenant AND processed_at IS NULL AND expires_at <= now();
  GET DIAGNOSTICS erased = ROW_COUNT;
  PERFORM set_config('app.tenant_id', '', true);
  RETURN dropped + erased;
END
$$;

-- Outside any lab: expired sealed emails, spent captcha answers once they have
-- expired, and throttle counters idle for 7 days (the longest window is a day).
CREATE FUNCTION jobs.tidy_identity() RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
DECLARE
  n integer;
  total integer := 0;
BEGIN
  UPDATE identity.email_outbox SET sealed = NULL, processed_at = now(), outcome = 'expired'
   WHERE processed_at IS NULL AND expires_at <= now();
  GET DIAGNOSTICS n = ROW_COUNT;
  total := total + n;
  DELETE FROM identity.captcha_spent WHERE expires_at < now() - interval '1 minute';
  GET DIAGNOSTICS n = ROW_COUNT;
  total := total + n;
  DELETE FROM identity.throttle WHERE updated_at < now() - interval '7 days';
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN total + n;
END
$$;

-- 6. Rights (JOBS_FUNCTIONS in the schema guard) ---------------------------------------------
GRANT EXECUTE ON FUNCTION jobs.lab_ids(), jobs.upkeep_due(), jobs.upkeep_done(text),
  jobs.upkeep_health(), jobs.hold_sweep(), jobs.partition_months_left(),
  jobs.ensure_partitions(), jobs.check_lab_chain(uuid, bigint), jobs.check_auth_chain(bigint),
  jobs.tidy_lab(uuid), jobs.tidy_identity() TO labflow_jobs;

-- 7. Queue (architecture/23 section 5) ---------------------------------------------------------
-- 3 retries from 5 minutes, doubling. A run over an hour counts as lost.
SELECT pgboss.create_queue('maintenance', '{"policy": "standard", "retryLimit": 3,
  "retryDelay": 300, "retryBackoff": true, "expireInSeconds": 3600,
  "retentionSeconds": 604800, "deleteAfterSeconds": 604800, "deadLetter": "dead"}');
