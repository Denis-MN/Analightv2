// What is typed in the patient dialog, and what it becomes (W-03). The contract
// checks it, so the page and the API never disagree. REQ-PAT-01, D-47, D-105.
import {
  ageFrom,
  registerPatient,
  type AnswerOf,
  type getPatient,
  type SentBodyOf,
} from '@labflow/contracts';

type Body = SentBodyOf<typeof registerPatient>;
export type Details = Omit<Body, 'privacyNotice'>;

export interface PatientForm {
  readonly fullName: string;
  readonly sex: string;
  /** DD/MM/YYYY as typed. */
  readonly born: string;
  readonly bornUnknown: boolean;
  readonly age: string;
  readonly ageUnit: string;
  readonly phone: string;
  readonly email: string;
  readonly residence: string;
  readonly kinName: string;
  readonly kinRelation: string;
  readonly kinPhone: string;
  /** '' is None shown. */
  readonly idType: string;
  readonly idNumber: string;
  /** 'cash' or 'credit'. */
  readonly payer: string;
  readonly providerId: string;
  readonly memberNumber: string;
}
export type FormField = keyof PatientForm;
export type FormErrors = Partial<Record<FormField, string>>;

export const EMPTY: PatientForm = {
  fullName: '',
  sex: '',
  born: '',
  bornUnknown: false,
  age: '',
  ageUnit: 'years',
  phone: '',
  email: '',
  residence: '',
  kinName: '',
  kinRelation: '',
  kinPhone: '',
  idType: '',
  idNumber: '',
  payer: 'cash',
  providerId: '',
  memberNumber: '',
};

const FUTURE = "Date of birth can't be in the future";
const PHONE = 'Enter a phone number we can text, like 0712 345 678';
export const ERROR_TEXT: Readonly<Record<FormField, string>> = {
  fullName: "Enter the patient's full name",
  sex: 'Pick a sex',
  born: 'Enter a date of birth or tick unknown',
  bornUnknown: 'Enter a date of birth or tick unknown',
  age: 'Enter the age, 130 years at most',
  ageUnit: 'Enter the age, 130 years at most',
  phone: PHONE,
  email: 'Check the email address',
  residence: 'Enter where the patient lives',
  kinName: "Enter the next of kin's name",
  kinRelation: 'Pick how they are related.',
  kinPhone: PHONE,
  idType: 'Enter the ID number, or set ID type to None shown',
  idNumber: 'Enter the ID number, or set ID type to None shown',
  payer: 'Pick the provider who usually pays',
  providerId: 'Pick the provider who usually pays',
  memberNumber: 'Check the member number',
};

/** The field a path in the body belongs to, for our own checks and the API's. */
const FIELDS: readonly (readonly [path: string, field: FormField])[] = [
  ['fullName', 'fullName'],
  ['sex', 'sex'],
  ['birth/value', 'age'],
  ['birth/unit', 'age'],
  ['birth', 'born'],
  ['phone', 'phone'],
  ['email', 'email'],
  ['residence', 'residence'],
  ['nextOfKin/name', 'kinName'],
  ['nextOfKin/relation', 'kinRelation'],
  ['nextOfKin/phone', 'kinPhone'],
  ['identity', 'idNumber'],
  ['usualPayer/memberNumber', 'memberNumber'],
  ['usualPayer', 'providerId'],
];
export const fieldAt = (path: string): FormField | undefined =>
  FIELDS.find(([start]) => path === start || path.startsWith(`${start}/`))?.[1];

/** 1990-05-17 for "17/05/1990", "17-5-1990" or "17051990". null: not a day. */
export function dayFrom(typed: string): string | null {
  const m = /^(\d{1,2})[/. -](\d{1,2})[/. -](\d{4})$|^(\d{2})(\d{2})(\d{4})$/.exec(typed.trim());
  if (!m) return null;
  const [d, mo, y] = [m[1] ?? m[4], m[2] ?? m[5], m[3] ?? m[6]] as [string, string, string];
  const iso = `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`;
  const at = new Date(`${iso}T00:00:00Z`);
  // 31/02 rolls over to March, so compare.
  return !Number.isNaN(at.getTime()) && at.toISOString().startsWith(iso) ? iso : null;
}

