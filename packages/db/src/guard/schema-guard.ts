// Schema guard (P0-03, REQ-TEN-01, REQ-TEN-03, CTL-02, ADR-006).
//
// Reads the live catalog and lists every break of the tenancy rules. CI runs it
// on a freshly migrated database and fails on any violation. P0-04 builds the
// isolation suite on top of it.
//
// P0-05 adds the audit schema (SEC-C-13, REQ-CMP-01, CTL-70, ADR-013).
// P0-07 adds the identity schema (architecture/21, security/15 answer 7).
//
// P0-10a adds the jobs and pgboss schemas (architecture/23, security/21 Q3).
//
// Adding a name to GLOBAL_TABLES, DELETE_ALLOWED, AUDIT_EXEMPT, APP_AUDIT_GRANTS,
// IDENTITY_FUNCTIONS, JOBS_FUNCTIONS or PGBOSS_GRANTS
// weakens isolation or the audit trail. That change needs a Security handoff
// (CODEOWNERS and the review gate flag it).

/** Anything with a pg-style query method, such as a pg Client. */
export interface Queryable {
  query(sql: string, params?: unknown[]): Promise<{ rows: unknown[] }>;
}

export interface Violation {
  check: string;
  object: string;
  detail: string;
}

export const TENANT_SCHEMA = 'app';
export const TENANT_ROOT = 'tenants';
/** Tables in app that hold no tenant data, e.g. the permission catalogue (P0-08). */
export const GLOBAL_TABLES: ReadonlySet<string> = new Set<string>();
/** Tables where labflow_app may DELETE. Soft lifecycle is the default (doc 03 section 1). */
export const DELETE_ALLOWED: ReadonlySet<string> = new Set<string>();

/**
 * Tenant tables in app whose changes are not recorded in the audit log, because
 * the log can't be erased and these hold copies that must be (SEC-C-40).
 */
export const AUDIT_EXEMPT: ReadonlySet<string> = new Set<string>([
  // Stored responses, purged after 24 hours. Approved in security/14.
  'idempotency_keys',
  // Sealed email details, erased once sent. Approved in security/21 Q5.
  'outbox',
]);
export const AUDIT_SCHEMA = 'audit';
export const AUDIT_EVENTS = 'audit_events';
export const AUDIT_HEADS = 'chain_heads';
/** The only rights labflow_app holds on audit tables. Partitions get none. */
export const APP_AUDIT_GRANTS: Readonly<Record<string, readonly string[]>> = {
  [AUDIT_EVENTS]: ['SELECT', 'INSERT'],
};

export const IDENTITY_SCHEMA = 'identity';
/** Schemas labflow_owner builds. The guard checks rights and hygiene in all of them. */
const OWNED_SCHEMAS = `('app', 'audit', 'platform', 'identity', 'jobs')`;

/**
 * The only identity functions labflow_app may execute, with exact signatures.
 * labflow_app has no grant on any identity table: these are its only way in.
 */
export const IDENTITY_FUNCTIONS: ReadonlySet<string> = new Set([
  'identity.captcha_spend(text,timestamp with time zone)',
  // P0-10a: adds a sealed email to the outbox. There is no way to read one back.
  'identity.email_change_cancel(text)',
  'identity.email_change_cancel_peek(text)',
  'identity.email_change_confirm(uuid,text)',
  'identity.email_change_peek(uuid,text)',
  'identity.email_change_start(uuid,text,text,text)',
  'identity.email_enqueue(uuid,text,interval)',
  'identity.email_held(text)',
  // P0-08: tenancy core. Lab-scoped ones act only on the lab withTenant() set.
  'identity.invitation_issue(text,text,uuid,jsonb,interval)',
  'identity.invitation_peek(text)',
  'identity.invitation_void(text)',
  'identity.lab_member_profiles()',
  'identity.labs_of_user(uuid)',
  'identity.login_lookup(text)',
  'identity.mark_email_verified(uuid)',
  'identity.mfa_accept_step(uuid,bigint)',
  'identity.mfa_begin(uuid,text,text)',
  'identity.mfa_enable(uuid,bigint,text[])',
  'identity.mfa_get(uuid)',
  'identity.mfa_move_begin(uuid,text,text)',
  'identity.mfa_move_finish(uuid,text,bigint,text[])',
  'identity.mfa_move_get(uuid)',
  'identity.mfa_turn_off(uuid)',
  'identity.profile_update(uuid,text,boolean,text,uuid,inet,text)',
  // P1-13e: from a token to its lab, while the link can still be used (security/50).
  'identity.provider_invoice_link(text)',
  'identity.record_event(uuid,text,uuid,inet,text)',
  'identity.recovery_code_use(uuid,text)',
  'identity.recovery_codes_replace(uuid,text[])',
  'identity.register_user(uuid,text,text,text)',
  // P1-11b: the public check of one report. Only what D-40 lists comes out.
  'identity.report_check(text)',
  'identity.session_by_token(text)',
  'identity.session_create(uuid,text,boolean,boolean,interval,text,inet)',
  'identity.session_failure(uuid,text,integer)',
  'identity.session_lock(uuid)',
  'identity.session_mfa_passed(uuid,interval)',
  'identity.session_opened_lab(uuid)',
  'identity.session_revoke(uuid,text)',
  'identity.session_revoke_own(uuid,uuid)',
  'identity.session_rotate(uuid,text,text)',
  'identity.session_touch(uuid)',
  'identity.session_unlock(uuid)',
  'identity.sessions_of_user(uuid)',
  'identity.sessions_revoke_user(uuid,uuid,text)',
  'identity.throttle_clear(text)',
  'identity.throttle_hit(text,interval,integer,interval,interval,integer)',
  'identity.throttle_status(text,interval)',
  'identity.token_consume(identity.token_purpose,text)',
  'identity.token_issue(identity.token_purpose,text,uuid,text,interval)',
  'identity.token_peek(identity.token_purpose,text)',
  'identity.user_profile(uuid)',
]);

