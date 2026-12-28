// Lab settings pages with a record of their own (P1-02). REQ-SET-02, SET-03, SET-04,
// SET-05, SET-08, SET-09, REQ-ACC-16, REQ-ACC-18, REQ-ACC-22, SEC-B-17, SEC-B-27.
import type { FastifyInstance } from 'fastify';
import {
  getApprovalPolicy,
  getBrandingSettings,
  getNumberingSettings,
  getPaymentSettings,
  getRoleSettings,
  getSecuritySettings,
  updateApprovalPolicy,
  updateBrandingSettings,
  updateNumberingSettings,
  updatePaymentSettings,
  updateRoleSettings,
  updateSecuritySettings,
  ROLE_LABELS,
  type BodyOf,
  type ResponseOf,
} from '@labflow/contracts';
import {
  files,
  labSettings,
  tenancy,
  type PageState,
  type PaymentValues,
  type TenantDb,
} from '@labflow/db';
import { storeFile } from '../files/files.js';
import type { FileStorage } from '../files/storage.js';
import { AppError } from '../http/errors.js';
import { isMfaFresh } from '../http/guards.js';
import type { addRoute, LabContext, RouteDeps } from '../http/routes.js';
import { tellAdmins } from './tell-admins.js';
import type { EmailQueue } from '../identity/email.js';
import { PictureRefusedError, type PictureProblem, type Pictures } from '../pictures/client.js';

/** Files are kept for ever, so one lab can't fill the storage. */
export const LOGOS_PER_DAY = 20;

