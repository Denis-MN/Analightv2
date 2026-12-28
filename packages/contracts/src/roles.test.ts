// The permission matrix (REQ-ACC-02, ACC-03, ACC-09, ACC-23, architecture/04 §4.2).
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { API_ROUTES } from './api.js';
import { line, lines } from './text.js';
import { PERMISSIONS, type Permission } from './permissions.js';
import {
  ADDON_PERMISSIONS,
  canGrant,
  grantableRoles,
  permissionsOf,
  refusedAddon,
  refusedMix,
  ROLE_KEYS,
  roleLabel,
  roleNameTaken,
  ROLE_PERMISSIONS,
  RESULT_FIELD,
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

  it('gives amending a released result to no Technician (doc 04 §4.2)', () => {
    expect(ROLE_KEYS.filter((r) => has(r, 'results.amend'))).toEqual([
      'lab_admin',
      'lab_manager',
      'pathologist',
    ]);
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

describe('plain text (SEC-B-20, SEC-C-67, SEC-C-69)', () => {
  it('takes no character that turns the reading order around', () => {
    for (const code of [0x61c, 0x200e, 0x200f, 0x202a, 0x202d, 0x202e, 0x2066, 0x2069]) {
      const text = `Test${String.fromCharCode(code)} Name`;
      expect(line(40).safeParse(text).success, code.toString(16)).toBe(false);
      expect(lines(2, 40).safeParse(`One\n${text}`).success, code.toString(16)).toBe(false);
    }
  });

  it('takes letters of any script', () => {
    for (const text of ['Zoë Nyaguthĩ', '\u0627\u062e\u062a\u0628\u0627\u0631', '試験']) {
      expect(line(40).safeParse(text).success).toBe(true);
    }
  });
});

describe('extra permissions (REQ-ACC-23, REQ-ACC-24, D-80, D-84, SEC-B-36)', () => {
  const RESULT_KEY = /^(results|reports)\.|^analytics\.clinical$|^audit\.read$/;
  /** Every mix of roles the API lets one member hold. */
  const mixes: RoleKey[][] = Array.from({ length: 2 ** ROLE_KEYS.length - 1 }, (_, n) =>
    ROLE_KEYS.filter((_role, i) => ((n + 1) >> i) & 1),
  ).filter((roles) => refusedMix(roles) === null);

  it('never lists what nobody may be given alone', () => {
    const never =
      /^(results|reports|members|roles|settings|audit|profile)\.|^billing\.(payments\.void|cancel|provider_invoices)|^providers\.manage$|\.export$|\.merge$/;
    expect(ADDON_PERMISSIONS.filter((p) => never.test(p))).toEqual([]);
  });

  it('gives no result to a member whose roles have none, whatever is added (D-80)', () => {
    for (const roles of mixes.filter((r) => !permissionsOf(r).has('results.read'))) {
      const added = ADDON_PERMISSIONS.filter((p) => !refusedAddon(roles, p));
      const all = [...permissionsOf(roles), ...added];
      expect(
        all.filter((p) => RESULT_KEY.test(p)),
        roles.join(),
      ).toEqual([]);
    }
  });

  it('adds money only to people who handle no results, and payments to a Lab Manager (D-84)', () => {
    const adds = (p: 'billing.payments.record' | 'billing.adjust' | 'catalog.manage') =>
      ROLE_KEYS.filter((r) => !permissionsOf([r]).has(p) && !refusedAddon([r], p));
    expect(adds('billing.payments.record')).toEqual(['lab_manager']);
    expect(adds('billing.adjust')).toEqual(['receptionist']);
    // D-109, SEC-C-73: a price is money too.
    expect(adds('catalog.manage')).toEqual(['lab_manager', 'finance_officer', 'receptionist']);
    expect(refusedAddon(['lab_technician', 'receptionist'], 'catalog.manage')).toBe(true);
    expect(refusedAddon(['lab_manager', 'lab_technician'], 'billing.payments.record')).toBe(true);
    expect(refusedAddon(['lab_technician', 'receptionist'], 'billing.adjust')).toBe(true);
    // Reception already records payments by role, at the bench too (D-85).
    expect(refusedAddon(['lab_technician', 'receptionist'], 'billing.payments.record')).toBe(false);
  });

  it('adds nothing that writes to an Auditor', () => {
    const added = ADDON_PERMISSIONS.filter((p) => !refusedAddon(['auditor'], p));
    expect(added.filter((p) => !READ_ONLY.has(p))).toEqual([]);
  });

  it('routes that need no result permission have no result field in their answer', () => {
    const names = (schema: unknown): string[] => {
      if (Array.isArray(schema)) return schema.flatMap(names);
      if (typeof schema !== 'object' || schema === null) return [];
      const { properties } = schema as { properties?: object };
      return [...Object.keys(properties ?? {}), ...Object.values(schema).flatMap(names)];
    };
    const fields = (response: z.ZodType) =>
      names(z.toJSONSchema(response, { unrepresentable: 'any', io: 'input' })).filter((n) =>
        RESULT_FIELD.test(n),
      );
    // It finds one, at any depth.
    const wrong = z.strictObject({ data: z.array(z.strictObject({ resultValue: z.string() })) });
    expect(fields(wrong)).toEqual(['resultValue']);
    for (const route of API_ROUTES) {
      if (route.access.kind === 'lab' && RESULT_KEY.test(route.access.permission)) continue;
      expect(fields(route.response), route.id).toEqual([]);
    }
  });
});
