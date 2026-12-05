// Tenant isolation suite engine (P0-04, REQ-TEN-04, doc 10 section 2 checks 1 and 2).
//
// Discovers every table in app from the live catalog, builds one row per lab
// for two labs, then proves, through withTenant() as labflow_app:
//   * a lab reads only its own rows, and can't read the other lab's row by id
//   * a lab can't insert a row for the other lab
//   * a lab can't update or delete the other lab's row
//   * a lab can't link a row to the other lab's row through any foreign key
//   * with no lab set, every table returns nothing
// Probing writes always roll back. Checks run both ways (A against B, B against A).
//
// The engine takes the fixture list as an argument so its own tests can hand
// it deliberately leaky tables and prove it catches them.
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { sql, type SQL } from 'drizzle-orm';
import { GLOBAL_TABLES, TENANT_ROOT, TENANT_SCHEMA } from '../../src/guard/schema-guard.js';
import type { Database, TenantContext } from '../../src/tenant/with-tenant.js';
import type { Fixture } from './fixtures.js';
import { createTenant, pgCode } from '../db/helpers.js';

export interface IsolationFailure {
  table: string;
  check: string;
  detail: string;
}

interface ForeignKey {
  source: string[];
  target: string;
  targetCols: string[];
}

interface TableInfo {
  name: string;
  keyColumn: string;
  fks: ForeignKey[];
}

export interface SuiteInput {
  owner: pg.Client;
  rawApp: pg.Client;
  db: Database;
  fixtures: Readonly<Record<string, Fixture>>;
  /** Limit the behaviour checks to these tables. Discovery always covers every table. */
  only?: (table: string) => boolean;
}

export interface SuiteResult {
  tables: string[];
  failures: IsolationFailure[];
}

const ident = (name: string): SQL => sql`${sql.identifier(TENANT_SCHEMA)}.${sql.identifier(name)}`;
const quote = (name: string): string => `"${name.replace(/"/g, '""')}"`;

class Probe extends Error {
  constructor(readonly rowCount: number) {
    super('probe');
  }
}

type Attempt = { ok: true; rowCount: number } | { ok: false; code: string };

/** Runs one statement as the app role and always rolls it back. */
async function attempt(db: Database, ctx: TenantContext, query: SQL): Promise<Attempt> {
  try {
    await db.withTenant(ctx, async (tx) => {
      const r = await tx.execute(query);
      throw new Probe(r.rowCount ?? 0);
    });
  } catch (error) {
    if (error instanceof Probe) return { ok: true, rowCount: error.rowCount };
    return { ok: false, code: pgCode(error) ?? (error instanceof Error ? error.name : 'unknown') };
  }
  return { ok: false, code: 'unreachable' };
}

async function discover(owner: pg.Client): Promise<TableInfo[]> {
  const tables = await owner.query<{ name: string }>(
    `SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND c.relkind IN ('r', 'p') ORDER BY c.relname`,
    [TENANT_SCHEMA],
  );
  const fks = await owner.query<{
    table: string;
    source: string[];
    target: string;
    target_cols: string[];
  }>(
    `SELECT sc.relname AS table, tc.relname AS target,
            ARRAY(SELECT attname::text FROM unnest(k.conkey) WITH ORDINALITY u(n, o)
                    JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = u.n ORDER BY o) AS source,
            ARRAY(SELECT attname::text FROM unnest(k.confkey) WITH ORDINALITY u(n, o)
                    JOIN pg_attribute a ON a.attrelid = k.confrelid AND a.attnum = u.n ORDER BY o) AS target_cols
       FROM pg_constraint k
       JOIN pg_class sc ON sc.oid = k.conrelid JOIN pg_namespace sn ON sn.oid = sc.relnamespace
       JOIN pg_class tc ON tc.oid = k.confrelid JOIN pg_namespace tn ON tn.oid = tc.relnamespace
      WHERE k.contype = 'f' AND sn.nspname = $1 AND tn.nspname = $1`,
    [TENANT_SCHEMA],
  );
  return tables.rows
    .filter((t) => !GLOBAL_TABLES.has(t.name))
    .map((t) => ({
      name: t.name,
      keyColumn: t.name === TENANT_ROOT ? 'id' : 'tenant_id',
      fks: fks.rows
        .filter((f) => f.table === t.name && f.target !== TENANT_ROOT)
        .map((f) => ({ source: f.source, target: f.target, targetCols: f.target_cols })),
    }));
}

