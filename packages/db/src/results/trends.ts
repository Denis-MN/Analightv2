// One test of one patient over time. REQ-LAB-13. Only what was released: nobody reads a
// trend from a result that still waits for approval.
import { sql } from 'drizzle-orm';
import type { TenantDb } from '../tenant/with-tenant.js';
import { LIVE, rows, wentOut, ZONE } from './parts.js';
import type { Range } from '../catalog/store.js';
import type { BenchTest } from './store.js';

export interface TrendTest {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly kind: BenchTest['kind'];
  readonly unit: string | null;
}
export interface TrendPoint {
  readonly visitId: string;
  readonly visitNumber: string;
  readonly collected: { readonly date: string; readonly time: string };
  readonly kind: BenchTest['kind'];
  readonly value: string;
  readonly unit: string | null;
  readonly flag: string | null;
  readonly range: Range | null;
}

/** The version that counts: the last that went out. None: never released. */
const OUT = sql`JOIN LATERAL (
  SELECT * FROM app.result_versions x
   WHERE x.tenant_id = t.tenant_id AND x.order_test_id = t.id AND ${wentOut(sql`x`)}
   ORDER BY x.version_no DESC LIMIT 1) r ON true`;
const TEST = sql`'id', t.catalog_item_id, 'code', t.snapshot->>'code', 'name', t.snapshot->>'name',
  'kind', t.snapshot->>'kind', 'unit', t.snapshot->>'unit'`;

/** By name, as each was called on its newest result. null: no such patient. */
export async function patientTests(
  tx: TenantDb,
  patientId: string,
): Promise<(TrendTest & { readonly results: number })[] | null> {
  const known = await rows(tx, sql`SELECT 1 FROM app.patients WHERE id = ${patientId}`);
  if (known.length === 0) return null;
  const found = await rows(
    tx,
    sql`SELECT f.test FROM (
          SELECT DISTINCT ON (t.catalog_item_id)
                 jsonb_build_object(${TEST}, 'results',
                   count(*) OVER (PARTITION BY t.catalog_item_id)) AS test
            FROM ${LIVE}
            JOIN app.visits v ON v.tenant_id = o.tenant_id AND v.id = o.visit_id
            ${OUT}
           WHERE v.patient_id = ${patientId}
           ORDER BY t.catalog_item_id, v.collected_at DESC, t.id) f
         ORDER BY lower(f.test->>'name'), f.test->>'code'`,
  );
  return found.map((r) => r['test'] as TrendTest & { results: number });
}

/** What an export says about where it comes from. null: no such patient. */
export async function exportFacts(tx: TenantDb, patientId: string) {
  const [r] = await rows(
    tx,
    sql`SELECT t.name, t.status, p.patient_number,
               to_char(now() AT TIME ZONE t.timezone, 'YYYY-MM-DD') AS today,
               to_char(now() AT TIME ZONE t.timezone, 'HH24:MI') AS now
          FROM app.patients p JOIN app.tenants t ON t.id = p.tenant_id
         WHERE p.id = ${patientId}`,
  );
  if (!r) return null;
  return {
    lab: r['name'] as string,
    active: r['status'] === 'active',
    patientNumber: r['patient_number'] as string,
    exported: { date: r['today'] as string, time: r['now'] as string },
  };
}

/** Newest first, most + 1 at most. */
export async function trend(
  tx: TenantDb,
  patientId: string,
  testId: string,
  from: string | null,
  most: number,
): Promise<TrendPoint[]> {
  const found = await rows(
    tx,
    sql`SELECT jsonb_build_object(
                 'visitId', v.id, 'visitNumber', v.visit_number,
                 'collected', jsonb_build_object(
                   'date', to_char(v.collected_at AT TIME ZONE ${ZONE}, 'YYYY-MM-DD'),
                   'time', to_char(v.collected_at AT TIME ZONE ${ZONE}, 'HH24:MI')),
                 'kind', r.kind, 'value', r.result_value, 'unit', t.snapshot->>'unit',
                 'flag', r.flag, 'range', r.range_used) AS point
          FROM ${LIVE}
          JOIN app.visits v ON v.tenant_id = o.tenant_id AND v.id = o.visit_id
          ${OUT}
         WHERE v.patient_id = ${patientId} AND t.catalog_item_id = ${testId}
           AND (${from}::date IS NULL OR (v.collected_at AT TIME ZONE ${ZONE})::date >= ${from}::date)
         ORDER BY v.collected_at DESC, t.id DESC LIMIT ${most + 1}`,
  );
  return found.map((r) => r['point'] as TrendPoint);
}
