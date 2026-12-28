// Lab settings pages with a table of their own (P1-02, REQ-SET-02, SET-03, SET-04,
// SET-08).
//
// Every function takes the TenantDb of a withTenant() transaction: RLS picks the
// lab, and the context says who is saving. A lab that never saved a page has no
// row, which reads as version 0 with the defaults.
import { sql, type SQL } from 'drizzle-orm';
import { brokenConstraint } from '../client/errors.js';
import type { TenantDb } from '../tenant/with-tenant.js';
import type { NumberKind } from './numbers.js';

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

const NUMBERING: Page<{ readonly patientPrefix: string }> = {
  table: 'lab_numbering_settings',
  columns: { patientPrefix: 'patient_prefix' },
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

export interface BrandingValues {
  readonly logoFileId: string | null;
  readonly reportHeader: string | null;
  readonly reportFooter: string | null;
  readonly invoiceFooter: string | null;
}

const BRANDING: Page<BrandingValues> = {
  table: 'lab_branding_settings',
  columns: {
    logoFileId: 'logo_file_id',
    reportHeader: 'report_header',
    reportFooter: 'report_footer',
    invoiceFooter: 'invoice_footer',
  },
};

export async function getBranding(tx: TenantDb): Promise<BrandingValues & PageState> {
  return (
    (await read(tx, BRANDING)) ?? {
      logoFileId: null,
      reportHeader: null,
      reportFooter: null,
      invoiceFooter: null,
      ...NOT_SAVED,
    }
  );
}

export const saveBranding = (tx: TenantDb, values: BrandingValues, version: number) =>
  write(tx, BRANDING, values, version);

export interface RoleValues {
  readonly labManagerOn: boolean;
  /** null: the usual name. */
  readonly labManagerName: string | null;
  readonly doctorName: string | null;
}

const ROLES: Page<RoleValues> = {
  table: 'lab_role_settings',
  columns: {
    labManagerOn: 'lab_manager_on',
    labManagerName: 'lab_manager_name',
    doctorName: 'doctor_name',
  },
};
const USUAL_ROLES: RoleValues = { labManagerOn: true, labManagerName: null, doctorName: null };

export async function getRoles(tx: TenantDb): Promise<RoleValues & PageState> {
  return (await read(tx, ROLES)) ?? { ...USUAL_ROLES, ...NOT_SAVED };
}

/** Members who hold Lab Manager, suspended ones too. The database counts the same way. */
export async function labManagers(tx: TenantDb): Promise<number> {
  const { rows } = await tx.execute<{ n: number }>(
    sql`SELECT count(*)::int AS n FROM app.membership_roles r
          JOIN app.memberships m ON m.tenant_id = r.tenant_id AND m.id = r.membership_id
         WHERE r.role = 'lab_manager' AND r.revoked_at IS NULL AND m.status <> 'removed'`,
  );
  return rows[0]?.n ?? 0;
}

/** Anything but 'saved' ends the transaction: throw, so it rolls back. */
export async function saveRoles(
  tx: TenantDb,
  values: RoleValues,
  version: number,
): Promise<'saved' | 'conflict' | 'in_use' | 'checks'> {
  try {
    return (await write(tx, ROLES, values, version)) ? 'saved' : 'conflict';
  } catch (error) {
    const rule = brokenConstraint(error);
    if (rule === 'lab_role_settings_in_use') return 'in_use';
    if (rule === 'lab_role_settings_checks') return 'checks';
    throw error;
  }
}

type Mode = 'none' | 'single' | 'two_step';
export interface ApprovalValues {
  readonly mode: Mode;
  readonly twoPeople: boolean;
  readonly amendmentDays: number;
  /** What this save changed the mode from. null: it left the mode alone. */
  readonly modeBefore: Mode | null;
}

const APPROVAL: Page<ApprovalValues> = {
  table: 'lab_approval_settings',
  columns: {
    mode: 'approval_mode',
    twoPeople: 'two_people',
    amendmentDays: 'amendment_days',
    modeBefore: 'mode_before',
  },
};

export async function getApproval(tx: TenantDb): Promise<ApprovalValues & PageState> {
  return (
    (await read(tx, APPROVAL)) ?? {
      mode: 'single',
      twoPeople: false,
      amendmentDays: 30,
      modeBefore: null,
      ...NOT_SAVED,
    }
  );
}

/** Anything but 'saved' ends the transaction: throw, so it rolls back. */
export async function saveApproval(
  tx: TenantDb,
  values: ApprovalValues,
  version: number,
): Promise<'saved' | 'conflict' | 'no_lab_manager' | 'no_doctor'> {
  // First, the same way round as when a designated Doctor's opt-in ends (0034).
  await tx.execute(sql`SELECT 1 FROM app.tenants FOR NO KEY UPDATE`);
  try {
    return (await write(tx, APPROVAL, values, version)) ? 'saved' : 'conflict';
  } catch (error) {
    const rule = brokenConstraint(error);
    if (rule === 'lab_approval_settings_lab_manager') return 'no_lab_manager';
    if (rule === 'lab_approval_settings_doctor') return 'no_doctor';
    throw error;
  }
}

/** Visit numbers are ours, not a document's, so the settings page has none. */
type ShownNumber = Exclude<NumberKind, 'visit'>;

export interface NumberingValues {
  readonly patientPrefix: string | null;
  /** A patient has a number, so the prefix is fixed. */
  readonly locked: boolean;
  /** What the next one of each will be. null: patients before the lab has a prefix. */
  readonly next: Readonly<Record<ShownNumber, string | null>>;
}

export async function getNumbering(tx: TenantDb): Promise<NumberingValues & PageState> {
  const saved = (await read(tx, NUMBERING)) ?? { patientPrefix: null, ...NOT_SAVED };
  const { rows } = await tx.execute<{ kind: ShownNumber; next: string | null; used: boolean }>(
    sql`SELECT k.kind, c.id IS NOT NULL AS used,
               app.document_number(k.kind, ${saved.patientPrefix}::text, k.period,
                                   coalesce(c.last_value, 0) + 1) AS next
          FROM (SELECT kind, app.number_period(kind) AS period
                  FROM unnest(ARRAY['patient', 'invoice', 'provider_invoice', 'report']) kind) k
          LEFT JOIN app.tenant_counters c ON c.kind = k.kind AND c.period = k.period`,
  );
  const next = (kind: ShownNumber) => rows.find((r) => r.kind === kind)?.next ?? null;
  return {
    ...saved,
    locked: rows.some((r) => r.kind === 'patient' && r.used),
    next: {
      patient: next('patient'),
      invoice: next('invoice'),
      provider_invoice: next('provider_invoice'),
      report: next('report'),
    },
  };
}

/** Anything but 'saved' ends the transaction: throw, so it rolls back. */
export async function savePrefix(
  tx: TenantDb,
  patientPrefix: string,
  version: number,
): Promise<'saved' | 'conflict' | 'taken' | 'locked'> {
  try {
    return (await write(tx, NUMBERING, { patientPrefix }, version)) ? 'saved' : 'conflict';
  } catch (error) {
    const rule = brokenConstraint(error);
    if (rule === 'lab_numbering_settings_prefix_key') return 'taken';
    if (rule === 'lab_numbering_settings_locked') return 'locked';
    throw error;
  }
}