/** Parents before children. Returns null on a cycle. */
function order(tables: TableInfo[]): TableInfo[] | null {
  const byName = new Map(tables.map((t) => [t.name, t]));
  const done = new Set<string>();
  const out: TableInfo[] = [];
  let progress = true;
  while (out.length < tables.length && progress) {
    progress = false;
    for (const t of tables) {
      if (done.has(t.name)) continue;
      const ready = t.fks.every(
        (f) => f.target === t.name || done.has(f.target) || !byName.has(f.target),
      );
      if (ready) {
        out.push(t);
        done.add(t.name);
        progress = true;
      }
    }
  }
  return out.length === tables.length ? out : null;
}

export async function runIsolationSuite(input: SuiteInput): Promise<SuiteResult> {
  const { owner, rawApp, db, fixtures } = input;
  const failures: IsolationFailure[] = [];
  const fail = (table: string, check: string, detail: string): void => {
    failures.push({ table, check, detail });
  };

  const all = await discover(owner);
  const names = all.map((t) => t.name);

  // Discovery: every table must have a fixture, and no fixture may be stale.
  for (const t of all) {
    if (t.name !== TENANT_ROOT && !(t.name in fixtures)) {
      fail(t.name, 'fixture-missing', 'add an entry to test/isolation/fixtures.ts');
    }
  }
  for (const name of Object.keys(fixtures)) {
    if (!names.includes(name)) fail(name, 'fixture-stale', 'no such table in app');
  }

  const tested = all.filter(
    (t) => (t.name === TENANT_ROOT || t.name in fixtures) && (input.only?.(t.name) ?? true),
  );
  const ordered = order(tested);
  if (!ordered) {
    fail('*', 'fixture-order', 'foreign keys form a cycle; the suite needs extending');
    return { tables: names, failures };
  }

  // Two synthetic labs and one row per lab in every table.
  const run = randomUUID().slice(0, 8);
  const labs = [randomUUID(), randomUUID()] as const;
  await createTenant(owner, labs[0], `iso-a-${run}`);
  await createTenant(owner, labs[1], `iso-b-${run}`);
  const rowId = new Map<string, string>(); // `${table}:${lab}` -> id
  for (const lab of labs) rowId.set(`${TENANT_ROOT}:${lab}`, lab);

  const valuesFor = (
    t: TableInfo,
    lab: string,
    override?: { fk: ForeignKey; lab: string },
  ): Record<string, unknown> | string => {
    const values: Record<string, unknown> = { ...(fixtures[t.name]?.(lab) ?? {}), tenant_id: lab };
    for (const fk of t.fks) {
      const fkLab = override?.fk === fk ? override.lab : lab;
      for (const [i, col] of fk.source.entries()) {
        const targetCol = fk.targetCols[i];
        if (targetCol === 'tenant_id') {
          if (col !== 'tenant_id') return `FK ${fk.source.join(',')} maps tenant_id to ${col}`;
          continue;
        }
        if (targetCol !== 'id') return `FK ${fk.source.join(',')} targets ${targetCol ?? '?'}`;
        const parent = rowId.get(`${fk.target}:${fkLab}`);
        if (!parent) return `no ${fk.target} row for the lab`;
        values[col] = parent;
      }
    }
    return values;
  };

  // No RETURNING: it would also need the read policy to pass, which could hide
  // a policy that is open for writes only.
  const insertSql = (t: TableInfo, values: Record<string, unknown>): SQL => {
    const cols = Object.keys(values);
    return sql`INSERT INTO ${ident(t.name)} (${sql.join(
      cols.map((c) => sql.identifier(c)),
      sql`, `,
    )}) VALUES (${sql.join(
      cols.map((c) => sql`${values[c]}`),
      sql`, `,
    )})`;
  };

  for (const t of ordered) {
    if (t.name === TENANT_ROOT) continue;
    for (const lab of labs) {
      const values = valuesFor(t, lab);
      if (typeof values === 'string') {
        fail(t.name, 'fixture-build', values);
        continue;
      }
      const cols = Object.keys(values);
      await owner.query('BEGIN');
      try {
        await owner.query("SELECT set_config('app.tenant_id', $1, true)", [lab]);
        const r = await owner.query<{ id: string }>(
          `INSERT INTO ${TENANT_SCHEMA}.${quote(t.name)} (${cols.map(quote).join(', ')})
           VALUES (${cols.map((_, i) => `$${String(i + 1)}`).join(', ')}) RETURNING id`,
          cols.map((c) => values[c]),
        );
        await owner.query('COMMIT');
        rowId.set(`${t.name}:${lab}`, r.rows[0]?.id ?? '');
      } catch (error) {
        await owner.query('ROLLBACK');
        fail(t.name, 'fixture-build', `insert failed: ${pgCode(error) ?? String(error)}`);
      }
    }
  }

  const ctx = (lab: string): TenantContext => ({
    tenantId: lab,
    userId: randomUUID(),
    requestId: `isolation-${run}`,
  });

  for (const t of ordered) {
    // No lab set: nothing visible.
    const none = await rawApp.query<{ n: string }>(
      `SELECT count(*) AS n FROM ${TENANT_SCHEMA}.${quote(t.name)}`,
    );
    if (none.rows[0]?.n !== '0') fail(t.name, 'no-context-read', `${none.rows[0]?.n ?? '?'} rows`);

    for (const [me, other] of [
      [labs[0], labs[1]],
      [labs[1], labs[0]],
    ] as const) {
      const key = sql.identifier(t.keyColumn);
      const otherId = rowId.get(`${t.name}:${other}`);
      if (!otherId) continue;

      // Read: only my lab's rows, and at least my own fixture row.
      const seen = await db.withTenant(ctx(me), async (tx) => {
        const r = await tx.execute<{ k: string }>(
          sql`SELECT DISTINCT ${key}::text AS k FROM ${ident(t.name)}`,
        );
        return r.rows.map((row) => row.k);
      });
      if (seen.some((k) => k !== me)) fail(t.name, 'cross-read', 'saw another lab rows');
      if (!seen.includes(me)) fail(t.name, 'own-read', 'could not see its own row');

      const byId = await db.withTenant(ctx(me), async (tx) => {
        const r = await tx.execute(sql`SELECT 1 FROM ${ident(t.name)} WHERE id = ${otherId}`);
        return r.rows.length;
      });
      if (byId !== 0) fail(t.name, 'cross-read-by-id', 'read another lab row by id');

      // Update and delete of the other lab's row: no rows touched, or refused.
      for (const [check, query] of [
        ['cross-update', sql`UPDATE ${ident(t.name)} SET ${key} = ${key} WHERE id = ${otherId}`],
        ['cross-delete', sql`DELETE FROM ${ident(t.name)} WHERE id = ${otherId}`],
      ] as const) {
        const r = await attempt(db, ctx(me), query);
        if (r.ok && r.rowCount > 0) fail(t.name, check, `${String(r.rowCount)} rows changed`);
      }

      if (t.name === TENANT_ROOT) continue;

      // Insert a row for the other lab while working as mine.
      const foreign = valuesFor(t, other);
      if (typeof foreign !== 'string') {
        const r = await attempt(db, ctx(me), insertSql(t, foreign));
        if (r.ok) fail(t.name, 'cross-insert', 'inserted a row for another lab');
      }

      // Link my row to the other lab's parent through each foreign key.
      for (const fk of t.fks) {
        const linked = valuesFor(t, me, { fk, lab: other });
        if (typeof linked === 'string') continue;
        const r = await attempt(db, ctx(me), insertSql(t, linked));
        if (r.ok) {
          fail(t.name, 'cross-link', `FK ${fk.source.join(',')} linked to another lab`);
        }
      }
    }
  }

  return { tables: names, failures };
}

export function formatFailures(failures: readonly IsolationFailure[]): string {
  return failures.map((f) => `  [${f.check}] app.${f.table}: ${f.detail}`).join('\n');
}
