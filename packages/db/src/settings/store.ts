// Lab settings pages with a table of their own (P1-02, REQ-SET-03, SET-08).
//
// Every function takes the TenantDb of a withTenant() transaction: RLS picks the
// lab, and the context says who is saving. A lab that never saved a page has no
// row, which reads as version 0 with the defaults.
import { sql, type SQL } from 'drizzle-orm';
import type { TenantDb } from '../tenant/with-tenant.js';

/** Who saved the page last. Version 0 and nulls: nobody yet. */
export interface PageState {
  readonly version: number;
  readonly changedAt: Date | null;
  readonly changedBy: string | null;
}

export interface SecurityValues {
  readonly idleMinutes: number;
  readonly requireMfa: boolean;
}

export interface PaymentValues {
  readonly mpesaKind: 'none' | 'till' | 'paybill';
  readonly mpesaNumber: string | null;
  readonly mpesaReference: 'invoice_number' | 'patient_id' | 'fixed' | null;
  readonly mpesaAccount: string | null;
  readonly bankName: string | null;
  readonly bankBranch: string | null;
  readonly bankAccountName: string | null;
  readonly bankAccountNumber: string | null;
}

const SECURITY: Page<SecurityValues> = {
  table: 'lab_security_settings',
  columns: { idleMinutes: 'idle_minutes', requireMfa: 'require_mfa' },
};

const PAYMENTS: Page<PaymentValues> = {
  table: 'lab_payment_settings',
  columns: {
    mpesaKind: 'mpesa_kind',
    mpesaNumber: 'mpesa_number',
    mpesaReference: 'mpesa_reference',
    mpesaAccount: 'mpesa_account',
    bankName: 'bank_name',
    bankBranch: 'bank_branch',
    bankAccountName: 'bank_account_name',
    bankAccountNumber: 'bank_account_number',
  },
};

interface Page<V> {
  readonly table: string;
  readonly columns: Readonly<Record<keyof V, string>>;
}

const NOT_SAVED: PageState = { version: 0, changedAt: null, changedBy: null };

async function read<V extends object>(
  tx: TenantDb,
  page: Page<V>,
): Promise<(V & PageState) | null> {
  const names = Object.keys(page.columns) as (keyof V & string)[];
  const values = names.map(
    (n) => sql`s.${sql.identifier(page.columns[n])} AS ${sql.identifier(n)}`,
  );
  const { rows } = await tx.execute(
    sql`SELECT ${sql.join(values, sql`, `)}, s.version, s.updated_at AS "changedAt",
               p.full_name AS "changedBy"
          FROM app.${sql.identifier(page.table)} s
          LEFT JOIN identity.lab_member_profiles() p ON p.user_id = s.updated_by`,
  );
  const [r] = rows;
  if (!r) return null;
  return {
    ...r,
    changedAt: new Date(r['changedAt'] as string | Date),
    changedBy: (r['changedBy'] ?? null) as string | null,
  } as unknown as V & PageState;
}

/** False when someone else saved the page first. */
async function write<V extends object>(
  tx: TenantDb,
  page: Page<V>,
  values: V,
  version: number,
): Promise<boolean> {
  const table = sql`app.${sql.identifier(page.table)}`;
  const names = Object.keys(page.columns) as (keyof V & string)[];
  const column = (n: keyof V & string): SQL => sql.identifier(page.columns[n]) as unknown as SQL;
  const query =
    version === 0
      ? sql`INSERT INTO ${table}
              (tenant_id, updated_by, ${sql.join(names.map(column), sql`, `)})
            VALUES (app.current_tenant_id(), app.current_user_id(),
                    ${sql.join(
                      names.map((n) => sql`${values[n]}`),
                      sql`, `,
                    )})
            ON CONFLICT (tenant_id) DO NOTHING`
      : sql`UPDATE ${table}
               SET ${sql.join(
                 names.map((n) => sql`${column(n)} = ${values[n]}`),
                 sql`, `,
               )},
                   version = version + 1, updated_by = app.current_user_id(), updated_at = now()
             WHERE version = ${version}`;
  return ((await tx.execute(query)).rowCount ?? 0) === 1;
}

export async function getSecurity(tx: TenantDb): Promise<SecurityValues & PageState> {
  return (await read(tx, SECURITY)) ?? { idleMinutes: 15, requireMfa: false, ...NOT_SAVED };
}

export const saveSecurity = (tx: TenantDb, values: SecurityValues, version: number) =>
  write(tx, SECURITY, values, version);

export async function getPayments(tx: TenantDb): Promise<PaymentValues & PageState> {
  return (
    (await read(tx, PAYMENTS)) ?? {
      mpesaKind: 'none',
      mpesaNumber: null,
      mpesaReference: null,
      mpesaAccount: null,
      bankName: null,
      bankBranch: null,
      bankAccountName: null,
      bankAccountNumber: null,
      ...NOT_SAVED,
    }
  );
}

export const savePayments = (tx: TenantDb, values: PaymentValues, version: number) =>
  write(tx, PAYMENTS, values, version);
