// Tenant isolation suite engine (P0-04, P0-05, REQ-TEN-04, doc 10 section 2 checks 1 and 2).
//
// Discovers every table in app and audit from the live catalog, builds or
// finds one row per lab for two labs, then proves, through withTenant() as
// labflow_app:
//   * a lab reads only its own rows, and can't read the other lab's row by id
//   * a lab can't insert a row for the other lab
//   * a lab can't update or delete the other lab's row
//   * a lab can't link a row to the other lab's row through any foreign key
//   * with no lab set, every table returns nothing
//   * each partition, read directly, is refused or shows only the lab's rows
// Probing writes always roll back. Checks run both ways (A against B, B against A).
//
// A refusal only counts when it is the expected one (SEC-C-17): 42501 naming
// the probed table for RLS and grants, 23503 for a foreign key. Anything else,
// such as a check constraint or a refusal from a trigger's write to another
// table, is "inconclusive" and fails the suite, because it proves nothing
// about the probed table.
//
// The engine takes the fixture list as an argument so its own tests can hand
// it deliberately leaky tables and prove it catches them.
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { sql, type SQL } from 'drizzle-orm';
import {
  APP_ROLE,
  AUDIT_SCHEMA,
  GLOBAL_TABLES,
  TENANT_ROOT,
  TENANT_SCHEMA,
} from '../../src/guard/schema-guard.js';
import type { Database, TenantContext } from '../../src/tenant/with-tenant.js';
import type { Fixture, FixtureEntry } from './fixtures.js';
import { createTenant } from '../db/helpers.js';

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
  /** Qualified, e.g. app.tenants. */
  name: string;
  schema: string;
  rel: string;
  keyColumn: string;
  /** Column that identifies one row: id when there is one, else the key column. */
  idColumn: string;
  partitionOf: string | null;
  canSelect: boolean;
  canInsert: boolean;
  fks: ForeignKey[];
}

export interface SuiteInput {
  owner: pg.Client;
  rawApp: pg.Client;
  db: Database;
  fixtures: Readonly<Record<string, FixtureEntry>>;
  /** Limit the behaviour checks to these qualified tables. Discovery always covers every table. */
  only?: (table: string) => boolean;
}

export interface SuiteResult {
  tables: string[];
  failures: IsolationFailure[];
}

const SCHEMAS = [TENANT_SCHEMA, AUDIT_SCHEMA];
const ROOT = `${TENANT_SCHEMA}.${TENANT_ROOT}`;

const ident = (t: TableInfo): SQL => sql`${sql.identifier(t.schema)}.${sql.identifier(t.rel)}`;
const quote = (name: string): string => `"${name.replace(/"/g, '""')}"`;
const qualified = (t: TableInfo): string => `${quote(t.schema)}.${quote(t.rel)}`;

class Probe extends Error {
  constructor(readonly rowCount: number) {
    super('probe');
  }
}

type Attempt = { ok: true; rowCount: number } | { ok: false; code: string; message: string };

/** The driver error, through Drizzle's cause chain. */
function pgError(error: unknown): { code: string; message: string } {
  for (let e: unknown = error, depth = 0; e && depth < 5; depth++) {
    if (typeof e !== 'object') break;
    if ('code' in e && typeof e.code === 'string') {
      return { code: e.code, message: 'message' in e ? String(e.message) : '' };
    }
    e = 'cause' in e ? e.cause : undefined;
  }
  return {
    code: error instanceof Error ? error.name : 'unknown',
    message: error instanceof Error ? error.message : String(error),
  };
}

/** Runs one statement as the app role and always rolls it back. */
async function attempt(db: Database, ctx: TenantContext, query: SQL): Promise<Attempt> {
  try {
    await db.withTenant(ctx, async (tx) => {
      const r = await tx.execute(query);
      throw new Probe(r.rowCount ?? 0);
    });
  } catch (error) {
    if (error instanceof Probe) return { ok: true, rowCount: error.rowCount };
    return { ok: false, ...pgError(error) };
  }
  return { ok: false, code: 'unreachable', message: '' };
}

/** True when a 42501 error is about this table, not one a trigger wrote to. */
function refusedOn(r: Attempt, t: TableInfo): boolean {
  if (r.ok || r.code !== '42501') return false;
  const rel = t.rel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`table "?${rel}"?(\\s|$)`).test(r.message);
}

/** What fills a row of the table, if the suite may make one. */
const rowFixture = (entry: FixtureEntry | undefined): Fixture | undefined => {
  if (typeof entry !== 'object') return entry;
  return 'row' in entry ? entry.row : entry.insert;
};

const explain = (r: Attempt): string =>
  r.ok ? `${String(r.rowCount)} rows` : `${r.code} ${r.message}`;