export const APP_ROLE = 'labflow_app';
export const OWNER_ROLE = 'labflow_owner';
/** The worker's queue login. Never the API's. */
export const JOBS_ROLE = 'labflow_jobs';

export const JOBS_SCHEMA = 'jobs';
export const PGBOSS_SCHEMA = 'pgboss';
/** Everything labflow_jobs may execute, in any of our schemas or pg-boss's. */
export const JOBS_FUNCTIONS: ReadonlySet<string> = new Set([
  // P0-10b upkeep: ages fixed in SQL, and nothing returned but counts, lab ids,
  // chain positions and hashes.
  'jobs.check_auth_chain(bigint)',
  'jobs.check_lab_chain(uuid,bigint)',
  'jobs.ensure_partitions()',
  'jobs.hold_sweep()',
  'jobs.identity_email_finish(uuid,text)',
  'jobs.identity_email_lock(uuid)',
  'jobs.lab_ids()',
  'jobs.partition_months_left()',
  'jobs.take_pending()',
  'jobs.tidy_identity()',
  'jobs.tidy_lab(uuid)',
  'jobs.upkeep_done(text)',
  'jobs.upkeep_due()',
  'jobs.upkeep_health()',
  'pgboss.job_now()',
]);
/**
 * Every right labflow_jobs holds on a pg-boss table, and there are no others.
 * "RIGHT(column)" is a column right. Nothing on bam: its commands run with the
 * migrating role's rights. Nothing on queue settings or table_name.
 */
export const PGBOSS_GRANTS: Readonly<Record<string, readonly string[]>> = {
  instance: ['DELETE', 'SELECT', 'UPDATE(heartbeat_on)'],
  job: ['INSERT'],
  job_common: ['DELETE', 'INSERT', 'SELECT', 'UPDATE'],
  job_dependency: ['DELETE', 'SELECT'],
  queue: [
    'SELECT',
    ...[
      'active_count',
      'blocked_count',
      'completed_delta',
      'created_delta',
      'deferred_count',
      'delta_on',
      'delta_seconds',
      'failed_count',
      'failed_delta',
      'maintain_on',
      'monitor_claim_on',
      'monitor_on',
      'queued_count',
      'ready_count',
      'ready_history',
      'ready_oldest_seconds',
      'retained_count',
      'retained_on',
      'run_bins',
      'singletons_active',
      'total_count',
      'wait_bins',
    ].map((column) => `UPDATE(${column})`),
  ],
  version: ['SELECT', 'UPDATE(flow_on)', 'UPDATE(monitor_backoff_on)'],
};

/** The exact policy expression Postgres stores for the RLS template. */
export function canonicalTenantExpr(column: string): string {
  return `(${column} = ( SELECT app.current_tenant_id() AS current_tenant_id))`;
}

interface TableRow {
  oid: number;
  name: string;
  rls: boolean;
  forced: boolean;
}

export async function checkSchema(db: Queryable): Promise<Violation[]> {
  // Policy text is printed relative to search_path. With only pg_catalog on the
  // path, every function name comes back schema-qualified, so the comparison
  // below can't be fooled by a same-named function in another schema.
  const current = await db.query("SELECT current_setting('search_path') AS path");
  const saved = (current.rows[0] as { path: string } | undefined)?.path;
  await db.query("SELECT set_config('search_path', 'pg_catalog', false)");
  try {
    return await runChecks(db);
  } finally {
    await db.query("SELECT set_config('search_path', $1, false)", [saved ?? '']);
  }
}

