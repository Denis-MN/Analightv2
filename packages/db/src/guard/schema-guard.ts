// Schema guard (P0-03, REQ-TEN-01, REQ-TEN-03, CTL-02, ADR-006).
//
// Reads the live catalog and lists every break of the tenancy rules. CI runs it
// on a freshly migrated database and fails on any violation. P0-04 builds the
// isolation suite on top of it.
//
// P0-05 adds the audit schema (SEC-C-13, REQ-CMP-01, CTL-70, ADR-013).
// P0-07 adds the identity schema (architecture/21, security/15 answer 7).
//
// Adding a name to GLOBAL_TABLES, DELETE_ALLOWED, AUDIT_EXEMPT, APP_AUDIT_GRANTS or
// IDENTITY_FUNCTIONS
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

/** Tenant tables in app whose changes are not recorded in the audit log. */
export const AUDIT_EXEMPT: ReadonlySet<string> = new Set<string>();
export const AUDIT_SCHEMA = 'audit';
export const AUDIT_EVENTS = 'audit_events';
export const AUDIT_HEADS = 'chain_heads';
/** The only rights labflow_app holds on audit tables. Partitions get none. */
export const APP_AUDIT_GRANTS: Readonly<Record<string, readonly string[]>> = {
  [AUDIT_EVENTS]: ['SELECT', 'INSERT'],
};

export const IDENTITY_SCHEMA = 'identity';
/** Schemas labflow_owner builds. The guard checks rights and hygiene in all of them. */
const OWNED_SCHEMAS = `('app', 'audit', 'platform', 'identity')`;

/**
 * The only identity functions labflow_app may execute, with exact signatures.
 * labflow_app has no grant on any identity table: these are its only way in.
 */
export const IDENTITY_FUNCTIONS: ReadonlySet<string> = new Set([
  'identity.captcha_spend(text,timestamp with time zone)',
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
  'identity.record_event(uuid,text,uuid,inet,text)',
  'identity.recovery_code_use(uuid,text)',
  'identity.register_user(uuid,text,text,text)',
  'identity.session_by_token(text)',
  'identity.session_create(uuid,text,boolean,boolean,interval,text,inet)',
  'identity.session_failure(uuid,text,integer)',
  'identity.session_lock(uuid)',
  'identity.session_mfa_passed(uuid,interval)',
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
        WHERE m.rolname IN ($1, $2)`,
      [APP_ROLE, OWNER_ROLE],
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
  return out;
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