async function discover(owner: pg.Client): Promise<TableInfo[]> {
  const tables = await owner.query<{
    schema: string;
    rel: string;
    parent: string | null;
    has_id: boolean;
    can_select: boolean;
    can_insert: boolean;
  }>(
    `SELECT n.nspname AS schema, c.relname AS rel,
            (SELECT pn.nspname || '.' || p.relname FROM pg_inherits i
               JOIN pg_class p ON p.oid = i.inhparent JOIN pg_namespace pn ON pn.oid = p.relnamespace
              WHERE i.inhrelid = c.oid) AS parent,
            EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid
                       AND a.attname = 'id' AND NOT a.attisdropped) AS has_id,
            has_table_privilege($2, c.oid, 'SELECT') AS can_select,
            has_table_privilege($2, c.oid, 'INSERT') AS can_insert
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = ANY($1) AND c.relkind IN ('r', 'p')
      ORDER BY n.nspname, c.relname`,
    [SCHEMAS, APP_ROLE],
  );
  const fks = await owner.query<{
    table: string;
    source: string[];
    target: string;
    target_cols: string[];
  }>(
    `SELECT sn.nspname || '.' || sc.relname AS table, tn.nspname || '.' || tc.relname AS target,
            ARRAY(SELECT attname::text FROM unnest(k.conkey) WITH ORDINALITY u(n, o)
                    JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = u.n ORDER BY o) AS source,
            ARRAY(SELECT attname::text FROM unnest(k.confkey) WITH ORDINALITY u(n, o)
                    JOIN pg_attribute a ON a.attrelid = k.confrelid AND a.attnum = u.n ORDER BY o) AS target_cols
       FROM pg_constraint k
       JOIN pg_class sc ON sc.oid = k.conrelid JOIN pg_namespace sn ON sn.oid = sc.relnamespace
       JOIN pg_class tc ON tc.oid = k.confrelid JOIN pg_namespace tn ON tn.oid = tc.relnamespace
      WHERE k.contype = 'f' AND sn.nspname = ANY($1) AND tn.nspname = ANY($1)
        AND k.conparentid = 0`,
    [SCHEMAS],
  );
  return tables.rows
    .filter((t) => !(t.schema === TENANT_SCHEMA && GLOBAL_TABLES.has(t.rel)))
    .map((t) => {
      const name = `${t.schema}.${t.rel}`;
      const keyColumn = name === ROOT ? 'id' : 'tenant_id';
      return {
        name,
        schema: t.schema,
        rel: t.rel,
        keyColumn,
        idColumn: t.has_id ? 'id' : keyColumn,
        partitionOf: t.parent,
        canSelect: t.can_select,
        canInsert: t.can_insert,
        fks: fks.rows
          .filter((f) => f.table === name && f.target !== ROOT)
          .map((f) => ({ source: f.source, target: f.target, targetCols: f.target_cols })),
      };
    });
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
  const partitions = all.filter((t) => t.partitionOf !== null);
  const whole = all.filter((t) => t.partitionOf === null);

  // Discovery: every table must have a fixture, and no fixture may be stale.
  for (const t of whole) {
    if (t.name !== ROOT && !(t.name in fixtures)) {
      fail(t.name, 'fixture-missing', 'add an entry to test/isolation/fixtures.ts');
    }
  }
  for (const name of Object.keys(fixtures)) {
    if (!whole.some((t) => t.name === name)) fail(name, 'fixture-stale', 'no such table');
  }

  const selected = (t: TableInfo): boolean => input.only?.(t.name) ?? true;
  const tested = whole.filter((t) => (t.name === ROOT || t.name in fixtures) && selected(t));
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
  for (const lab of labs) rowId.set(`${ROOT}:${lab}`, lab);

  const valuesFor = (
    t: TableInfo,
    lab: string,
    override?: { fk: ForeignKey; lab: string },
    use?: Fixture,
  ): Record<string, unknown> | string => {
    const fixture = use ?? rowFixture(fixtures[t.name]);
    if (!fixture) return 'no insert fixture';
    const values: Record<string, unknown> = { ...fixture(lab), tenant_id: lab };
    for (const fk of t.fks) {
      const fkLab = override?.fk === fk ? override.lab : lab;
      for (const [i, col] of fk.source.entries()) {
        const targetCol = fk.targetCols[i];
        if (targetCol === 'tenant_id') {
          if (col !== 'tenant_id') return `FK ${fk.source.join(',')} maps tenant_id to ${col}`;
          continue;
        }
        if (targetCol !== 'id') return `FK ${fk.source.join(',')} targets ${targetCol ?? '?'}`;
        const parent =
          rowId.get(`${fk.target} for ${t.name}:${fkLab}`) ?? rowId.get(`${fk.target}:${fkLab}`);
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
    return sql`INSERT INTO ${ident(t)} (${sql.join(
      cols.map((c) => sql.identifier(c)),
      sql`, `,
    )}) VALUES (${sql.join(
      cols.map((c) => sql`${values[c]}`),
      sql`, `,
    )})`;
  };

  /** Runs fn as the owner with a lab's context set, and commits. */
  const asOwner = async <T>(lab: string, fn: () => Promise<T>): Promise<T> => {
    await owner.query('BEGIN');
    try {
      await owner.query("SELECT set_config('app.tenant_id', $1, true)", [lab]);
      const out = await fn();
      await owner.query('COMMIT');
      return out;
    } catch (error) {
      await owner.query('ROLLBACK');
      throw error;
    }
  };

  /** One row of a lab, as the owner. Gives its id. */
  const insertRow = async (t: TableInfo, lab: string, use?: Fixture): Promise<string> => {
    const values = valuesFor(t, lab, undefined, use);
    if (typeof values === 'string') throw new Error(values);
    const cols = Object.keys(values);
    const r = await asOwner(lab, () =>
      owner.query<{ id: string }>(
        `INSERT INTO ${qualified(t)} (${cols.map(quote).join(', ')})
         VALUES (${cols.map((_, i) => `$${String(i + 1)}`).join(', ')})
         RETURNING ${quote(t.idColumn)}::text AS id`,
        cols.map((c) => values[c]),
      ),
    );
    return r.rows[0]?.id ?? '';
  };

  for (const t of ordered) {
    if (t.name === ROOT) continue;
    const entry = fixtures[t.name];
    const existing = typeof entry === 'object' && 'existing' in entry;
    const parents = typeof entry === 'object' && 'parents' in entry ? entry.parents : {};
    for (const lab of labs) {
      try {
        if (existing) {
          const r = await asOwner(lab, () =>
            owner.query<{ id: string }>(
              `SELECT ${quote(t.idColumn)}::text AS id FROM ${qualified(t)}
                WHERE ${quote(t.keyColumn)} = $1 LIMIT 1`,
              [lab],
            ),
          );
          const id = r.rows[0]?.id;
          if (id) rowId.set(`${t.name}:${lab}`, id);
          else fail(t.name, 'fixture-build', 'the lab has no existing row');
          continue;
        }
        for (const [name, fixture] of Object.entries(parents)) {
          const parent = ordered.find((p) => p.name === name);
          if (!parent || !t.fks.some((fk) => fk.target === name)) {
            throw new Error(`${name} is not a parent`);
          }
          rowId.set(`${name} for ${t.name}:${lab}`, await insertRow(parent, lab, fixture));
        }
        rowId.set(`${t.name}:${lab}`, await insertRow(t, lab));
      } catch (error) {
        const e = pgError(error);
        fail(t.name, 'fixture-build', `failed: ${e.code} ${e.message}`);
      }
    }
  }

  const ctx = (lab: string): TenantContext => ({
    tenantId: lab,
    userId: randomUUID(),
    requestId: `isolation-${run}`,
  });

  /** Keys of the rows a lab can see, or the refusal. */
  const readKeys = async (t: TableInfo, lab: string): Promise<string[] | Attempt> => {
    try {
      return await db.withTenant(ctx(lab), async (tx) => {
        const r = await tx.execute<{ k: string }>(
          sql`SELECT DISTINCT ${sql.identifier(t.keyColumn)}::text AS k FROM ${ident(t)}`,
        );
        return r.rows.map((row) => row.k);
      });
    } catch (error) {
      return { ok: false, ...pgError(error) };
    }
  };

  const noContextRead = async (t: TableInfo): Promise<void> => {
    try {
      const none = await rawApp.query<{ n: string }>(`SELECT count(*) AS n FROM ${qualified(t)}`);
      if (none.rows[0]?.n !== '0') {
        fail(t.name, 'no-context-read', `${none.rows[0]?.n ?? '?'} rows`);
      }
    } catch (error) {
      const r: Attempt = { ok: false, ...pgError(error) };
      if (t.canSelect || !refusedOn(r, t)) {
        fail(t.name, 'no-context-read', `inconclusive: ${explain(r)}`);
      }
    }
  };

  for (const t of ordered) {
    await noContextRead(t);

    for (const [me, other] of [
      [labs[0], labs[1]],
      [labs[1], labs[0]],
    ] as const) {
      const key = sql.identifier(t.keyColumn);
      const idCol = sql.identifier(t.idColumn);
      const otherId = rowId.get(`${t.name}:${other}`);
      if (!otherId) continue;

      // Read: only my lab's rows, and at least my own row. A table the app
      // role can't read at all must refuse with 42501.
      const seen = await readKeys(t, me);
      if (Array.isArray(seen)) {
        if (!t.canSelect) fail(t.name, 'cross-read', 'read a table the app role has no SELECT on');
        if (seen.some((k) => k !== me)) fail(t.name, 'cross-read', 'saw another lab rows');
        if (!seen.includes(me)) fail(t.name, 'own-read', 'could not see its own row');
      } else if (t.canSelect || !refusedOn(seen, t)) {
        fail(t.name, 'cross-read', `inconclusive: ${explain(seen)}`);
      }

      const byId = await attempt(
        db,
        ctx(me),
        sql`SELECT 1 FROM ${ident(t)} WHERE ${idCol}::text = ${otherId}`,
      );
      if (byId.ok ? byId.rowCount !== 0 : t.canSelect || !refusedOn(byId, t)) {
        fail(t.name, 'cross-read-by-id', `read another lab row by id: ${explain(byId)}`);
      }

      // Update and delete of the other lab's row: no rows touched, or refused
      // on this table with 42501.
      for (const [check, query] of [
        [
          'cross-update',
          sql`UPDATE ${ident(t)} SET ${key} = ${key} WHERE ${idCol}::text = ${otherId}`,
        ],
        ['cross-delete', sql`DELETE FROM ${ident(t)} WHERE ${idCol}::text = ${otherId}`],
      ] as const) {
        const r = await attempt(db, ctx(me), query);
        if (r.ok ? r.rowCount > 0 : !refusedOn(r, t)) {
          fail(
            t.name,
            check,
            r.ok ? `${String(r.rowCount)} rows changed` : `inconclusive: ${explain(r)}`,
          );
        }
      }

      if (t.name === ROOT) continue;

      // Insert a row for the other lab while working as mine: refused by RLS
      // or the grant on this table (42501).
      const foreign = valuesFor(t, other);
      if (typeof foreign !== 'string') {
        const r = await attempt(db, ctx(me), insertSql(t, foreign));
        if (r.ok) fail(t.name, 'cross-insert', 'inserted a row for another lab');
        else if (!refusedOn(r, t)) fail(t.name, 'cross-insert', `inconclusive: ${explain(r)}`);
      } else if (t.canInsert) {
        fail(t.name, 'cross-insert', `not probed: ${foreign}`);
      }

      // Link my row to the other lab's parent through each foreign key: refused
      // by the composite key (23503).
      for (const fk of t.fks) {
        const linked = valuesFor(t, me, { fk, lab: other });
        if (typeof linked === 'string') continue;
        let r = await attempt(db, ctx(me), insertSql(t, linked));
        // A table with one row per lab turns any second row away first, which
        // proves nothing about the key. So link the row the lab already has.
        // Only the key's own refusal passes, as above.
        const mine = rowId.get(`${t.name}:${me}`);
        if (!r.ok && r.code === '23505' && mine) {
          const links = fk.source
            .filter((c) => c !== 'tenant_id')
            .map((c) => sql`${sql.identifier(c)} = ${linked[c]}`);
          r = await attempt(
            db,
            ctx(me),
            sql`UPDATE ${ident(t)} SET ${sql.join(links, sql`, `)} WHERE ${idCol}::text = ${mine}`,
          );
          if (r.ok && r.rowCount !== 1) {
            fail(t.name, 'cross-link', 'inconclusive: the update found no row');
            continue;
          }
        }
        if (r.ok) {
          fail(t.name, 'cross-link', `FK ${fk.source.join(',')} linked to another lab`);
        } else if (r.code !== '23503') {
          fail(t.name, 'cross-link', `inconclusive: ${explain(r)}`);
        }
      }
    }
  }

  // Partitions, read directly: refused, or only my lab's rows.
  for (const p of partitions) {
    if (!p.partitionOf || !tested.some((t) => t.name === p.partitionOf)) continue;
    await noContextRead(p);
    for (const lab of labs) {
      const seen = await readKeys(p, lab);
      if (Array.isArray(seen)) {
        if (seen.some((k) => k !== lab)) fail(p.name, 'cross-read', 'saw another lab rows');
      } else if (p.canSelect || !refusedOn(seen, p)) {
        fail(p.name, 'cross-read', `inconclusive: ${explain(seen)}`);
      }
    }
  }

  return { tables: names, failures };
}

export function formatFailures(failures: readonly IsolationFailure[]): string {
  return failures.map((f) => `  [${f.check}] ${f.table}: ${f.detail}`).join('\n');
}
