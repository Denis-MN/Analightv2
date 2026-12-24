-- 0007 Outbox and jobs (P0-10a). REQ-TEN-06, REQ-CMP-04, architecture/23,
-- security/21, SEC-C-40. Runs as labflow_owner. Forward only.
--
-- What it gives:
--   * app.outbox: work a lab's change asks for, written in the same transaction.
--   * identity.email_outbox: the same for emails that belong to no lab.
--   * jobs.pending: pointers for the worker's relay, kept by two triggers.
--   * The exact rights of labflow_jobs, the worker's queue login.
--   * SEC-C-40: app.idempotency_keys leaves the audit log.

-- 1. Lab outbox ---------------------------------------------------------------------
-- sealed is AES-256-GCM, tied to this row's id and topic. The key isn't in the
-- database. It is erased when the row is finished: the check below makes a
-- finished row that still holds it impossible (security/21 Q4).
CREATE TABLE app.outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  topic text NOT NULL,
  ref_id uuid NOT NULL,
  sealed text,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  outcome text,
  CONSTRAINT outbox_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT outbox_topic_format CHECK (length(topic) <= 64 AND topic ~ '^[a-z][a-z_]*(\.[a-z][a-z_]*)+$'),
  CONSTRAINT outbox_sealed_size CHECK (length(sealed) <= 8192),
  CONSTRAINT outbox_lifetime CHECK (
    expires_at > created_at AND expires_at <= created_at + interval '72 hours'),
  CONSTRAINT outbox_outcome CHECK (outcome IN ('done', 'expired', 'cancelled', 'gave_up')),
  CONSTRAINT outbox_finished CHECK ((processed_at IS NULL) = (outcome IS NULL)),
  CONSTRAINT outbox_erased CHECK (processed_at IS NULL OR sealed IS NULL)
);
SELECT platform.apply_tenant_rls('app.outbox');
-- Not audited (security/21 Q5, AUDIT_EXEMPT). The audit log can't be erased, and
-- it would keep a copy of every sealed link. The business change is audited.
DROP TRIGGER audit_row_change ON app.outbox;
CREATE INDEX outbox_open ON app.outbox (tenant_id, created_at) WHERE processed_at IS NULL;

-- Written once, then only finished. The app can't change what a row asks for.
REVOKE INSERT, UPDATE ON app.outbox FROM labflow_app;
GRANT INSERT (id, tenant_id, topic, ref_id, sealed, expires_at) ON app.outbox TO labflow_app;
GRANT UPDATE (sealed, processed_at, outcome) ON app.outbox TO labflow_app;

-- 2. Identity email outbox ------------------------------------------------------------
-- Verify, reset and security notices happen outside any lab. The app role can
-- add a row through identity.email_enqueue() and can never read one back.
CREATE TABLE identity.email_outbox (
  id uuid PRIMARY KEY,
  sealed text,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  outcome text,
  CONSTRAINT email_outbox_sealed_size CHECK (length(sealed) <= 8192),
  CONSTRAINT email_outbox_lifetime CHECK (
    expires_at > created_at AND expires_at <= created_at + interval '24 hours'),
  CONSTRAINT email_outbox_outcome CHECK (outcome IN ('done', 'expired', 'cancelled', 'gave_up')),
  CONSTRAINT email_outbox_finished CHECK ((processed_at IS NULL) = (outcome IS NULL)),
  CONSTRAINT email_outbox_erased CHECK (processed_at IS NULL OR sealed IS NULL)
);

CREATE FUNCTION identity.email_enqueue(p_id uuid, p_sealed text, p_ttl interval) RETURNS void
  LANGUAGE sql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
  INSERT INTO identity.email_outbox (id, sealed, expires_at) VALUES (p_id, p_sealed, now() + p_ttl)
$$;
GRANT EXECUTE ON FUNCTION identity.email_enqueue(uuid, text, interval) TO labflow_app;

-- 3. Pointers for the relay -------------------------------------------------------------
-- Lab id, outbox id and topic. Nothing else ever goes here. No lab means a
-- platform job, and the only one so far is the identity email.
REVOKE ALL ON SCHEMA jobs FROM PUBLIC;
CREATE TABLE jobs.pending (
  outbox_id uuid PRIMARY KEY,
  tenant_id uuid,
  topic text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pending_platform_topics CHECK ((tenant_id IS NULL) = (topic = 'email.identity'))
);
CREATE INDEX pending_created ON jobs.pending (created_at);

CREATE FUNCTION jobs.tg_point_lab() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
BEGIN
  INSERT INTO jobs.pending (outbox_id, tenant_id, topic) VALUES (NEW.id, NEW.tenant_id, NEW.topic);
  RETURN NULL;
END
$$;
CREATE TRIGGER outbox_pointer AFTER INSERT ON app.outbox
  FOR EACH ROW EXECUTE FUNCTION jobs.tg_point_lab();

