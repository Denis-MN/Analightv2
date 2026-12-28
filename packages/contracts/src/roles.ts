// Roles and what they may do (architecture/04 §4.2, updated for CR-02, D-77).
// REQ-ACC-02, ACC-03, ACC-09, ACC-23.
//
// This file is the permission matrix. The database stores which roles a member
// holds, never what a role means, so a change here is a reviewed code change
// and the matrix test (roles.test.ts) checks every role against every permission.
// Checks always use permissions, never role names (REQ-ACC-02).
import { PERMISSIONS, type Permission } from './permissions.js';

export const ROLE_KEYS = [
  'lab_admin',
  'lab_manager',
  'pathologist',
  'lab_technician',
  'finance_officer',
  'receptionist',
  'auditor',
] as const;

export type RoleKey = (typeof ROLE_KEYS)[number];

/** Words for screens and emails. What a person may do comes from permissions. */
export const ROLE_LABELS: Readonly<Record<RoleKey, string>> = {
  lab_admin: 'Lab Admin',
  lab_manager: 'Lab Manager',
  pathologist: 'Doctor',
  lab_technician: 'Lab Technician',
  finance_officer: 'Finance Officer',
  receptionist: 'Receptionist',
  auditor: 'Auditor',
};

/** The roles a lab may give a name of its own (REQ-ACC-22, W-37). */
export const RENAMED_ROLES = ['lab_manager', 'pathologist'] as const;
/** null: the usual name. */
export type LocalRoleNames = Readonly<Record<(typeof RENAMED_ROLES)[number], string | null>>;
export const USUAL_NAMES: LocalRoleNames = { lab_manager: null, pathologist: null };
export const ROLE_NAME_MIN = 2;
export const ROLE_NAME_MAX = 30;

/** What a lab calls a role. For display only: checks use permissions. */
export function roleLabel(role: RoleKey, names: LocalRoleNames): string {
  const own = role === 'lab_manager' || role === 'pathologist' ? names[role] : null;
  return own ?? ROLE_LABELS[role];
}

/** Compared without case, spacing or characters nobody can see. */
const sameName = (a: string, b: string): boolean => {
  const plain = (s: string) =>
    s
      .normalize('NFKC')
      .replace(/[\p{Cf}\s]/gu, '')
      .toLowerCase();
  return plain(a) === plain(b);
};

/**
 * True when another role in the lab already goes by this name. The usual names
 * of the other roles stay taken even if the lab renamed them, so "Doctor" never
 * comes to mean Lab Manager.
 */
export function roleNameTaken(role: keyof LocalRoleNames, names: LocalRoleNames): boolean {
  const name = names[role];
  if (name === null) return false;
  return ROLE_KEYS.some(
    (other) =>
      other !== role &&
      (sameName(name, ROLE_LABELS[other]) || sameName(name, roleLabel(other, names))),
  );
}

const LAB_ADMIN: readonly Permission[] = [
  'patients.read',
  'patients.create',
  'patients.update',
  'patients.merge',
  'patients.export',
  'bookings.read',
  'bookings.manage',
  'orders.read',
  'orders.create',
  'orders.cancel',
  'orders.erase_form',
  'results.read',
  'results.enter',
  'results.amend',
  'reports.read',
  'reports.issue',
  'reports.download',
  'catalog.read',
  'catalog.manage',
  'catalog.edit',
  'billing.read',
  'billing.adjust',
  'billing.payments.record',
  'billing.payments.void',
  'billing.cancel',
  'providers.read',
  'providers.manage',
  'billing.provider_invoices.manage',
  'analytics.clinical',
  'analytics.financial',
  'members.read',
  'members.invite',
  'members.manage',
  'roles.manage',
  'members.addons.grant',
  'settings.read',
  'settings.manage',
  'settings.approval_policy',
  'audit.read',
  'profile.self',
];