async function runChecks(db: Queryable): Promise<Violation[]> {
  const out: Violation[] = [];
  const add = (check: string, object: string, detail: string): void => {
    out.push({ check, object, detail });
  };

  const tables = (
    await db.query(
      `SELECT c.oid::int AS oid, c.relname AS name,
              c.relrowsecurity AS rls, c.relforcerowsecurity AS forced
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relkind IN ('r', 'p')
        ORDER BY c.relname`,
      [TENANT_SCHEMA],
    )
  ).rows as TableRow[];

  const tenantTables = new Set(
    tables.filter((t) => t.name !== TENANT_ROOT && !GLOBAL_TABLES.has(t.name)).map((t) => t.name),
  );
  const keyColumn = (table: string): string => (table === TENANT_ROOT ? 'id' : 'tenant_id');

  if (!tables.some((t) => t.name === TENANT_ROOT)) {
    add('tenant-root', `app.${TENANT_ROOT}`, 'the tenants table is missing');
  }

  // 1. RLS enabled and forced on every table in app, global ones included.
  for (const t of tables) {
    if (!t.rls) add('rls-enabled', `app.${t.name}`, 'row level security is not enabled');
    if (!t.forced) add('rls-forced', `app.${t.name}`, 'row level security is not forced');
  }

  // 2. Policies.
  const policies = (
    await db.query(
      `SELECT tablename AS table, policyname AS policy, permissive, cmd, qual, with_check
         FROM pg_policies WHERE schemaname = $1 ORDER BY tablename, policyname`,
      [TENANT_SCHEMA],
    )
  ).rows as {
    table: string;
    policy: string;
    permissive: string;
    cmd: string;
    qual: string | null;
    with_check: string | null;
  }[];

  for (const t of tables) {
    if (GLOBAL_TABLES.has(t.name)) continue;
    const expected = canonicalTenantExpr(keyColumn(t.name));
    const mine = policies.filter((p) => p.table === t.name && p.permissive === 'PERMISSIVE');
    if (!mine.some((p) => p.cmd === 'ALL')) {
      add('tenant-policy', `app.${t.name}`, 'no permissive tenant policy for ALL commands');
    }
    // Permissive policies are OR-ed together, so every one must be the template.
    // Restrictive policies can only narrow access and may say anything.
    for (const p of mine) {
      const usesQual = p.cmd !== 'INSERT';
      const usesCheck = p.cmd === 'ALL' || p.cmd === 'INSERT' || p.cmd === 'UPDATE';
      if (usesQual && p.qual !== expected) {
        add('tenant-policy', `app.${t.name}.${p.policy}`, `USING is "${p.qual ?? ''}"`);
      }
      if (usesCheck && p.with_check !== expected && !(p.with_check === null && usesQual)) {
        add('tenant-policy', `app.${t.name}.${p.policy}`, `WITH CHECK is "${p.with_check ?? ''}"`);
      }
    }
  }

  const openPolicies = (
    await db.query(
      `SELECT schemaname || '.' || tablename || '.' || policyname AS object
         FROM pg_policies
        WHERE btrim(coalesce(qual, ''), '() ') = 'true'
           OR btrim(coalesce(with_check, ''), '() ') = 'true'`,
    )
  ).rows as { object: string }[];
  for (const p of openPolicies) add('no-true-policy', p.object, 'policy allows every row');

  // 3 to 6. Tenant column, composite key, FK to tenants, immutable trigger.
  const columns = (
    await db.query(
      `SELECT c.relname AS table, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS notnull
         FROM pg_attribute a
         JOIN pg_class c ON c.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND a.attname = 'tenant_id' AND NOT a.attisdropped`,
      [TENANT_SCHEMA],
    )
  ).rows as { table: string; type: string; notnull: boolean }[];
  const compositeKeys = new Set(
    (
      await db.query(
        `SELECT c.relname AS table
           FROM pg_index i
           JOIN pg_class c ON c.oid = i.indrelid
           JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = $1 AND i.indisunique AND i.indpred IS NULL AND i.indnkeyatts = 2
            AND (SELECT attname FROM pg_attribute WHERE attrelid = c.oid AND attnum = i.indkey[0]) = 'tenant_id'
            AND (SELECT attname FROM pg_attribute WHERE attrelid = c.oid AND attnum = i.indkey[1]) = 'id'`,
        [TENANT_SCHEMA],
      )
    ).rows.map((r) => (r as { table: string }).table),
  );
  const rootFks = new Set(
    (
      await db.query(
        `SELECT c.relname AS table
           FROM pg_constraint k
           JOIN pg_class c ON c.oid = k.conrelid
           JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = $1 AND k.contype = 'f'
            AND k.confrelid = to_regclass($1 || '.' || $2)
            AND array_length(k.conkey, 1) = 1
            AND (SELECT attname FROM pg_attribute WHERE attrelid = k.conrelid AND attnum = k.conkey[1]) = 'tenant_id'
            AND (SELECT attname FROM pg_attribute WHERE attrelid = k.confrelid AND attnum = k.confkey[1]) = 'id'`,
        [TENANT_SCHEMA, TENANT_ROOT],
      )
    ).rows.map((r) => (r as { table: string }).table),
  );
  const guarded = new Set(
    (
      await db.query(
        `SELECT c.relname AS table
           FROM pg_trigger t
           JOIN pg_class c ON c.oid = t.tgrelid
           JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = $1 AND NOT t.tgisinternal AND t.tgenabled <> 'D'
            AND t.tgfoid = 'app.tg_tenant_id_immutable()'::regprocedure`,
        [TENANT_SCHEMA],
      )
    ).rows.map((r) => (r as { table: string }).table),
  );

  for (const name of tenantTables) {
    const col = columns.find((c) => c.table === name);
    const object = `app.${name}`;
    if (!col) {
      add('tenant-column', object, 'no tenant_id column');
    } else {
      if (col.type !== 'uuid') add('tenant-column', object, `tenant_id is ${col.type}, not uuid`);
      if (!col.notnull) add('tenant-column', object, 'tenant_id allows NULL');
    }
    if (!compositeKeys.has(name)) add('composite-key', object, 'no UNIQUE (tenant_id, id)');
    if (!rootFks.has(name)) add('tenant-fk', object, 'tenant_id has no FK to app.tenants (id)');
    if (!guarded.has(name)) add('tenant-immutable', object, 'no tenant_id_immutable trigger');
  }

  // 7. Foreign keys: composite between tenant tables, never CASCADE.
  const fks = (
    await db.query(
      `SELECT k.conname AS name,
              sn.nspname AS source_schema, sc.relname AS source,
              tn.nspname AS target_schema, tc.relname AS target,
              ARRAY(SELECT attname::text FROM unnest(k.conkey) WITH ORDINALITY u(n, o)
                      JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = u.n ORDER BY o) AS source_cols,
              ARRAY(SELECT attname::text FROM unnest(k.confkey) WITH ORDINALITY u(n, o)
                      JOIN pg_attribute a ON a.attrelid = k.confrelid AND a.attnum = u.n ORDER BY o) AS target_cols,
              k.confdeltype::text AS on_delete, k.confupdtype::text AS on_update
         FROM pg_constraint k
         JOIN pg_class sc ON sc.oid = k.conrelid JOIN pg_namespace sn ON sn.oid = sc.relnamespace
         JOIN pg_class tc ON tc.oid = k.confrelid JOIN pg_namespace tn ON tn.oid = tc.relnamespace
        WHERE k.contype = 'f' AND sn.nspname IN ${OWNED_SCHEMAS}`,
    )
  ).rows as {
    name: string;
    source_schema: string;
    source: string;
    target_schema: string;
    target: string;
    source_cols: string[];
    target_cols: string[];
    on_delete: string;
    on_update: string;
  }[];

  for (const fk of fks) {
    const object = `${fk.source_schema}.${fk.source}.${fk.name}`;
    if (fk.on_delete === 'c' || fk.on_update === 'c') {
      add('no-cascade', object, 'ON DELETE or ON UPDATE CASCADE is banned');
    }
    if (fk.target_schema !== TENANT_SCHEMA || fk.source_schema !== TENANT_SCHEMA) continue;
    const targetIsTenantData = tenantTables.has(fk.target) || fk.target === TENANT_ROOT;
    if (!targetIsTenantData) continue;
    if (!tenantTables.has(fk.source)) {
      add('composite-fk', object, 'a global table points at tenant data');
      continue;
    }
    if (fk.target === TENANT_ROOT) continue;
    const at = fk.source_cols.indexOf('tenant_id');
    if (at === -1 || fk.target_cols[at] !== 'tenant_id') {
      add('composite-fk', object, 'FK between tenant tables must pair tenant_id (ADR-006)');
    }
  }

  // 8. Roles: no superuser, BYPASSRLS or role-making rights, no inherited roles.
  const badRoles = (
    await db.query(
      `SELECT rolname AS name FROM pg_roles
        WHERE rolname LIKE 'labflow\\_%'
          AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication)`,
    )
  ).rows as { name: string }[];
  for (const r of badRoles) add('role-attributes', r.name, 'superuser, BYPASSRLS or similar');

  const memberships = (
    await db.query(
      `SELECT m.rolname AS member, p.rolname AS parent
         FROM pg_auth_members am
         JOIN pg_roles m ON m.oid = am.member JOIN pg_roles p ON p.oid = am.roleid
        WHERE m.rolname IN ($1, $2, $3)`,
      [APP_ROLE, OWNER_ROLE, JOBS_ROLE],
    )
  ).rows as { member: string; parent: string }[];
  for (const m of memberships) add('role-membership', m.member, `is a member of ${m.parent}`);

  // 9. What the app and owner roles can do.
  const rights = (
    await db.query(
      `SELECT
         has_schema_privilege($1, 'auth', 'USAGE')       AS app_auth_usage,
         has_schema_privilege($1, 'platform', 'USAGE')   AS app_platform_usage,
         has_schema_privilege($1, 'app', 'CREATE')       AS app_create_app,
         has_schema_privilege($1, 'audit', 'CREATE')     AS app_create_audit,
         has_schema_privilege($1, 'platform', 'CREATE')  AS app_create_platform,
         has_schema_privilege($1, 'identity', 'CREATE')  AS app_create_identity,
         has_schema_privilege($1, 'public', 'CREATE')    AS app_create_public,
         has_database_privilege($1, current_database(), 'CREATE') AS app_create_db,
         has_database_privilege($1, current_database(), 'TEMP')   AS app_temp_db,
         has_database_privilege($2, current_database(), 'CREATE') AS owner_create_db,
         (SELECT pg_get_userbyid(datdba) LIKE 'labflow%' FROM pg_database
           WHERE datname = current_database())          AS labflow_owns_db`,
      [APP_ROLE, OWNER_ROLE],
    )
  ).rows[0] as Record<string, boolean> | undefined;
  for (const [right, held] of Object.entries(rights ?? {})) {
    if (held) add('role-rights', right, 'must be false');
  }

  const appOwns = (
    await db.query(
      `SELECT 'relation ' || relname AS object FROM pg_class WHERE relowner = to_regrole($1)
       UNION ALL SELECT 'schema ' || nspname FROM pg_namespace WHERE nspowner = to_regrole($1)
       UNION ALL SELECT 'function ' || proname FROM pg_proc WHERE proowner = to_regrole($1)`,
      [APP_ROLE],
    )
  ).rows as { object: string }[];
  for (const o of appOwns) add('app-owns-nothing', o.object, `${APP_ROLE} must own no objects`);

  const tablePrivs = (
    await db.query(
      `SELECT n.nspname AS schema, c.relname AS table,
              has_table_privilege($1, c.oid, 'TRUNCATE')   AS truncate,
              has_table_privilege($1, c.oid, 'REFERENCES') AS references,
              has_table_privilege($1, c.oid, 'TRIGGER')    AS trigger,
              has_table_privilege($1, c.oid, 'DELETE')     AS delete
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname IN ${OWNED_SCHEMAS} AND c.relkind IN ('r', 'p')`,
      [APP_ROLE],
    )
  ).rows as {
    schema: string;
    table: string;
    truncate: boolean;
    references: boolean;
    trigger: boolean;
    delete: boolean;
  }[];
  for (const p of tablePrivs) {
    if (p.truncate) add('app-table-rights', p.table, 'TRUNCATE skips RLS and is banned');
    if (p.references) add('app-table-rights', p.table, 'REFERENCES is not needed');
    if (p.trigger) add('app-table-rights', p.table, 'TRIGGER is not needed');
    if (p.delete && !(p.schema === TENANT_SCHEMA && DELETE_ALLOWED.has(p.table))) {
      add('app-table-rights', p.table, 'DELETE is not in DELETE_ALLOWED');
    }
  }

  // 10. SECURITY DEFINER functions: pinned search_path, not executable by PUBLIC.
  const definers = (
    await db.query(
      `SELECT n.nspname || '.' || p.proname AS name,
              coalesce(EXISTS (SELECT 1 FROM unnest(p.proconfig) s WHERE s LIKE 'search_path=%'), false) AS pinned,
              has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname IN ${OWNED_SCHEMAS} AND p.prosecdef`,
    )
  ).rows as { name: string; pinned: boolean; public_exec: boolean }[];
  for (const f of definers) {
    if (!f.pinned) add('definer-hygiene', f.name, 'SECURITY DEFINER without SET search_path');
    if (f.public_exec) add('definer-hygiene', f.name, 'SECURITY DEFINER executable by PUBLIC');
  }

  await checkAudit(db, add, tables);
  await checkIdentity(db, add);
  await checkJobs(db, add);
  return out;
}

