// The permission matrix (REQ-ACC-02, ACC-03, ACC-09, ACC-23, architecture/04 §4.2).
import { describe, expect, it } from 'vitest';
import { PERMISSIONS, type Permission } from './permissions.js';
import {
  canGrant,
  grantableRoles,
  permissionsOf,
  refusedMix,
  ROLE_KEYS,
  roleLabel,
  roleNameTaken,
  ROLE_PERMISSIONS,
  type RoleKey,
} from './roles.js';

const READ_ONLY: ReadonlySet<Permission> = new Set<Permission>([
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
]);
const FINANCE_WRITES: readonly Permission[] = [
  'billing.adjust',
  'billing.payments.record',
  'billing.payments.void',
  'billing.cancel',
  'providers.manage',
  'billing.provider_invoices.manage',
];
const RESULT_DATA: readonly Permission[] = [
  'results.read',
  'reports.read',
  'reports.download',
  'audit.read',
];

const has = (role: RoleKey, p: Permission): boolean => ROLE_PERMISSIONS[role].includes(p);

describe('permission matrix', () => {
  it('has the seven roles of CR-02', () => {
    expect(ROLE_KEYS).toEqual([
      'lab_admin',
      'lab_manager',
      'pathologist',
      'lab_technician',
      'finance_officer',
      'receptionist',
      'auditor',
    ]);
  });

  it('lists every role against every permission exactly as reviewed', () => {
    // A change to the matrix changes this snapshot, so it shows in review.
    const matrix = Object.fromEntries(
      ROLE_KEYS.map((r) => [r, PERMISSIONS.filter((p) => has(r, p)).join(' ')]),
    );
    expect(matrix).toMatchSnapshot();
  });

  it('lists no permission twice in a role', () => {
    for (const r of ROLE_KEYS)
      expect(new Set(ROLE_PERMISSIONS[r]).size).toBe(ROLE_PERMISSIONS[r].length);
  });

  it('never gives Finance or Receptionist result values (REQ-ACC-23)', () => {
    for (const role of ['finance_officer', 'receptionist'] as const) {
      for (const p of RESULT_DATA) expect(has(role, p), `${role} ${p}`).toBe(false);
    }
  });

  it('gives Technician and Doctor no finance writes (REQ-ACC-23)', () => {
    for (const role of ['lab_technician', 'pathologist'] as const) {
      for (const p of FINANCE_WRITES) expect(has(role, p), `${role} ${p}`).toBe(false);
      expect(has(role, 'billing.read')).toBe(true);
    }
  });

  it('lets the Auditor read everything and change nothing (REQ-ACC-23)', () => {
    for (const p of ROLE_PERMISSIONS.auditor) expect(READ_ONLY.has(p), p).toBe(true);
    for (const p of READ_ONLY) expect(has('auditor', p), p).toBe(true);
  });

  it('keeps clinical sign-off away from Lab Admin alone (REQ-ACC-03)', () => {
    const admin = permissionsOf(['lab_admin']);
    for (const p of ['results.check', 'results.approve', 'results.amend_late'] as const) {
      expect(admin.has(p), p).toBe(false);
    }
    expect(permissionsOf(['lab_admin', 'pathologist']).has('results.approve')).toBe(true);
  });

  it('gives late amendments only to Lab Admin and Doctor together (REQ-LAB-11)', () => {
    for (const r of ROLE_KEYS) expect(permissionsOf([r]).has('results.amend_late'), r).toBe(false);
    expect(permissionsOf(['lab_admin', 'pathologist']).has('results.amend_late')).toBe(true);
  });

  it('lets only the Doctor approve, and the Lab Manager check', () => {
    expect(ROLE_KEYS.filter((r) => has(r, 'results.approve'))).toEqual(['pathologist']);
    expect(ROLE_KEYS.filter((r) => has(r, 'results.check'))).toEqual(['lab_manager']);
  });

  it('keeps admin powers with Lab Admin', () => {
    const admin: Permission[] = [
      'members.invite',
      'members.manage',
      'roles.manage',
      'members.addons.grant',
      'settings.manage',
      'settings.approval_policy',
    ];
    for (const p of admin)
      expect(
        ROLE_KEYS.filter((r) => has(r, p)),
        p,
      ).toEqual(['lab_admin']);
  });

  it('gives every member their own profile', () => {
    for (const r of ROLE_KEYS) expect(has(r, 'profile.self'), r).toBe(true);
  });

  it('merges several roles (REQ-ACC-02)', () => {
    const both = permissionsOf(['receptionist', 'lab_technician']);
    expect(both.has('billing.payments.record')).toBe(true);
    expect(both.has('results.enter')).toBe(true);
  });
});

