// Schema guard (P0-03, REQ-TEN-01, REQ-TEN-03, CTL-02, ADR-006).
//
// Reads the live catalog and lists every break of the tenancy rules. CI runs it
// on a freshly migrated database and fails on any violation. P0-04 builds the
// isolation suite on top of it.
//
// Adding a name to GLOBAL_TABLES or DELETE_ALLOWED weakens isolation. That
// change needs a Security handoff (CODEOWNERS and the review gate flag it).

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
        WHERE k.contype = 'f' AND sn.nspname IN ('app', 'audit', 'platform')`,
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
      `SELECT c.relname AS table,
              has_table_privilege($1, c.oid, 'TRUNCATE')   AS truncate,
              has_table_privilege($1, c.oid, 'REFERENCES') AS references,
              has_table_privilege($1, c.oid, 'TRIGGER')    AS trigger,
              has_table_privilege($1, c.oid, 'DELETE')     AS delete
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname IN ('app', 'audit', 'platform') AND c.relkind IN ('r', 'p')`,
      [APP_ROLE],
    )
  ).rows as {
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
    if (p.delete && !DELETE_ALLOWED.has(p.table)) {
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
        WHERE n.nspname IN ('app', 'audit', 'platform') AND p.prosecdef`,
    )
  ).rows as { name: string; pinned: boolean; public_exec: boolean }[];
  for (const f of definers) {
    if (!f.pinned) add('definer-hygiene', f.name, 'SECURITY DEFINER without SET search_path');
    if (f.public_exec) add('definer-hygiene', f.name, 'SECURITY DEFINER executable by PUBLIC');
  }

  return out;
}

export function formatViolations(violations: readonly Violation[]): string {
  return violations.map((v) => `  [${v.check}] ${v.object}: ${v.detail}`).join('\n');
}
