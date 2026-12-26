// Lab settings pages that have a record of their own (P1-02). REQ-SET-02, SET-03,
// SET-04, SET-08, REQ-ACC-22. Screens: W-21 Branding, W-22 Payments, W-23 Numbering,
// W-26 Security, W-37 Roles. Profile and region are in tenancy.ts.
import { z } from 'zod';
import { PICTURE_BODY_BYTES, pictureUpload } from './files.js';
import { ROLE_NAME_MAX, ROLE_NAME_MIN, roleNameTaken } from './roles.js';
import { defineRoute } from './routes.js';
import { line, lines } from './text.js';

/** Minutes without activity before the screen locks (SEC-B-17: never under 5 or over 60). */
export const IDLE_MINUTES = [5, 10, 15, 30] as const;
export const DEFAULT_IDLE_MINUTES = 15;

const page = {
  /** 0 until the page is saved for the first time. Send it back when saving. */
  version: z.number().int().min(0),
  changedAt: z.iso.datetime().nullable(),
  changedBy: z.string().nullable(),
};
const version = z.number().int().min(0);

const SecuritySettings = z.strictObject({
  idleMinutes: z.number().int(),
  requireMfa: z.boolean(),
  /** Active members, and how many of them have no two-step sign in yet. */
  staff: z.number().int(),
  withoutMfa: z.number().int(),
  ...page,
});

export const getSecuritySettings = defineRoute({
  id: 'getSecuritySettings',
  method: 'GET',
  path: '/labs/:labId/settings/security',
  summary: 'When screens lock, and whether all staff need two-step sign in (REQ-SET-08).',
  access: { kind: 'lab', permission: 'settings.read' },
  response: SecuritySettings,
});

export const updateSecuritySettings = defineRoute({
  id: 'updateSecuritySettings',
  method: 'PUT',
  path: '/labs/:labId/settings/security',
  summary:
    'Changes them. A shorter lock time applies at once, a longer one from the next sign in. Fresh MFA.',
  access: { kind: 'lab', permission: 'settings.manage' },
  stepUp: true,
  body: z.strictObject({ version, idleMinutes: z.literal(IDLE_MINUTES), requireMfa: z.boolean() }),
  response: SecuritySettings,
});

const shortCode = z
  .string()
  .trim()
  .regex(/^[0-9]{5,8}$/);
const accountNumber = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .regex(/^[A-Za-z0-9][A-Za-z0-9 -]*$/);

/** What the patient types as the account when paying a Paybill. */
const Reference = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('invoice_number') }),
  z.strictObject({ kind: z.literal('patient_id') }),
  z.strictObject({ kind: z.literal('fixed'), account: accountNumber(30) }),
]);
const Mpesa = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('none') }),
  z.strictObject({ kind: z.literal('till'), number: shortCode }),
  z.strictObject({ kind: z.literal('paybill'), number: shortCode, reference: Reference }),
]);
const Bank = z.strictObject({
  name: line(80),
  branch: line(80).nullable(),
  accountName: line(120),
  accountNumber: accountNumber(34),
});

const PaymentSettings = z.strictObject({ mpesa: Mpesa, bank: Bank.nullable(), ...page });

export const getPaymentSettings = defineRoute({
  id: 'getPaymentSettings',
  method: 'GET',
  path: '/labs/:labId/settings/payments',
  summary: 'How patients pay this lab, as shown on its invoices (REQ-SET-03).',
  access: { kind: 'lab', permission: 'settings.read' },
  response: PaymentSettings,
});

export const updatePaymentSettings = defineRoute({
  id: 'updatePaymentSettings',
  method: 'PUT',
  path: '/labs/:labId/settings/payments',
  summary:
    'Changes them. Fresh MFA, and every Lab Admin gets an email (SEC-B-27). Invoices already issued keep the details they had.',
  access: { kind: 'lab', permission: 'settings.manage' },
  stepUp: true,
  body: z.strictObject({ version, mpesa: Mpesa, bank: Bank.nullable() }),
  response: PaymentSettings,
});

/** 2 to 5 capital letters, and no two labs share one (REQ-SET-04). */
export const PATIENT_PREFIX = /^[A-Z]{2,5}$/;

const NumberingSettings = z.strictObject({
  /** null until the lab chooses one. */
  patientPrefix: z.string().nullable(),
  /** True once a patient has a number. The prefix can't change after that. */
  locked: z.boolean(),
  /** What the next one of each will be called. */
  next: z.strictObject({
    patient: z.string().nullable(),
    invoice: z.string(),
    providerInvoice: z.string(),
    report: z.string(),
  }),
  ...page,
});

export const getNumberingSettings = defineRoute({
  id: 'getNumberingSettings',
  method: 'GET',
  path: '/labs/:labId/settings/numbering',
  summary: "The lab's patient ID prefix, and its next numbers (REQ-SET-04).",
  access: { kind: 'lab', permission: 'settings.read' },
  response: NumberingSettings,
});

