// Patients and the lab's privacy notice (P1-05a). REQ-PAT-01 to 04 and 06,
// REQ-NFR-14, SEC-B-06, D-30, D-35, D-47, D-87, D-105. Screens: W-02, W-03, W-04
// and W-32.
//
// Visits,
// balances and the "last visit" filter come with ordering (P1-08).
import { z } from 'zod';
import { PROVIDER_KINDS } from './providers.js';
import { defineRoute } from './routes.js';
import { line, lines, personName } from './text.js';

export const SEXES = ['female', 'male', 'other'] as const;
export const KIN_RELATIONS = ['parent', 'spouse', 'child', 'sibling', 'guardian', 'other'] as const;
export const ID_TYPES = ['national_id', 'passport', 'birth_certificate', 'alien_number'] as const;
export const DEACTIVATION_REASONS = ['duplicate', 'patient_request', 'mistake', 'other'] as const;
export const PATIENTS_PER_PAGE = 25;
/**
 * How many patients one person's searches and lists of past bookings may show in
 * an hour, in one lab: 120 full pages (SEC-C-71, SEC-C-74). Patients and not searches, so copying the list is
 * slowed down and finding one person hardly counts.
 */
export const PATIENTS_SHOWN_PER_HOUR = 120 * PATIENTS_PER_PAGE;
/** Under this many months an age is shown in months (REQ-PAT-01, BR-009). */
export const MONTHS_UNTIL = 24;

const KENYAN_MOBILE = /^(?:\+?254|0)([17]\d{8})$/;
const INTERNATIONAL = /^\+[1-9]\d{7,14}$/;

/**
 * A phone number in its international form, or null. Kenyan mobile numbers may
 * leave out the country. Any other country needs its "+".
 */
export function phoneNumber(typed: string): string | null {
  const plain = typed.replace(/[\s().-]/g, '');
  const kenyan = KENYAN_MOBILE.exec(plain);
  if (kenyan) return `+254${kenyan[1] ?? ''}`;
  return INTERNATIONAL.test(plain) && !plain.startsWith('+254') ? plain : null;
}

const phone = z
  .string()
  .max(30)
  .refine((s) => phoneNumber(s) !== null, 'phone')
  .transform((s) => phoneNumber(s) ?? s);

/** The real date, or the age when nobody knows it (D-47). */
const birth = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('date'), date: z.iso.date() }),
  z.strictObject({
    kind: z.literal('age'),
    value: z.number().int().min(0).max(130),
    unit: z.enum(['years', 'months']),
  }),
]);
const email = z.string().trim().toLowerCase().max(254).pipe(z.email());

const details = {
  fullName: personName,
  sex: z.enum(SEXES),
  birth,
  phone,
  email: email.nullable(),
  /** Estate or village, and town (D-105). */
  residence: line(200),
  /** A name needs a relation (D-105). */
  nextOfKin: z
    .strictObject({
      name: personName,
      relation: z.enum(KIN_RELATIONS),
      phone: phone.nullable(),
    })
    .nullable(),
  /** Only if the patient shows it. Never searched, matched or printed (D-105). */
  identity: z.strictObject({ type: z.enum(ID_TYPES), number: line(40) }).nullable(),
  /**
   * Who usually pays: a provider, on credit. null: the patient, in cash. Only a
   * default for new visits (REQ-PRV-02). The member number is the provider's own
   * and, like the ID number, never searched or matched.
   */
  usualPayer: z
    .strictObject({ providerId: z.uuid(), memberNumber: line(40).nullable() })
    .nullable(),
};

export const age = z.strictObject({
  value: z.number().int(),
  unit: z.enum(['years', 'months']),
  /** Worked out from an age, so show it with "~". */
  estimated: z.boolean(),
});

/** How an age in whole months is shown. */
export function ageFrom(months: number, estimated: boolean): z.output<typeof age> {
  return months < MONTHS_UNTIL
    ? { value: months, unit: 'months', estimated }
    : { value: Math.floor(months / 12), unit: 'years', estimated };
}

const NOTICE_MAX = 2000;
const section = lines(40, NOTICE_MAX);
const noticeSections = {
  whoWeAre: section,
  whatWeCollect: section,
  whoSees: section,
  /** Results go back to the provider who asked, and how to object. Never empty (D-87). */
  providerLine: lines(10, 1000).pipe(z.string().min(20)),
  howLong: section,
  yourRights: section,
};
const sectionsRead = z.strictObject({
  whoWeAre: z.string(),
  whatWeCollect: z.string(),
  whoSees: z.string(),
  providerLine: z.string(),
  howLong: z.string(),
  yourRights: z.string(),
});
export type NoticeSections = z.output<typeof sectionsRead>;