/**
 * The queue (security/21 Q3): the app role can't reach it, and the queue role
 * can reach nothing else. Rights are read from the grants themselves, so a
 * grant to PUBLIC or to any other role shows up too.
 */
async function checkJobs(db: Queryable, add: Add): Promise<void> {
  const schemas = (
    await db.query(
      `SELECT n.nspname AS schema, r.rolname AS role, p.priv
         FROM pg_namespace n
        CROSS JOIN unnest(ARRAY['USAGE', 'CREATE']) p(priv)
         JOIN pg_roles r ON r.rolname IN ($1, $2)
        WHERE n.nspname IN ('app', 'audit', 'platform', 'identity', 'auth', 'public', $3, $4)
          AND has_schema_privilege(r.oid, n.oid, p.priv)`,
      [APP_ROLE, JOBS_ROLE, JOBS_SCHEMA, PGBOSS_SCHEMA],
    )
  ).rows as { schema: string; role: string; priv: string }[];
  const isQueue = (schema: string): boolean => schema === JOBS_SCHEMA || schema === PGBOSS_SCHEMA;
  for (const s of schemas) {
    if (s.role === APP_ROLE && isQueue(s.schema)) {
      add('jobs-rights', s.schema, `${APP_ROLE} must not have ${s.priv}`);
    }
    if (s.role === JOBS_ROLE && !(isQueue(s.schema) && s.priv === 'USAGE')) {
      add('jobs-rights', s.schema, `${JOBS_ROLE} must not have ${s.priv}`);
    }
  }

  const database = (
    await db.query(
      `SELECT p.priv FROM unnest(ARRAY['CREATE', 'TEMP']) p(priv)
        WHERE has_database_privilege($1, current_database(), p.priv)`,
      [JOBS_ROLE],
    )
  ).rows as { priv: string }[];
  for (const d of database) add('jobs-rights', 'database', `${JOBS_ROLE} must not have ${d.priv}`);

  const owned = (
    await db.query(
      `SELECT 'relation ' || relname AS object FROM pg_class WHERE relowner = to_regrole($1)
       UNION ALL SELECT 'schema ' || nspname FROM pg_namespace WHERE nspowner = to_regrole($1)
       UNION ALL SELECT 'function ' || proname FROM pg_proc WHERE proowner = to_regrole($1)`,
      [JOBS_ROLE],
    )
  ).rows as { object: string }[];
  for (const o of owned) add('jobs-owns-nothing', o.object, `${JOBS_ROLE} must own no objects`);

  // Every table and column grant that isn't the owner's: all of them in jobs and
  // pgboss, and any held by labflow_jobs in the other schemas.
  const grants = (
    await db.query(
      `WITH acl AS (
         SELECT c.relnamespace, c.relname, NULL::name AS col, x.*
           FROM pg_class c, aclexplode(c.relacl) x
         UNION ALL
         SELECT c.relnamespace, c.relname, a.attname, x.*
           FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND NOT a.attisdropped,
                aclexplode(a.attacl) x)
       SELECT n.nspname AS schema, acl.relname AS table,
              CASE WHEN acl.grantee = 0 THEN 'PUBLIC'
                   ELSE pg_get_userbyid(acl.grantee)::text END AS role,
              acl.privilege_type || coalesce('(' || acl.col || ')', '') AS right,
              acl.is_grantable AS grantable
         FROM acl JOIN pg_namespace n ON n.oid = acl.relnamespace
        WHERE acl.grantee <> to_regrole($1)
          AND (n.nspname IN ($2, $3)
               OR (n.nspname IN ('app', 'audit', 'platform', 'identity', 'auth', 'public')
                   AND acl.grantee IN (0, to_regrole($4))))`,
      [OWNER_ROLE, JOBS_SCHEMA, PGBOSS_SCHEMA, JOBS_ROLE],
    )
  ).rows as { schema: string; table: string; role: string; right: string; grantable: boolean }[];
  const held = new Map<string, Set<string>>();
  for (const g of grants) {
    const object = `${g.schema}.${g.table}`;
    const listed =
      g.role === JOBS_ROLE &&
      g.schema === PGBOSS_SCHEMA &&
      Object.hasOwn(PGBOSS_GRANTS, g.table) &&
      PGBOSS_GRANTS[g.table]?.includes(g.right) === true;
    if (!listed) add('jobs-grants', object, `${g.role} has ${g.right}, which is not listed`);
    if (g.grantable) add('jobs-grants', object, `${g.role} may pass ${g.right} on`);
    if (listed) held.set(g.table, (held.get(g.table) ?? new Set()).add(g.right));
  }
  for (const [table, rights] of Object.entries(PGBOSS_GRANTS)) {
    for (const right of rights) {
      if (held.get(table)?.has(right) !== true) {
        add('jobs-grants', `${PGBOSS_SCHEMA}.${table}`, `${JOBS_ROLE} needs ${right}`);
      }
    }
  }

  const functions = (
    await db.query(
      `SELECT n.nspname AS schema, p.oid::regprocedure::text AS signature, p.prosecdef AS definer,
              has_function_privilege($1, p.oid, 'EXECUTE') AS jobs_exec,
              has_function_privilege($2, p.oid, 'EXECUTE') AS app_exec
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname IN ('app', 'audit', 'platform', 'identity', $3, $4)`,
      [JOBS_ROLE, APP_ROLE, JOBS_SCHEMA, PGBOSS_SCHEMA],
    )
  ).rows as {
    schema: string;
    signature: string;
    definer: boolean;
    jobs_exec: boolean;
    app_exec: boolean;
  }[];
  for (const f of functions) {
    const listed = JOBS_FUNCTIONS.has(f.signature);
    if (f.jobs_exec && !listed) {
      add('jobs-functions', f.signature, `${JOBS_ROLE} may execute it but it is not listed`);
    }
    if (isQueue(f.schema) && f.app_exec) {
      add('jobs-functions', f.signature, `${APP_ROLE} must not execute it`);
    }
    if (f.schema === JOBS_SCHEMA && !f.definer) {
      add('jobs-functions', f.signature, 'jobs functions must be SECURITY DEFINER');
    }
    if (f.schema === PGBOSS_SCHEMA && f.definer) {
      add('jobs-functions', f.signature, "pg-boss's functions must not be SECURITY DEFINER");
    }
  }
  for (const signature of JOBS_FUNCTIONS) {
    const f = functions.find((x) => x.signature === signature);
    if (!f) add('jobs-functions', signature, 'missing (signature changed?)');
    else if (!f.jobs_exec) add('jobs-functions', signature, `${JOBS_ROLE} needs EXECUTE`);
  }

  // The only way a pointer gets written: AFTER INSERT, per row (type 5).
  const triggers = (
    await db.query(
      `SELECT t.tgrelid::regclass::text AS table, t.tgfoid::regproc::text AS fn
         FROM pg_trigger t
        WHERE NOT t.tgisinternal AND t.tgtype = 5 AND t.tgenabled IN ('O', 'A')`,
    )
  ).rows as { table: string; fn: string }[];
  for (const [table, fn] of [
    ['app.outbox', 'jobs.tg_point_lab'],
    ['identity.email_outbox', 'jobs.tg_point_identity'],
    ['app.tenants', 'jobs.tg_index_lab'],
  ] as const) {
    if (!triggers.some((t) => t.table === table && t.fn === fn)) {
      add('jobs-triggers', table, `no ${fn} trigger (AFTER INSERT)`);
    }
  }
}