const LOGO_MESSAGES: Readonly<Record<PictureProblem, string>> = {
  too_big: 'Choose a PNG or JPG under 1 MB.',
  not_an_image: 'Choose a PNG or JPG under 1 MB.',
  too_small: 'This logo is too small to print well. Choose one at least 600 pixels wide.',
  blank: "We can't see this logo on white paper. Choose one with darker colours.",
};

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
  storage: FileStorage,
  pictures: Pictures,
  email: EmailQueue,
  add: typeof addRoute,
): void {
  /**
   * Whoever changes how patients pay can send their money elsewhere, so every
   * Lab Admin hears about it (SEC-B-27, SEC-C-67). The email never says what the
   * new details are.
   */
  const paymentChanged = (
    db: TenantDb,
    me: LabContext,
    kind: 'payment_details_changed' | 'invoice_footer_changed',
  ): Promise<void> =>
    tellAdmins(db, email, me, ({ by, ...rest }) => ({ kind, ...rest, changedBy: by }));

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

  const branding = async (
    db: TenantDb,
    tenantId: string,
  ): Promise<ResponseOf<typeof getBrandingSettings>> => {
    const now = await labSettings.getBranding(db);
    const lab = await tenancy.getLab(db);
    if (!lab) throw new AppError('LAB_NOT_FOUND');
    const file = now.logoFileId === null ? null : await files.getFile(db, now.logoFileId);
    const bytes = file ? await storage.get({ tenantId, key: file.storageKey }) : null;
    const join = (parts: readonly (string | null)[]): string | null =>
      parts.filter(Boolean).join(' · ') || null;
    return {
      logo: bytes ? `data:image/png;base64,${Buffer.from(bytes).toString('base64')}` : null,
      reportHeader: now.reportHeader,
      reportFooter: now.reportFooter,
      invoiceFooter: now.invoiceFooter,
      letterhead: {
        name: lab.name,
        address: join([lab.address, lab.poBox && `P.O. Box ${lab.poBox}`, lab.city]),
        contact: join([lab.phone, lab.email]),
      },
      ...saved(now),
    };
  };
  /** The new file's id. */
  const newLogo = async (db: TenantDb, tenantId: string, image: string): Promise<string> => {
    if ((await files.logosToday(db)) >= LOGOS_PER_DAY) {
      throw new AppError('RATE_LIMITED', undefined, { retryAfter: 3600 });
    }
    let bytes: Uint8Array;
    try {
      bytes = await pictures.cleanLogo(Buffer.from(image, 'base64'));
    } catch (error) {
      if (!(error instanceof PictureRefusedError)) throw error;
      const { problem } = error;
      throw new AppError('VALIDATION_FAILED', [
        { pointer: '/body/logo', code: problem, message: LOGO_MESSAGES[problem] },
      ]);
    }
    return (await storeFile(db, storage, { tenantId, kind: 'logo', bytes })).id;
  };
  add(app, deps, getBrandingSettings, ({ db, lab }) => branding(db, lab.labId));
  add(app, deps, updateBrandingSettings, async ({ db, lab, body }) => {
    const { version, logo, ...text } = body;
    const before = await labSettings.getBranding(db);
    // Checked first, so a lost race costs no picture work.
    if (before.version !== version) throw new AppError('VERSION_CONFLICT');
    const logoFileId =
      logo === undefined
        ? before.logoFileId
        : logo === null
          ? null
          : await newLogo(db, lab.labId, logo);
    if (!(await labSettings.saveBranding(db, { logoFileId, ...text }, version))) {
      throw new AppError('VERSION_CONFLICT');
    }
    if (text.invoiceFooter !== before.invoiceFooter) {
      await paymentChanged(db, lab, 'invoice_footer_changed');
    }
    return branding(db, lab.labId);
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

  const roleSettings = async (db: TenantDb) => {
    const { labManagerOn, labManagerName, doctorName, ...page } = await labSettings.getRoles(db);
    return {
      labManagerOn,
      labManagerName,
      doctorName,
      labManagerHolders: await labSettings.labManagers(db),
      ...saved(page),
    };
  };
  add(app, deps, getRoleSettings, ({ db }) => roleSettings(db));
  add(app, deps, updateRoleSettings, async ({ db, session, body }) => {
    const now = await labSettings.getRoles(db);
    if (now.version !== body.version) throw new AppError('VERSION_CONFLICT');
    // A new name is only words. The switch changes who can hold what (W-37).
    if (now.labManagerOn !== body.labManagerOn && !isMfaFresh(session)) {
      throw new AppError('MFA_REQUIRED');
    }
    const own = (name: string | null, usual: string) => (name === usual ? null : name);
    const values = {
      labManagerOn: body.labManagerOn,
      labManagerName: own(body.labManagerName, ROLE_LABELS.lab_manager),
      doctorName: own(body.doctorName, ROLE_LABELS.pathologist),
    };
    switch (await labSettings.saveRoles(db, values, body.version)) {
      case 'conflict':
        throw new AppError('VERSION_CONFLICT');
      case 'in_use':
        throw new AppError('ROLE_IN_USE');
      case 'checks':
        throw new AppError('LAB_MANAGER_CHECKS');
      case 'saved':
        return roleSettings(db);
    }
  });

  const approval = async (db: TenantDb): Promise<ResponseOf<typeof getApprovalPolicy>> => {
    const { mode, twoPeople, amendmentDays, modeBefore, ...page } =
      await labSettings.getApproval(db);
    const { labManagerOn } = await labSettings.getRoles(db);
    return { mode, twoPeople, amendmentDays, modeBefore, labManagerOn, ...saved(page) };
  };
  add(app, deps, getApprovalPolicy, ({ db }) => approval(db));
  add(app, deps, updateApprovalPolicy, async ({ db, body }) => {
    const { version, ...values } = body;
    const { mode } = await labSettings.getApproval(db);
    const modeBefore = mode === values.mode ? null : mode;
    switch (await labSettings.saveApproval(db, { ...values, modeBefore }, version)) {
      case 'conflict':
        throw new AppError('VERSION_CONFLICT');
      case 'no_lab_manager':
        throw new AppError('LAB_MANAGER_OFF');
      case 'saved':
        return approval(db);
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
    await paymentChanged(db, me, 'payment_details_changed');
    return toView(await labSettings.getPayments(db));
  });
}