export const ROLE_PERMISSIONS: Readonly<Record<RoleKey, readonly Permission[]>> = {
  // Everything but clinical sign-off. Approves only if also a Doctor (REQ-ACC-03).
  lab_admin: LAB_ADMIN,
  lab_manager: [
    'patients.read',
    'patients.create',
    'patients.update',
    'bookings.read',
    'bookings.manage',
    'orders.read',
    'orders.create',
    'orders.cancel',
    'results.read',
    'results.enter',
    'results.check',
    'results.return',
    'results.amend',
    'reports.read',
    'reports.issue',
    'reports.download',
    'catalog.read',
    'billing.read',
    'providers.read',
    'analytics.clinical',
    'members.read',
    'profile.self',
  ],
  pathologist: [
    'patients.read',
    'patients.create',
    'bookings.read',
    'bookings.manage',
    'orders.read',
    'orders.create',
    'orders.cancel',
    'results.read',
    'results.enter',
    'results.approve',
    'results.return',
    'results.amend',
    'reports.read',
    'reports.issue',
    'reports.download',
    'catalog.read',
    'billing.read',
    'analytics.clinical',
    'profile.self',
  ],
  lab_technician: [
    'patients.read',
    'patients.create',
    'patients.update',
    'bookings.read',
    'bookings.manage',
    'orders.read',
    'orders.create',
    'orders.cancel',
    'results.read',
    'results.enter',
    'results.amend',
    'reports.read',
    'reports.issue',
    'reports.download',
    'catalog.read',
    'billing.read',
    'analytics.clinical',
    'profile.self',
  ],
  // Test names and prices, never result values or result reports (REQ-ACC-23).
  finance_officer: [
    'patients.read',
    'bookings.read',
    'orders.read',
    'catalog.read',
    'billing.read',
    'billing.adjust',
    'billing.payments.record',
    'billing.payments.void',
    'billing.cancel',
    'providers.read',
    'providers.manage',
    'billing.provider_invoices.manage',
    'analytics.financial',
    'profile.self',
  ],
  // Front desk: patients, bookings, orders, the cash desk. Never result values.
  receptionist: [
    'patients.read',
    'patients.create',
    'patients.update',
    'bookings.read',
    'bookings.manage',
    'orders.read',
    'orders.create',
    'catalog.read',
    'billing.read',
    'billing.payments.record',
    'providers.read',
    'profile.self',
  ],
  // Reads everything, changes nothing (REQ-ACC-23).
  auditor: [
    'patients.read',
    'patients.export',
    'bookings.read',
    'orders.read',
    'results.read',
    'reports.read',
    'reports.download',
    'catalog.read',
    'billing.read',
    'providers.read',
    'analytics.clinical',
    'analytics.financial',
    'members.read',
    'settings.read',
    'audit.read',
    'profile.self',
  ],
};

/**
 * Permissions that come only from holding two roles together, never from one.
 * Late amendments need someone who is both Lab Admin and Doctor (REQ-LAB-11).
 */
export const COMBINED_PERMISSIONS: readonly {
  readonly roles: readonly RoleKey[];
  readonly permission: Permission;
}[] = [{ roles: ['lab_admin', 'pathologist'], permission: 'results.amend_late' }];

/**
 * Clinical sign-off keys. Lab Admin doesn't hold them, by design (REQ-ACC-03),
 * so the grant rule can't require the granter to hold them, or no Lab Admin
 * could ever add a Doctor. Holding roles.manage is enough to grant a role that
 * carries them. Granting to yourself is always refused (REQ-ACC-09).
 */
export const SIGN_OFF_PERMISSIONS: ReadonlySet<Permission> = new Set<Permission>([
  'results.check',
  'results.approve',
  'results.return',
  'results.amend_late',
]);

/** Everything a member may do in a lab with these roles. */
export function permissionsOf(roles: Iterable<RoleKey>): Set<Permission> {
  const held = new Set(roles);
  const out = new Set<Permission>();
  for (const role of held) for (const p of ROLE_PERMISSIONS[role]) out.add(p);
  for (const c of COMBINED_PERMISSIONS) {
    if (c.roles.every((r) => held.has(r))) out.add(c.permission);
  }
  return out;
}

/**
 * The grant rule (REQ-ACC-09): a member may grant a role only if they hold
 * roles.manage and every permission of that role, sign-off keys aside.
 */