export const updateNumberingSettings = defineRoute({
  id: 'updateNumberingSettings',
  method: 'PUT',
  path: '/labs/:labId/settings/numbering',
  summary:
    'Chooses the prefix, until the first patient has a number (D-11). The counters are never editable.',
  access: { kind: 'lab', permission: 'settings.manage' },
  body: z.strictObject({ version, patientPrefix: z.string().regex(PATIENT_PREFIX) }),
  response: NumberingSettings,
});

export const REPORT_HEADER_LINES = 2;
export const REPORT_HEADER_MAX = 200;
export const FOOTER_LINES = 4;
export const FOOTER_MAX = 300;

const BrandingSettings = z.strictObject({
  /** A data: URL of a PNG, for an <img>. */
  logo: z.string().nullable(),
  reportHeader: z.string().nullable(),
  reportFooter: z.string().nullable(),
  invoiceFooter: z.string().nullable(),
  /** The lines under the logo, from the lab's profile. The PDFs print the same ones. */
  letterhead: z.strictObject({
    name: z.string(),
    address: z.string().nullable(),
    contact: z.string().nullable(),
  }),
  ...page,
});

export const getBrandingSettings = defineRoute({
  id: 'getBrandingSettings',
  method: 'GET',
  path: '/labs/:labId/settings/branding',
  summary: "The logo and the lab's own text on reports and invoices (REQ-SET-02).",
  access: { kind: 'lab', permission: 'settings.read' },
  response: BrandingSettings,
});

export const updateBrandingSettings = defineRoute({
  id: 'updateBrandingSettings',
  method: 'PUT',
  path: '/labs/:labId/settings/branding',
  summary:
    'Changes them. A logo is a PNG or JPEG up to 1 MB and at least 600 pixels wide, in base64, and is made into a new PNG. Leave logo out to keep it, null removes it. Fresh MFA, because the invoice footer can tell people where to pay. A new invoice footer emails every Lab Admin (SEC-C-67).',
  access: { kind: 'lab', permission: 'settings.manage' },
  stepUp: true,
  body: z.strictObject({
    version,
    logo: pictureUpload.nullable().optional(),
    reportHeader: lines(REPORT_HEADER_LINES, REPORT_HEADER_MAX).nullable(),
    reportFooter: lines(FOOTER_LINES, FOOTER_MAX).nullable(),
    invoiceFooter: lines(FOOTER_LINES, FOOTER_MAX).nullable(),
  }),
  maxBodyBytes: PICTURE_BODY_BYTES,
  response: BrandingSettings,
});

const RoleSettings = z.strictObject({
  labManagerOn: z.boolean(),
  /** What the lab calls them. null: the usual name. */
  labManagerName: z.string().nullable(),
  doctorName: z.string().nullable(),
  /** Members who hold Lab Manager, suspended ones too. It can't be turned off before this is 0. */
  labManagerHolders: z.number().int(),
  ...page,
});

export const getRoleSettings = defineRoute({
  id: 'getRoleSettings',
  method: 'GET',
  path: '/labs/:labId/settings/roles',
  summary: 'What the lab calls Lab Manager and Doctor, and whether it uses Lab Manager.',
  access: { kind: 'lab', permission: 'settings.read' },
  response: RoleSettings,
});

const roleName = line(ROLE_NAME_MAX).min(ROLE_NAME_MIN).nullable();

export const updateRoleSettings = defineRoute({
  id: 'updateRoleSettings',
  method: 'PUT',
  path: '/labs/:labId/settings/roles',
  summary:
    'Changes them. A name is for display and never changes what a role may do. Turning Lab Manager on or off needs fresh MFA, and off is refused while anyone holds it (REQ-ACC-22).',
  access: { kind: 'lab', permission: 'settings.manage' },
  body: z
    .strictObject({
      version,
      labManagerOn: z.boolean(),
      labManagerName: roleName,
      doctorName: roleName,
    })
    .superRefine((v, ctx) => {
      const names = { lab_manager: v.labManagerName, pathologist: v.doctorName };
      for (const [role, field] of [
        ['lab_manager', 'labManagerName'],
        ['pathologist', 'doctorName'],
      ] as const) {
        if (roleNameTaken(role, names)) {
          ctx.addIssue({ code: 'custom', path: [field], message: 'taken' });
        }
      }
    }),
  response: RoleSettings,
});

export const LAB_SETTINGS_ROUTES = [
  getRoleSettings,
  updateRoleSettings,
  getBrandingSettings,
  updateBrandingSettings,
  getNumberingSettings,
  updateNumberingSettings,
  getSecuritySettings,
  updateSecuritySettings,
  getPaymentSettings,
  updatePaymentSettings,
] as const;