/** The identity schema: no table rights for the app, a pinned function list (security/15). */
async function checkIdentity(db: Queryable, add: Add): Promise<void> {
  const q = (name: string): string => `${IDENTITY_SCHEMA}.${name}`;

  const rights = (
    await db.query(
      `SELECT c.relname AS table, r.priv,
              CASE WHEN r.priv IN ('SELECT', 'INSERT', 'UPDATE')
                   THEN has_any_column_privilege($1, c.oid, r.priv)
                   ELSE has_table_privilege($1, c.oid, r.priv) END AS held
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) r(priv)
        WHERE n.nspname = $2 AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')`,
      [APP_ROLE, IDENTITY_SCHEMA],
    )
  ).rows as { table: string; priv: string; held: boolean }[];
  for (const r of rights) {
    if (r.held) add('identity-app-rights', q(r.table), `${APP_ROLE} must not have ${r.priv}`);
  }

  const functions = (
    await db.query(
      `SELECT p.oid::regprocedure::text AS signature, p.prosecdef AS definer,
              has_function_privilege($1, p.oid, 'EXECUTE') AS app_exec
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = $2`,
      [APP_ROLE, IDENTITY_SCHEMA],
    )
  ).rows as { signature: string; definer: boolean; app_exec: boolean }[];
  for (const f of functions) {
    const listed = IDENTITY_FUNCTIONS.has(f.signature);
    if (f.app_exec && !listed) {
      add('identity-functions', f.signature, `${APP_ROLE} may execute it but it is not listed`);
    }
    if (listed && !f.definer) {
      add('identity-functions', f.signature, 'listed functions must be SECURITY DEFINER');
    }
  }
  for (const signature of IDENTITY_FUNCTIONS) {
    const f = functions.find((x) => x.signature === signature);
    if (!f) add('identity-functions', signature, 'missing (signature changed?)');
    else if (!f.app_exec) add('identity-functions', signature, `${APP_ROLE} needs EXECUTE`);
  }

  // Sign-in events: chained on insert, append only, head moves forward only.
  const triggers = (
    await db.query(
      `SELECT c.relname AS table, pn.nspname || '.' || p.proname AS fn,
              t.tgtype::int AS type, t.tgenabled::text AS enabled
         FROM pg_trigger t
         JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_proc p ON p.oid = t.tgfoid JOIN pg_namespace pn ON pn.oid = p.pronamespace
        WHERE n.nspname = $1 AND NOT t.tgisinternal`,
      [IDENTITY_SCHEMA],
    )
  ).rows as { table: string; fn: string; type: number; enabled: string }[];
  const expected: { table: string; fn: string; type: number; what: string }[] = [
    {
      table: 'auth_events',
      fn: 'identity.tg_chain_auth_event',
      type: 7,
      what: 'chain (BEFORE INSERT)',
    },
    { table: 'auth_events', fn: 'identity.tg_append_only', type: 27, what: 'append only' },
    { table: 'auth_events', fn: 'identity.tg_append_only', type: 34, what: 'no truncate' },
    {
      table: 'auth_chain_head',
      fn: 'identity.tg_chain_head_guard',
      type: 27,
      what: 'forward only',
    },
    { table: 'auth_chain_head', fn: 'identity.tg_chain_head_guard', type: 34, what: 'no truncate' },
    { table: 'users', fn: 'identity.tg_user_disabled', type: 19, what: 'disable revokes sessions' },
  ];
  for (const e of expected) {
    const ok = triggers.some(
      (t) =>
        t.table === e.table &&
        t.fn === e.fn &&
        t.type === e.type &&
        (t.enabled === 'O' || t.enabled === 'A'),
    );
    if (!ok) add('identity-triggers', q(e.table), `no ${e.what} trigger`);
  }
}