export function canGrant(granter: ReadonlySet<Permission>, role: RoleKey): boolean {
  if (!granter.has('roles.manage')) return false;
  return ROLE_PERMISSIONS[role].every((p) => SIGN_OFF_PERMISSIONS.has(p) || granter.has(p));
}

/**
 * Names of fields that hold results. Answers of routes that need no result
 * permission can't have one (doc 04 §4.3). For tests: new names go here.
 */
export const RESULT_FIELD = /result|abnormal|interpretation|reference_?range|critical/i;

/** Roles that enter, check or approve results. */
const RESULT_ROLES: readonly RoleKey[] = ['pathologist', 'lab_technician', 'lab_manager'];

/**
 * Two roles one member can't hold together, or null (D-85, REQ-ACC-23, SEC-B-37):
 * people who handle results don't also handle the money. A Lab Admin already
 * holds both sides, so for them nothing is refused. The database has the same
 * rule (migration 0018).
 */
export function refusedMix(roles: Iterable<RoleKey>): readonly [RoleKey, RoleKey] | null {
  const held = new Set(roles);
  if (held.has('lab_admin') || !held.has('finance_officer')) return null;
  const other = RESULT_ROLES.find((r) => held.has(r));
  return other ? [other, 'finance_officer'] : null;
}

/**
 * What a Lab Admin can give one member on top of their roles (REQ-ACC-24, doc 04
 * §4.6). Never here: results, issuing reports, members, roles, settings, the
 * audit log, voiding payments, provider accounts and invoices, patient exports.
 * The database has the same list (migration 0020). A change needs Security.
 */
export const ADDON_PERMISSIONS = [
  'bookings.manage',
  'patients.create',
  'patients.update',
  'orders.create',
  'catalog.manage',
  'billing.read',
  'billing.adjust',
  'billing.payments.record',
  'providers.read',
  'analytics.financial',
  'analytics.clinical',
] as const satisfies readonly Permission[];
export type AddonPermission = (typeof ADDON_PERMISSIONS)[number];

const ADDON_READS: ReadonlySet<Permission> = new Set<Permission>([
  'billing.read',
  'providers.read',
  'analytics.financial',
  'analytics.clinical',
]);

/**
 * True when this extra permission can't go with these roles (REQ-ACC-23):
 *   * clinical analytics come from result values, so only for roles that read
 *     them (D-80, SEC-B-36);
 *   * people who handle results don't change money. The one exception is a Lab
 *     Manager, who may record payments (D-84) and edit catalogue prices (D-109);
 *   * an Auditor changes nothing.
 * What a role already allows is never refused. The database holds the first two
 * as well (migrations 0020, 0021 and 0024).
 */
export function refusedAddon(roles: Iterable<RoleKey>, permission: AddonPermission): boolean {
  const held = new Set(roles);
  const allowed = permissionsOf(held);
  if (allowed.has(permission)) return false;
  if (held.has('auditor') && !ADDON_READS.has(permission)) return true;
  switch (permission) {
    case 'analytics.clinical':
      return !allowed.has('results.read');
    case 'billing.payments.record':
      return !held.has('lab_manager') || held.has('pathologist') || held.has('lab_technician');
    case 'catalog.manage':
      return (
        !['lab_manager', 'finance_officer', 'receptionist'].some((r) => held.has(r as RoleKey)) ||
        held.has('pathologist') ||
        held.has('lab_technician')
      );
    case 'billing.adjust':
      return RESULT_ROLES.some((r) => held.has(r));
    default:
      return false;
  }
}

/** Nobody holding one of these can turn two-step sign in off (REQ-ACC-15, D-37, SEC-C-35). */
export const MFA_ROLES: readonly RoleKey[] = ['lab_admin', 'pathologist', 'auditor'];

/** The roles this member may hand out, for the invite dialog. */
export function grantableRoles(granter: ReadonlySet<Permission>): RoleKey[] {
  return ROLE_KEYS.filter((r) => canGrant(granter, r));
}

// Every listed permission must exist (caught at load, like defineRoute()).
for (const [role, list] of Object.entries(ROLE_PERMISSIONS)) {
  for (const p of list) {
    if (!(PERMISSIONS as readonly string[]).includes(p)) {
      throw new Error(`Role ${role} lists unknown permission ${p}`);
    }
  }
}
