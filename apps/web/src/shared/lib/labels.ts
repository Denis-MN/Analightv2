// Words for role keys. For display only: what a person may do comes from
// permissions, never from a role name (REQ-ACC-04).
import { roleLabel, type LocalRoleNames, type RoleKey } from '@labflow/contracts';

/** With the names the lab chose for them (REQ-ACC-22). */
export const roleNames = (roles: readonly RoleKey[], names: LocalRoleNames): string =>
  roles.map((r) => roleLabel(r, names)).join(', ');

/** One line for each role (W-37). Words only: permissions decide. */
export const ROLE_ABOUT: Readonly<Record<RoleKey, string>> = {
  lab_admin: 'Runs the lab account: staff, settings, billing setup.',
  lab_manager:
    'Bench work, checks and approves under your approval setting, sends back, reports. Billing read only.',
  pathologist: 'Approves results. Signs reports.',
  lab_technician: 'Enters results.',
  finance_officer: 'Invoices, payments, providers. Never sees result values.',
  receptionist: 'Patients, bookings, orders, cash payments. Never sees result values.',
  auditor: 'Sees everything, changes nothing.',
};

export function initials(name: string): string {
  const words = name.trim().split(/\s+/);
  const first = Array.from(words[0] ?? '')[0] ?? '';
  const last = words.length > 1 ? (Array.from(words.at(-1) ?? '')[0] ?? '') : '';
  return `${first}${last}`.toUpperCase();
}