type Add = (check: string, object: string, detail: string) => void;

interface TriggerRow {
  table: string;
  name: string;
  fn: string;
  type: number;
  enabled: string;
  deferred: boolean;
  args: string;
}

interface TriggerSpec {
  fn: string;
  /** pg_trigger.tgtype: 1 row, 2 before, 4 insert, 8 delete, 16 update, 32 truncate. */
  type: number;
  deferred?: boolean;
  args?: string;
  what: string;
}

const STAMP: TriggerSpec = { fn: 'audit.tg_stamp_event', type: 7, what: 'stamp (BEFORE INSERT)' };
const APPEND_ONLY: TriggerSpec = {
  fn: 'audit.tg_append_only',
  type: 27,
  what: 'append only (BEFORE UPDATE OR DELETE)',
};
const NO_TRUNCATE: TriggerSpec = {
  fn: 'audit.tg_append_only',
  type: 34,
  what: 'no truncate (BEFORE TRUNCATE)',
};
const SEAL: TriggerSpec = {
  fn: 'audit.tg_seal_event',
  type: 5,
  deferred: true,
  what: 'seal (deferred AFTER INSERT)',
};
const HEAD_FORWARD: TriggerSpec = {
  fn: 'audit.tg_chain_head_guard',
  type: 27,
  what: 'forward only (BEFORE UPDATE OR DELETE)',
};
const HEAD_NO_TRUNCATE: TriggerSpec = {
  fn: 'audit.tg_chain_head_guard',
  type: 34,
  what: 'no truncate (BEFORE TRUNCATE)',
};
const ROW_CHANGE = 'audit.tg_record_change';

