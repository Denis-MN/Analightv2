// Providers (P1-07, migration 0027). REQ-PRV-01. Every function takes the
// TenantDb of a withTenant() transaction: RLS picks the lab, and the context
// says who is asking.
import { sql, type SQL } from 'drizzle-orm';
import { brokenConstraint } from '../client/errors.js';
import type { TenantDb } from '../tenant/with-tenant.js';

type Row = Record<string, unknown>;
const rows = async (tx: TenantDb, query: SQL): Promise<Row[]> =>
  (await tx.execute<Row>(query)).rows;

export interface ProviderDetails {
  readonly name: string;
  readonly kind: string;
  readonly contactName: string | null;
  readonly contactPhone: string | null;
  readonly billingEmail: string | null;
  readonly address: string | null;
  readonly termsDays: number;
}
export interface Provider extends ProviderDetails {
  readonly id: string;
  /** null: active. */
  readonly inactive: { readonly since: Date; readonly reason: string } | null;
  readonly version: number;
}
export interface ProviderRow {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly termsDays: number;
  readonly active: boolean;
}
type Changes = { readonly [K in keyof ProviderDetails]?: ProviderDetails[K] | undefined } & {
  /** null: active again. */
  readonly inactive?: { readonly reason: string } | null | undefined;
};

const COLUMNS: Readonly<Record<keyof ProviderDetails, string>> = {
  name: 'name',
  kind: 'kind',
  contactName: 'contact_name',
  contactPhone: 'contact_phone',
  billingEmail: 'billing_email',
  address: 'address',
  termsDays: 'terms_days',
};
const DETAILS = Object.keys(COLUMNS) as (keyof ProviderDetails)[];

/** True when the lab already has a provider of this type with this name. */
export const isNameTaken = (error: unknown): boolean =>
  brokenConstraint(error) === 'providers_name_key';

export async function listProviders(tx: TenantDb): Promise<ProviderRow[]> {
  const found = await rows(
    tx,
    sql`SELECT id, name, kind, terms_days, deactivated_at IS NULL AS active
          FROM app.providers ORDER BY app.search_text(name), kind, id`,
  );
  return found.map((r) => ({
    id: r['id'] as string,
    name: r['name'] as string,
    kind: r['kind'] as string,
    termsDays: r['terms_days'] as number,
    active: r['active'] === true,
  }));
}

export async function countProviders(tx: TenantDb): Promise<number> {
  const [r] = await rows(tx, sql`SELECT count(*)::int AS n FROM app.providers`);
  return (r?.['n'] ?? 0) as number;
}

export async function getProvider(tx: TenantDb, id: string): Promise<Provider | null> {
  const [r] = await rows(tx, sql`SELECT * FROM app.providers WHERE id = ${id}`);
  if (!r) return null;
  const maybe = (name: string) => r[name] as string | null;
  const since = r['deactivated_at'];
  return {
    id: r['id'] as string,
    name: r['name'] as string,
    kind: r['kind'] as string,
    contactName: maybe('contact_name'),
    contactPhone: maybe('contact_phone'),
    billingEmail: maybe('billing_email'),
    address: maybe('address'),
    termsDays: r['terms_days'] as number,
    inactive:
      since === null
        ? null
        : {
            since: since instanceof Date ? since : new Date(since as string),
            reason: r['deactivation_reason'] as string,
          },
    version: r['version'] as number,
  };
}

export async function createProvider(tx: TenantDb, details: ProviderDetails): Promise<string> {
  const [r] = await rows(
    tx,
    sql`INSERT INTO app.providers (tenant_id, created_by, ${sql.join(
      DETAILS.map((k) => sql.identifier(COLUMNS[k])),
      sql`, `,
    )})
        VALUES (app.current_tenant_id(), app.current_user_id(), ${sql.join(
          DETAILS.map((k) => sql`${details[k]}`),
          sql`, `,
        )})
        RETURNING id`,
  );
  return r?.['id'] as string;
}

/** False when it changed since, or isn't there. */
export async function updateProvider(
  tx: TenantDb,
  id: string,
  changes: Changes,
  version: number,
): Promise<boolean> {
  const { inactive } = changes;
  const set = DETAILS.filter((k) => changes[k] !== undefined).map(
    (k) => sql`${sql.identifier(COLUMNS[k])} = ${changes[k]}`,
  );
  if (inactive === null) {
    set.push(sql`deactivated_at = NULL, deactivated_by = NULL, deactivation_reason = NULL`);
  } else if (inactive) {
    // Already inactive: since when, and by whom, stay. Only the reason changes.
    set.push(sql`deactivated_at = coalesce(deactivated_at, now()),
                 deactivated_by = coalesce(deactivated_by, app.current_user_id()),
                 deactivation_reason = ${inactive.reason}`);
  }
  const r = await tx.execute(
    sql`UPDATE app.providers
           SET ${sql.join([...set, sql`version = version + 1`, sql`updated_at = now()`], sql`, `)}
         WHERE id = ${id} AND version = ${version}`,
  );
  return r.rowCount === 1;
}

/**
 * True when this provider can be the usual one of a patient: an active one of
 * this lab, or the one the patient already has.
 */
export async function canBeUsual(
  tx: TenantDb,
  id: string,
  patientId: string | null,
): Promise<boolean> {
  const found = await rows(
    tx,
    sql`SELECT 1 FROM app.providers p
         WHERE p.id = ${id}
           AND (p.deactivated_at IS NULL
                OR EXISTS (SELECT 1 FROM app.patients pt
                            WHERE pt.id = ${patientId}::uuid AND pt.usual_provider_id = p.id))`,
  );
  return found.length === 1;
}
