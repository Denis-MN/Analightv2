// Lab settings pages with a record of their own (P1-02). REQ-SET-03, SET-04, SET-08,
// REQ-ACC-16, REQ-ACC-18, SEC-B-17, SEC-B-27.
import type { FastifyInstance } from 'fastify';
import {
  getNumberingSettings,
  getPaymentSettings,
  getSecuritySettings,
  updateNumberingSettings,
  updatePaymentSettings,
  updateSecuritySettings,
  type BodyOf,
  type ResponseOf,
} from '@labflow/contracts';
import {
  labSettings,
  tenancy,
  type PageState,
  type PaymentValues,
  type TenantDb,
} from '@labflow/db';
import { AppError } from '../http/errors.js';
import type { addRoute, RouteDeps } from '../http/routes.js';
import type { EmailQueue } from '../identity/email.js';

const saved = (p: PageState) => ({
  version: p.version,
  changedAt: p.changedAt?.toISOString() ?? null,
  changedBy: p.changedBy,
});

type Payments = Pick<BodyOf<typeof updatePaymentSettings>, 'mpesa' | 'bank'>;

function toRow({ mpesa, bank }: Payments): PaymentValues {
  const reference = mpesa.kind === 'paybill' ? mpesa.reference : null;
  return {
    mpesaKind: mpesa.kind,
    mpesaNumber: mpesa.kind === 'none' ? null : mpesa.number,
    mpesaReference: reference?.kind ?? null,
    mpesaAccount: reference?.kind === 'fixed' ? reference.account : null,
    bankName: bank?.name ?? null,
    bankBranch: bank?.branch ?? null,
    bankAccountName: bank?.accountName ?? null,
    bankAccountNumber: bank?.accountNumber ?? null,
  };
}

/** The row's own checks keep these fields together, so nothing is missing here. */
function toView(row: PaymentValues & PageState): ResponseOf<typeof getPaymentSettings> {
  const number = row.mpesaNumber ?? '';
  const mpesa: Payments['mpesa'] =
    row.mpesaKind === 'none'
      ? { kind: 'none' }
      : row.mpesaKind === 'till'
        ? { kind: 'till', number }
        : {
            kind: 'paybill',
            number,
            reference:
              row.mpesaReference === 'fixed'
                ? { kind: 'fixed', account: row.mpesaAccount ?? '' }
                : { kind: row.mpesaReference ?? 'invoice_number' },
          };
  const bank =
    row.bankName === null
      ? null
      : {
          name: row.bankName,
          branch: row.bankBranch,
          accountName: row.bankAccountName ?? '',
          accountNumber: row.bankAccountNumber ?? '',
        };
  return { mpesa, bank, ...saved(row) };
}

const same = (a: object, b: object): boolean => JSON.stringify(a) === JSON.stringify(b);

export function registerLabSettingsRoutes(
  app: FastifyInstance,
  deps: RouteDeps,
  email: EmailQueue,
  add: typeof addRoute,
): void {
  const security = async (db: TenantDb): Promise<ResponseOf<typeof getSecuritySettings>> => {
    const now = await labSettings.getSecurity(db);
    const staff = (await tenancy.listMembers(db)).filter((m) => m.status === 'active');
    return {
      idleMinutes: now.idleMinutes,
      requireMfa: now.requireMfa,
      staff: staff.length,
      withoutMfa: staff.filter((m) => !m.mfaEnabled).length,
      ...saved(now),
    };
  };
  add(app, deps, getSecuritySettings, ({ db }) => security(db));
  add(app, deps, updateSecuritySettings, async ({ db, body }) => {
    const { version, ...values } = body;
    if (!(await labSettings.saveSecurity(db, values, version))) {
      throw new AppError('VERSION_CONFLICT');
    }
    return security(db);
  });

  const numbering = async (db: TenantDb): Promise<ResponseOf<typeof getNumberingSettings>> => {
    const now = await labSettings.getNumbering(db);
    const { next } = now;
    return {
      patientPrefix: now.patientPrefix,
      locked: now.locked,
      next: {
        patient: next.patient,
        invoice: next.invoice ?? '',
        providerInvoice: next.provider_invoice ?? '',
        report: next.report ?? '',
      },
      ...saved(now),
    };
  };
  add(app, deps, getNumberingSettings, ({ db }) => numbering(db));
  add(app, deps, updateNumberingSettings, async ({ db, body }) => {
    switch (await labSettings.savePrefix(db, body.patientPrefix, body.version)) {
      case 'conflict':
        throw new AppError('VERSION_CONFLICT');
      case 'taken':
        throw new AppError('PREFIX_TAKEN');
      case 'locked':
        throw new AppError('PREFIX_LOCKED');
      case 'saved':
        return numbering(db);
    }
  });

  add(app, deps, getPaymentSettings, async ({ db }) => toView(await labSettings.getPayments(db)));
  add(app, deps, updatePaymentSettings, async ({ db, lab: me, body }) => {
    const before = await labSettings.getPayments(db);
    if (before.version !== body.version) throw new AppError('VERSION_CONFLICT');
    const values = toRow(body);
    const { mpesa, bank } = toView(before);
    // Saved again with nothing changed: no new version, and nobody is alarmed.
    if (same(values, toRow({ mpesa, bank }))) return toView(before);
    if (!(await labSettings.savePayments(db, values, body.version))) {
      throw new AppError('VERSION_CONFLICT');
    }
    // Whoever changes these can send patients' money elsewhere, so every Lab
    // Admin hears about it, the one who did it included (SEC-B-27). The email
    // goes out with the change or not at all, and holds no numbers.
    const lab = await tenancy.getLab(db);
    const members = await tenancy.listMembers(db);
    const by = members.find((m) => m.id === me.membershipId);
    if (!lab || !by) throw new AppError('LAB_NOT_FOUND');
    const at = new Date().toISOString();
    for (const admin of members) {
      if (admin.status !== 'active' || !admin.roles.includes('lab_admin')) continue;
      await email.identityFromLab(db, {
        kind: 'payment_details_changed',
        to: admin.email,
        at,
        labName: lab.name,
        changedBy: by.fullName,
      });
    }
    return toView(await labSettings.getPayments(db));
  });
}