const typedDay = (iso: string): string => iso.split('-').reverse().join('/');

/** The age today for the chip. null: no day yet, or one in the future. */
export function ageOn(iso: string | null, today = new Date()) {
  if (iso === null) return null;
  const [y = 0, m = 0, d = 0] = iso.split('-').map(Number);
  const months =
    (today.getFullYear() - y) * 12 + today.getMonth() + 1 - m - (today.getDate() < d ? 1 : 0);
  return months < 0 ? null : ageFrom(months, false);
}

export const formOf = (p: AnswerOf<typeof getPatient>): PatientForm => ({
  fullName: p.fullName,
  sex: p.sex,
  born: p.dateOfBirth === null ? '' : typedDay(p.dateOfBirth),
  bornUnknown: p.dateOfBirth === null,
  age: p.dateOfBirth === null ? String(p.age.value) : '',
  ageUnit: p.dateOfBirth === null ? p.age.unit : 'years',
  phone: p.phone,
  email: p.email ?? '',
  residence: p.residence,
  kinName: p.nextOfKin?.name ?? '',
  kinRelation: p.nextOfKin?.relation ?? '',
  kinPhone: p.nextOfKin?.phone ?? '',
  idType: p.identity?.type ?? '',
  idNumber: p.identity?.number ?? '',
  payer: p.usualPayer ? 'credit' : 'cash',
  providerId: p.usualPayer?.providerId ?? '',
  memberNumber: p.usualPayer?.memberNumber ?? '',
});

const orNull = (typed: string): string | null => (typed.trim() === '' ? null : typed);
const detailsSchema = registerPatient.body.omit({ privacyNotice: true });

export type Checked =
  | { readonly ok: true; readonly details: Details }
  | { readonly ok: false; readonly errors: FormErrors };

export function check(form: PatientForm): Checked {
  const born = dayFrom(form.born);
  const kin = [form.kinName, form.kinRelation, form.kinPhone].some((v) => v.trim() !== '');
  const parsed = detailsSchema.safeParse({
    fullName: form.fullName,
    sex: form.sex,
    birth: form.bornUnknown
      ? {
          kind: 'age',
          value: /^\d{1,3}$/.test(form.age.trim()) ? Number(form.age) : null,
          unit: form.ageUnit,
        }
      : { kind: 'date', date: born },
    phone: form.phone,
    email: orNull(form.email),
    residence: form.residence,
    nextOfKin: kin
      ? { name: form.kinName, relation: form.kinRelation, phone: orNull(form.kinPhone) }
      : null,
    identity: form.idType === '' ? null : { type: form.idType, number: form.idNumber },
    usualPayer:
      form.payer === 'credit'
        ? { providerId: form.providerId, memberNumber: orNull(form.memberNumber) }
        : null,
  });
  const errors: FormErrors = {};
  for (const issue of parsed.error?.issues ?? []) {
    const field = fieldAt(issue.path.join('/'));
    if (field) errors[field] ??= ERROR_TEXT[field];
  }
  if (!form.bornUnknown && born !== null && ageOn(born) === null) errors.born = FUTURE;
  return parsed.success && Object.keys(errors).length === 0
    ? { ok: true, details: parsed.data }
    : { ok: false, errors };
}

/** Only what differs, because an age counts from the day it is sent. */
export function changesBetween(before: Details, after: Details): Partial<Details> {
  const changed = (Object.keys(after) as (keyof Details)[]).filter(
    (key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]),
  );
  return Object.fromEntries(changed.map((key) => [key, after[key]]));
}
