// Words for role keys. For display only: what a person may do comes from
// permissions, never from a role name (REQ-ACC-04).
import {
  roleLabel,
  type AddonPermission,
  type LocalRoleNames,
  type RoleKey,
} from '@labflow/contracts';

/** With the names the lab chose for them (REQ-ACC-22). */
export const roleNames = (roles: readonly RoleKey[], names: LocalRoleNames): string =>
  roles.map((r) => roleLabel(r, names)).join(', ');

/** One line for each role (W-37). Words only: permissions decide. */
export const ROLE_ABOUT: Readonly<Record<RoleKey, string>> = {
  lab_admin: 'Runs the lab account: staff, settings, billing setup.',
  lab_manager:
    'Bench work, checks and approves under your approval setting, sends back, reports. Billing read only.',
  pathologist: 'Approves results. Signs reports.',
  lab_technician: 'Enters results. Releases them only when the lab uses No separate approval.',
  finance_officer: 'Invoices, payments, providers. Never sees result values.',
  receptionist: 'Patients, bookings, orders, cash payments. Never sees result values.',
  auditor: 'Sees everything, changes nothing.',
};

/** Pasted text can carry characters nobody sees (SEC-C-67, SEC-C-69). */
export const HIDDEN_DIRECTION =
  'This has hidden characters that change the reading order. Delete it and type it again.';

/** Extra permissions on top of a role (REQ-ACC-24, W-19). */
export const ADDON_LABELS: Readonly<Record<AddonPermission, string>> = {
  'bookings.manage': 'Manage bookings',
  'patients.create': 'Register patients',
  'patients.update': 'Edit patient details',
  'orders.create': 'Create orders',
  'catalog.manage': 'Edit catalogue prices',
  'billing.read': 'See invoices',
  'billing.adjust': 'Change invoices',
  'billing.payments.record': 'Record payments',
  'providers.read': 'See providers',
  'analytics.financial': 'See financial analytics',
  'analytics.clinical': 'See clinical analytics',
};

const calendarDay = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});
/** "31 Jan 2027" for 2027-01-31, a day and not a moment. */
export const dayOf = (date: string): string => calendarDay.format(Date.parse(`${date}T00:00:00Z`));

export function initials(name: string): string {
  const words = name.trim().split(/\s+/);
  const first = Array.from(words[0] ?? '')[0] ?? '';
  const last = words.length > 1 ? (Array.from(words.at(-1) ?? '')[0] ?? '') : '';
  return `${first}${last}`.toUpperCase();
}

/** "Dr. Test User 1", once, whatever the lab typed (W-08, W-36). */
export const drName = (name: string): string => (/^dr\b/i.test(name) ? name : `Dr. ${name}`);