CREATE FUNCTION jobs.tg_point_identity() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
BEGIN
  INSERT INTO jobs.pending (outbox_id, tenant_id, topic) VALUES (NEW.id, NULL, 'email.identity');
  RETURN NULL;
END
$$;
CREATE TRIGGER email_outbox_pointer AFTER INSERT ON identity.email_outbox
  FOR EACH ROW EXECUTE FUNCTION jobs.tg_point_identity();

-- 4. What the worker may call (JOBS_FUNCTIONS in the schema guard) -------------------------
-- Takes the oldest pointers. The caller hands them to pg-boss in the same
-- transaction, so a crash loses none and sends none twice.
CREATE FUNCTION jobs.take_pending()
  RETURNS TABLE (outbox_id uuid, tenant_id uuid, topic text)
  LANGUAGE sql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
  DELETE FROM jobs.pending p
   WHERE p.outbox_id IN (
     SELECT n.outbox_id FROM jobs.pending n ORDER BY n.created_at LIMIT 100 FOR UPDATE SKIP LOCKED)
  RETURNING p.outbox_id, p.tenant_id, p.topic
$$;

-- Locks one identity email for the rest of the transaction.
CREATE FUNCTION jobs.identity_email_lock(p_id uuid)
  RETURNS TABLE (sealed text, finished boolean, expired boolean)
  LANGUAGE sql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
  SELECT e.sealed, e.processed_at IS NOT NULL, e.expires_at <= clock_timestamp()
    FROM identity.email_outbox e WHERE e.id = p_id FOR UPDATE
$$;

-- Finishes one identity email and erases what it held.
CREATE FUNCTION jobs.identity_email_finish(p_id uuid, p_outcome text) RETURNS void
  LANGUAGE sql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
  UPDATE identity.email_outbox SET sealed = NULL, processed_at = now(), outcome = p_outcome
   WHERE id = p_id AND processed_at IS NULL
$$;

-- 5. Rights of labflow_jobs ----------------------------------------------------------------
-- Only what the worker's pg-boss statements need, with migrate, schedule and
-- the stats, warning and reindex features off. Nothing on bam: pg-boss warns
-- that its commands run with the migrating role's rights. No create_queue():
-- queues are made in migrations. The guard pins this list (PGBOSS_GRANTS).
REVOKE ALL ON SCHEMA pgboss FROM PUBLIC;
GRANT USAGE ON SCHEMA pgboss, jobs TO labflow_jobs;
GRANT EXECUTE ON FUNCTION jobs.take_pending(), jobs.identity_email_lock(uuid),
  jobs.identity_email_finish(uuid, text) TO labflow_jobs;
GRANT EXECUTE ON FUNCTION pgboss.job_now() TO labflow_jobs;
GRANT SELECT, INSERT, UPDATE, DELETE ON pgboss.job_common TO labflow_jobs;
GRANT INSERT ON pgboss.job TO labflow_jobs;
GRANT SELECT, DELETE ON pgboss.job_dependency TO labflow_jobs;
GRANT SELECT ON pgboss.version, pgboss.queue TO labflow_jobs;
-- pg-boss tidies this table on every upkeep pass, even with the instance registry
-- off. Its row locks need UPDATE on one column. The table stays empty.
GRANT SELECT, DELETE, UPDATE (heartbeat_on) ON pgboss.instance TO labflow_jobs;
-- Timers and counters only. Not a queue's settings, and not table_name, which
-- pg-boss's own functions build SQL from.
GRANT UPDATE (flow_on, monitor_backoff_on) ON pgboss.version TO labflow_jobs;
GRANT UPDATE (deferred_count, blocked_count, queued_count, ready_count, active_count,
  failed_count, total_count, retained_count, retained_on, created_delta, completed_delta,
  failed_delta, delta_on, delta_seconds, wait_bins, run_bins, ready_oldest_seconds,
  ready_history, singletons_active, monitor_claim_on, monitor_on, maintain_on)
  ON pgboss.queue TO labflow_jobs;

-- 6. Queues (architecture/23 section 5) -------------------------------------------------------
-- dead: jobs that ran out of tries or were refused. Kept 30 days to look at.
SELECT pgboss.create_queue('dead', '{"policy": "standard", "retryLimit": 0,
  "retentionSeconds": 2592000, "deleteAfterSeconds": 2592000}');
-- email: 8 retries. The wait doubles from about 5 minutes, about a day in all.
-- Finished jobs go after 7 days. A job that runs over a minute counts as lost.
SELECT pgboss.create_queue('email', '{"policy": "standard", "retryLimit": 8, "retryDelay": 225,
  "retryBackoff": true, "expireInSeconds": 60, "retentionSeconds": 604800,
  "deleteAfterSeconds": 604800, "deadLetter": "dead"}');

-- 7. SEC-C-40: the idempotency store leaves the audit log ----------------------------------------
-- Approved in security/14. It holds copies of responses, and the hourly purge
-- (P0-10b) would otherwise copy each one into a log that can't be erased.
DROP TRIGGER audit_row_change ON app.idempotency_keys;