describe('grant rule (REQ-ACC-09)', () => {
  it('lets a Lab Admin grant every role, Doctor and Lab Manager included', () => {
    expect(grantableRoles(permissionsOf(['lab_admin']))).toEqual([...ROLE_KEYS]);
  });

  it('lets nobody without roles.manage grant anything', () => {
    for (const r of ROLE_KEYS.filter((x) => x !== 'lab_admin')) {
      expect(grantableRoles(permissionsOf([r])), r).toEqual([]);
    }
  });

  it('refuses a role carrying a non-sign-off permission the granter lacks', () => {
    const almost = new Set(permissionsOf(['lab_admin']));
    almost.delete('billing.payments.void');
    expect(canGrant(almost, 'finance_officer')).toBe(false);
    expect(canGrant(almost, 'lab_admin')).toBe(false);
    expect(canGrant(almost, 'pathologist')).toBe(true);
  });
});

describe('roles that can’t go together (D-85, REQ-ACC-23, SEC-B-37)', () => {
  it('refuses Finance with each role that handles results, unless Lab Admin is there too', () => {
    for (const r of ['pathologist', 'lab_technician', 'lab_manager'] as const) {
      expect(refusedMix(['finance_officer', r])).toEqual([r, 'finance_officer']);
      expect(refusedMix(['receptionist', r, 'auditor', 'finance_officer']), r).not.toBeNull();
      expect(refusedMix(['finance_officer', r, 'lab_admin']), r).toBeNull();
      expect(refusedMix([r, 'receptionist']), r).toBeNull();
    }
  });

  it('refuses no single role, and no other pair', () => {
    const refused = ROLE_KEYS.flatMap((a) => ROLE_KEYS.map((b) => [a, b] as const)).filter((p) =>
      refusedMix(p),
    );
    expect(refused).toHaveLength(6);
    expect(refused.every((p) => p.includes('finance_officer'))).toBe(true);
  });
});

describe('names a lab gives its roles (REQ-ACC-22)', () => {
  const names = (lab_manager: string | null, pathologist: string | null) => ({
    lab_manager,
    pathologist,
  });

  it('shows them for these two roles only, and the usual name otherwise', () => {
    const own = names('Test Lead', null);
    expect(roleLabel('lab_manager', own)).toBe('Test Lead');
    expect(roleLabel('pathologist', own)).toBe('Doctor');
    expect(roleLabel('auditor', own)).toBe('Auditor');
  });

  it('refuses a name another role goes by, however it is written', () => {
    for (const taken of ['Lab Admin', 'lab admin', 'LabAdmin', 'Lab\u200b Admin', 'Doctor']) {
      expect(roleNameTaken('lab_manager', names(taken, null)), taken).toBe(true);
    }
    // Also when the lab calls its Doctor something else.
    expect(roleNameTaken('lab_manager', names('Doctor', 'Test Reader'))).toBe(true);
    expect(roleNameTaken('lab_manager', names('Test Reader', 'test reader'))).toBe(true);
    expect(roleNameTaken('pathologist', names('Test Reader', 'Test Lead'))).toBe(false);
    expect(roleNameTaken('pathologist', names(null, null))).toBe(false);
  });
});