const liveNotice = z.strictObject({
  /** "Version 3". Goes up by one at each publish. */
  number: z.number().int(),
  sections: sectionsRead,
  publishedAt: z.iso.datetime(),
  publishedBy: z.string().nullable(),
});

const noticeSettings = z.strictObject({
  live: liveNotice.nullable(),
  /** What will be the next version. version counts its saves. */
  draft: z.strictObject({ sections: sectionsRead, version: z.number().int() }).nullable(),
  /** Our words with this lab's name in them, to start from. */
  template: sectionsRead,
});

export const getPrivacyNotice = defineRoute({
  id: 'getPrivacyNotice',
  method: 'GET',
  path: '/labs/:labId/settings/privacy-notice',
  summary:
    "The lab's privacy notice for patients: the live version, the draft and the platform's template (REQ-PAT-02).",
  access: { kind: 'lab', permission: 'settings.read' },
  response: noticeSettings,
});

export const savePrivacyNoticeDraft = defineRoute({
  id: 'savePrivacyNoticeDraft',
  method: 'PUT',
  path: '/labs/:labId/settings/privacy-notice/draft',
  summary:
    'Saves the draft of the next version. Nobody is given it until it is published. The line about the provider who asked for the tests can be reworded, never left out (D-87).',
  access: { kind: 'lab', permission: 'settings.manage' },
  body: z.strictObject({
    /** 0 when there is no draft yet. */
    version: z.number().int().min(0),
    sections: z.strictObject(noticeSections),
  }),
  response: noticeSettings,
});

export const publishPrivacyNotice = defineRoute({
  id: 'publishPrivacyNotice',
  method: 'POST',
  path: '/labs/:labId/settings/privacy-notice/publish',
  summary:
    'Makes the draft the live version. Patients registered from now on are given it. The others keep theirs.',
  access: { kind: 'lab', permission: 'settings.manage' },
  body: z.strictObject({ version: z.number().int().min(1) }),
  response: noticeSettings,
});

export const patientFormInfo = defineRoute({
  id: 'patientFormInfo',
  method: 'GET',
  path: '/labs/:labId/patient-form',
  summary:
    'What the register dialog shows: the live privacy notice, and the next patient ID, which is not reserved. null: a Lab Admin has to set it up first.',
  access: { kind: 'lab', permission: 'patients.create' },
  response: z.strictObject({
    nextNumber: z.string().nullable(),
    notice: liveNotice.nullable(),
  }),
});

export const searchPatients = defineRoute({
  id: 'searchPatients',
  method: 'POST',
  path: '/labs/:labId/patients/search',
  summary:
    'Patients whose name, patient ID or phone holds the words typed, newest first, 25 a page. The words are in the body, never in an address or a log (SEC-B-06). Every search is recorded with how many it found, and one person can be shown 3,000 patients an hour (SEC-C-71).',
  access: { kind: 'lab', permission: 'patients.read' },
  reads: true,
  recordsItself: true,
  body: z.strictObject({
    term: z.string().trim().max(100).default(''),
    includeDeactivated: z.boolean().default(false),
    page: z.number().int().min(1).max(10_000).default(1),
  }),
  response: z.strictObject({
    data: z.array(
      z.strictObject({
        id: z.uuid(),
        patientNumber: z.string(),
        fullName: z.string(),
        age,
        sex: z.enum(SEXES),
        phone: z.string(),
        active: z.boolean(),
        registeredAt: z.iso.datetime(),
      }),
    ),
    total: z.number().int(),
    page: z.number().int(),
  }),
});

export const findSimilarPatients = defineRoute({
  id: 'findSimilarPatients',
  method: 'POST',
  path: '/labs/:labId/patients/similar',
  summary:
    'Active patients with the same phone, or the same name and date of birth, before a new one is saved. Initials only, three at most. It never stops anyone: families share phones (W-03).',
  access: { kind: 'lab', permission: 'patients.create' },
  reads: true,
  body: z.strictObject({
    phone: z.string().max(30).optional(),
    fullName: z.string().trim().max(200).optional(),
    birthDate: z.iso.date().optional(),
    /** The patient being edited. */
    exceptId: z.uuid().optional(),
  }),
  response: z.strictObject({
    data: z
      .array(
        z.strictObject({
          id: z.uuid(),
          initials: z.string(),
          patientNumber: z.string(),
          age,
          sex: z.enum(SEXES),
          match: z.enum(['phone', 'name']),
        }),
      )
      .max(3),
  }),
});

