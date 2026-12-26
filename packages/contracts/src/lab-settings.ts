// Lab settings pages that have a record of their own (P1-02). REQ-SET-03, SET-04,
// SET-08. Screens: W-22 Payments, W-23 Numbering, W-26 Security. Profile and region are in tenancy.ts.
import { z } from 'zod';
import { defineRoute } from './routes.js';
import { line } from './text.js';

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

export const LAB_SETTINGS_ROUTES = [
  getNumberingSettings,
  updateNumberingSettings,
  getSecuritySettings,
  updateSecuritySettings,
  getPaymentSettings,
  updatePaymentSettings,
] as const;