const matches = (t: TriggerRow, spec: TriggerSpec): boolean =>
  t.fn === spec.fn &&
  t.type === spec.type &&
  (t.enabled === 'O' || t.enabled === 'A') &&
  t.deferred === (spec.deferred ?? false) &&
  (spec.args === undefined || t.args === spec.args);

/** The audit schema (SEC-C-13). */
async function checkAudit(db: Queryable, add: Add, appTables: readonly TableRow[]): Promise<void> {
  const tables = (
    await db.query(
      `SELECT c.relname AS name, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced,
              c.relispartition AS partition,
              (SELECT p.relname FROM pg_inherits i JOIN pg_class p ON p.oid = i.inhparent
                WHERE i.inhrelid = c.oid) AS parent
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relkind IN ('r', 'p')
        ORDER BY c.relname`,
      [AUDIT_SCHEMA],
    )
  ).rows as {
    name: string;
    rls: boolean;
    forced: boolean;
    partition: boolean;
    parent: string | null;
  }[];
  const q = (name: string): string => `${AUDIT_SCHEMA}.${name}`;

  for (const name of [AUDIT_EVENTS, AUDIT_HEADS]) {
    if (!tables.some((t) => t.name === name)) add('audit-tables', q(name), 'missing');
  }

  // RLS forced and the tenant template on the parent and every partition.
  const policies = (
    await db.query(
      `SELECT tablename AS table, policyname AS policy, permissive, cmd, qual, with_check
         FROM pg_policies WHERE schemaname = $1`,
      [AUDIT_SCHEMA],
    )
  ).rows as {
    table: string;
    policy: string;
    permissive: string;
    cmd: string;
    qual: string | null;
    with_check: string | null;
  }[];
  const expected = canonicalTenantExpr('tenant_id');
  const columns = (
    await db.query(
      `SELECT c.relname AS table, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS notnull
         FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND a.attname = 'tenant_id' AND NOT a.attisdropped`,
      [AUDIT_SCHEMA],
    )
  ).rows as { table: string; type: string; notnull: boolean }[];
  const rootFks = new Set(
    (
      await db.query(
        `SELECT c.relname AS table
           FROM pg_constraint k
           JOIN pg_class c ON c.oid = k.conrelid
           JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = $1 AND k.contype = 'f'
            AND k.confrelid = to_regclass($2 || '.' || $3)
            AND array_length(k.conkey, 1) = 1
            AND (SELECT attname FROM pg_attribute WHERE attrelid = k.conrelid AND attnum = k.conkey[1]) = 'tenant_id'
            AND (SELECT attname FROM pg_attribute WHERE attrelid = k.confrelid AND attnum = k.confkey[1]) = 'id'`,
        [AUDIT_SCHEMA, TENANT_SCHEMA, TENANT_ROOT],
      )
    ).rows.map((r) => (r as { table: string }).table),
  );

  for (const t of tables) {
    const object = q(t.name);
    if (!t.rls) add('audit-rls', object, 'row level security is not enabled');
    if (!t.forced) add('audit-rls', object, 'row level security is not forced');
    const mine = policies.filter((p) => p.table === t.name && p.permissive === 'PERMISSIVE');
    if (!mine.some((p) => p.cmd === 'ALL')) {
      add('audit-policy', object, 'no permissive tenant policy for ALL commands');
    }
    for (const p of mine) {
      if (p.qual !== expected)
        add('audit-policy', `${object}.${p.policy}`, `USING is "${p.qual ?? ''}"`);
      if (p.with_check !== expected && !(p.with_check === null && p.cmd !== 'INSERT')) {
        add('audit-policy', `${object}.${p.policy}`, `WITH CHECK is "${p.with_check ?? ''}"`);
      }
    }
    const col = columns.find((c) => c.table === t.name);
    if (!col) add('audit-tenant', object, 'no tenant_id column');
    else {
      if (col.type !== 'uuid') add('audit-tenant', object, `tenant_id is ${col.type}, not uuid`);
      if (!col.notnull) add('audit-tenant', object, 'tenant_id allows NULL');
    }
    if (!rootFks.has(t.name))
      add('audit-tenant', object, 'tenant_id has no FK to app.tenants (id)');
  }

  // What the app role may do: exactly APP_AUDIT_GRANTS, nothing on partitions.
  const rights = (
    await db.query(
      `SELECT c.relname AS table, r.priv,
              CASE WHEN r.priv = 'UPDATE' THEN has_any_column_privilege($1, c.oid, r.priv)
                   ELSE has_table_privilege($1, c.oid, r.priv) END AS held
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) r(priv)
        WHERE n.nspname = $2 AND c.relkind IN ('r', 'p', 'v', 'm', 'S')`,
      [APP_ROLE, AUDIT_SCHEMA],
    )
  ).rows as { table: string; priv: string; held: boolean }[];
  for (const r of rights) {
    if (r.held && !(APP_AUDIT_GRANTS[r.table] ?? []).includes(r.priv)) {
      add('audit-app-rights', q(r.table), `${APP_ROLE} must not have ${r.priv}`);
    }
  }
  for (const [table, privs] of Object.entries(APP_AUDIT_GRANTS)) {
    for (const priv of privs) {
      if (!rights.some((r) => r.table === table && r.priv === priv && r.held)) {
        add('audit-app-rights', q(table), `${APP_ROLE} needs ${priv}`);
      }
    }
  }

  // Triggers. Audit tables carry exactly the expected ones, switched on.
  const triggers = (
    await db.query(
      `SELECT n.nspname || '.' || c.relname AS table, t.tgname AS name,
              pn.nspname || '.' || p.proname AS fn, t.tgtype::int AS type, t.tgenabled::text AS enabled,
              (t.tgdeferrable AND t.tginitdeferred) AS deferred,
              CASE WHEN t.tgnargs = 0 THEN '' ELSE split_part(encode(t.tgargs, 'escape'), '\\000', 1) END AS args
         FROM pg_trigger t
         JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_proc p ON p.oid = t.tgfoid JOIN pg_namespace pn ON pn.oid = p.pronamespace
        WHERE n.nspname IN ($1, $2) AND NOT t.tgisinternal`,
      [AUDIT_SCHEMA, TENANT_SCHEMA],
    )
  ).rows as TriggerRow[];

  const expectTriggers = (table: string, specs: readonly TriggerSpec[]): void => {
    const mine = triggers.filter((t) => t.table === table);
    for (const spec of specs) {
      if (!mine.some((t) => matches(t, spec)))
        add('audit-triggers', table, `no ${spec.what} trigger`);
    }
    for (const t of mine) {
      if (!specs.some((spec) => matches(t, spec))) {
        add('audit-triggers', `${table}.${t.name}`, 'unexpected, changed or disabled trigger');
      }
    }
  };
  for (const t of tables) {
    if (t.name === AUDIT_EVENTS || t.parent === AUDIT_EVENTS) {
      expectTriggers(q(t.name), [STAMP, APPEND_ONLY, NO_TRUNCATE, SEAL]);
    } else if (t.name === AUDIT_HEADS) {
      expectTriggers(q(t.name), [HEAD_FORWARD, HEAD_NO_TRUNCATE]);
    } else {
      expectTriggers(q(t.name), []);
    }
  }

  // Every tenant table records its changes (AFTER INSERT OR UPDATE OR DELETE, per row).
  for (const t of appTables) {
    if (GLOBAL_TABLES.has(t.name) || AUDIT_EXEMPT.has(t.name)) continue;
    const table = `${TENANT_SCHEMA}.${t.name}`;
    const spec: TriggerSpec = {
      fn: ROW_CHANGE,
      type: 29,
      args: t.name === TENANT_ROOT ? 'id' : '',
      what: 'audit_row_change',
    };
    if (!triggers.some((x) => x.table === table && matches(x, spec))) {
      add(
        'audit-row-change',
        table,
        'no audit_row_change trigger (AFTER INSERT OR UPDATE OR DELETE)',
      );
    }
  }

  // Partitions exist for this month and next month (UTC).
  const cover = (
    await db.query(
      `WITH b AS (
         SELECT substring(pg_get_expr(c.relpartbound, c.oid) FROM 'FROM \\(''([^'']+)''\\)')::timestamptz AS lo,
                substring(pg_get_expr(c.relpartbound, c.oid) FROM 'TO \\(''([^'']+)''\\)')::timestamptz AS hi
           FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
          WHERE i.inhparent = to_regclass($1 || '.' || $2)),
       m AS (
         SELECT (date_trunc('month', now() AT TIME ZONE 'UTC') + make_interval(months => k)) AT TIME ZONE 'UTC' AS at
           FROM generate_series(0, 1) k)
       SELECT to_char(m.at AT TIME ZONE 'UTC', 'YYYY-MM') AS month,
              EXISTS (SELECT 1 FROM b WHERE b.lo <= m.at AND m.at < b.hi
                         AND b.lo <= m.at + interval '1 month' - interval '1 microsecond'
                         AND m.at + interval '1 month' - interval '1 microsecond' < b.hi) AS covered
         FROM m`,
      [AUDIT_SCHEMA, AUDIT_EVENTS],
    )
  ).rows as { month: string; covered: boolean }[];
  for (const c of cover) {
    if (!c.covered) add('audit-partitions', q(AUDIT_EVENTS), `no partition covers ${c.month}`);
  }
}

export function formatViolations(violations: readonly Violation[]): string {
  return violations.map((v) => `  [${v.check}] ${v.object}: ${v.detail}`).join('\n');
}
