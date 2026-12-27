// Providers: who pays for credit visits (P1-07). REQ-PRV-01, REQ-PRV-02,
// REQ-PAT-01, CR-02. Screens: W-33, W-34 (its top part) and W-03.
//
// No result field ever (REQ-ACC-23). Amounts, invoices and the figures come with
// provider billing (P1-13), the signed agreement and the portal in Phase 3.
import { z } from 'zod';
import { defineRoute } from './routes.js';
import { line, personName, personPhone } from './text.js';

export const PROVIDER_KINDS = ['insurance', 'hospital', 'clinic', 'doctor'] as const;
export type ProviderKind = (typeof PROVIDER_KINDS)[number];
/** The list is sent whole, so it has an end. */
export const PROVIDERS_MOST = 2000;
export const USUAL_TERMS_DAYS = 30;

const kind = z.enum(PROVIDER_KINDS);
const details = {
  name: personName,
  kind,
  contactName: personName.nullable(),
  contactPhone: personPhone.nullable(),
  /** Invoices and statements go here. */
  billingEmail: z.string().trim().toLowerCase().max(254).pipe(z.email()).nullable(),
  address: line(300).nullable(),
  /** "Pays in". Sets the due date on each provider invoice. */
  termsDays: z.number().int().min(1).max(365),
};

const provider = z.strictObject({
  id: z.uuid(),
  name: z.string(),
  kind,
  contactName: z.string().nullable(),
  contactPhone: z.string().nullable(),
  billingEmail: z.string().nullable(),
  address: z.string().nullable(),
  termsDays: z.number().int(),
  /** null: active. */
  inactive: z.strictObject({ since: z.iso.datetime(), reason: z.string() }).nullable(),
  version: z.number().int(),
});

export const listProviders = defineRoute({
  id: 'listProviders',
  method: 'GET',
  path: '/labs/:labId/providers',
  summary:
    'Every provider of the lab, inactive ones too, by name. The list is sent whole and searched in the browser, so no name is ever in an address.',
  access: { kind: 'lab', permission: 'providers.read' },
  response: z.strictObject({
    data: z.array(
      z.strictObject({
        id: z.uuid(),
        name: z.string(),
        kind,
        termsDays: z.number().int(),
        active: z.boolean(),
      }),
    ),
  }),
});

export const createProvider = defineRoute({
  id: 'createProvider',
  method: 'POST',
  path: '/labs/:labId/providers',
  summary: 'Adds a provider (REQ-PRV-01). Two of the same type cannot share a name.',
  access: { kind: 'lab', permission: 'providers.manage' },
  body: z.strictObject(details),
  status: 201,
  response: provider,
});

const PROVIDER = '/labs/:labId/providers/:providerId';

export const getProvider = defineRoute({
  id: 'getProvider',
  method: 'GET',
  path: PROVIDER,
  summary: 'One provider: contact, billing email and terms. No patients and no results.',
  access: { kind: 'lab', permission: 'providers.read' },
  response: provider,
});

export const updateProvider = defineRoute({
  id: 'updateProvider',
  method: 'PATCH',
  path: PROVIDER,
  summary:
    'Changes the fields that are sent. A new billing email is told to every Lab Admin and Finance Officer. inactive with a reason hides the provider from new choices, null brings it back. Nothing is ever deleted.',
  access: { kind: 'lab', permission: 'providers.manage' },
  body: z
    .strictObject(details)
    .partial()
    .extend({
      inactive: z
        .strictObject({ reason: line(200).pipe(z.string().min(3)) })
        .nullable()
        .optional(),
      version: z.number().int().min(1),
    })
    .strict(),
  response: provider,
});

export const listUsualProviders = defineRoute({
  id: 'listUsualProviders',
  method: 'GET',
  path: '/labs/:labId/patient-form/providers',
  summary:
    'The active providers to pick from on a patient: name and type only, for everyone who sees patients, because a patient shows who usually pays (W-03, W-04).',
  access: { kind: 'lab', permission: 'patients.read' },
  response: z.strictObject({
    data: z.array(z.strictObject({ id: z.uuid(), name: z.string(), kind })),
  }),
});

export const PROVIDER_ROUTES = [
  listProviders,
  createProvider,
  getProvider,
  updateProvider,
  listUsualProviders,
] as const;