export const registerPatient = defineRoute({
  id: 'registerPatient',
  method: 'POST',
  path: '/labs/:labId/patients',
  summary:
    'Registers a patient and gives the next patient ID (REQ-PAT-01). Only in an active lab (D-30). privacyNotice is the number of the version the patient was given, which must be the live one (REQ-PAT-02).',
  access: { kind: 'lab', permission: 'patients.create' },
  idempotent: true,
  body: z.strictObject({ ...details, privacyNotice: z.number().int().min(1) }),
  status: 201,
  // Kept with the Idempotency-Key for a day, so it holds nothing about the person.
  response: z.strictObject({ id: z.uuid(), patientNumber: z.string() }),
});

const patient = z.strictObject({
  id: z.uuid(),
  patientNumber: z.string(),
  fullName: z.string(),
  sex: z.enum(SEXES),
  /** null when only an age is known. */
  dateOfBirth: z.iso.date().nullable(),
  age,
  phone: z.string(),
  email: z.string().nullable(),
  residence: z.string(),
  nextOfKin: z
    .strictObject({
      name: z.string(),
      relation: z.enum(KIN_RELATIONS),
      phone: z.string().nullable(),
    })
    .nullable(),
  identity: z.strictObject({ type: z.enum(ID_TYPES), number: z.string() }).nullable(),
  /** null: cash. */
  usualPayer: z
    .strictObject({
      providerId: z.uuid(),
      name: z.string(),
      kind: z.enum(PROVIDER_KINDS),
      active: z.boolean(),
      memberNumber: z.string().nullable(),
    })
    .nullable(),
  privacyNotice: z.strictObject({ number: z.number().int(), givenAt: z.iso.datetime() }),
  registeredAt: z.iso.datetime(),
  registeredBy: z.string().nullable(),
  deactivated: z
    .strictObject({
      at: z.iso.datetime(),
      reason: z.enum(DEACTIVATION_REASONS),
      note: z.string().nullable(),
    })
    .nullable(),
  version: z.number().int(),
});

const PATIENT = '/labs/:labId/patients/:patientId';

export const getPatient = defineRoute({
  id: 'getPatient',
  method: 'GET',
  path: PATIENT,
  summary:
    'One patient. Every look is recorded, whoever it is (REQ-CMP-01, SEC-B-15). The id is all a tube label carries (REQ-PAT-05).',
  access: { kind: 'lab', permission: 'patients.read' },
  recordsView: true,
  response: patient,
});

export const updatePatient = defineRoute({
  id: 'updatePatient',
  method: 'PATCH',
  path: PATIENT,
  summary:
    'Changes the fields that are sent. Send birth only when it changed, because an age counts from today. The patient ID and the notice they were given never change (REQ-PAT-03).',
  access: { kind: 'lab', permission: 'patients.update' },
  body: z
    .strictObject(details)
    .partial()
    .extend({ version: z.number().int().min(1) })
    .strict(),
  response: patient,
});

export const deactivatePatient = defineRoute({
  id: 'deactivatePatient',
  method: 'POST',
  path: `${PATIENT}/deactivate`,
  summary: 'Hides a patient from lists, with a reason. Nothing is ever deleted (REQ-PAT-06).',
  access: { kind: 'lab', permission: 'patients.update' },
  body: z.strictObject({
    reason: z.enum(DEACTIVATION_REASONS),
    /** Needed when the reason is other. */
    note: line(200).pipe(z.string().min(3)).optional(),
  }),
  response: patient,
});

export const reactivatePatient = defineRoute({
  id: 'reactivatePatient',
  method: 'POST',
  path: `${PATIENT}/reactivate`,
  summary: 'Brings a deactivated patient back. Lab Admins only.',
  // The one patient permission only a Lab Admin holds (doc 04 §4.2).
  access: { kind: 'lab', permission: 'patients.merge' },
  body: z.strictObject({}),
  response: patient,
});

export const PATIENT_ROUTES = [
  getPrivacyNotice,
  savePrivacyNoticeDraft,
  publishPrivacyNotice,
  patientFormInfo,
  searchPatients,
  findSimilarPatients,
  registerPatient,
  getPatient,
  updatePatient,
  deactivatePatient,
  reactivatePatient,
] as const;
