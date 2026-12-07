// Permissions and lab statuses (doc 04 section 4.1, doc 05 section 1).
// The role to permission seed arrives with memberships in P0-08.

export const PERMISSIONS = [
  'patients.read',
  'patients.create',
  'patients.update',
  'patients.merge',
  'patients.export',
  'bookings.read',
  'bookings.manage',
  'orders.create',
  'orders.cancel',
  'results.read',
  'results.enter',
  'results.verify',
  'results.approve',
  'results.amend',
  'results.amend_late',
  'reports.read',
  'reports.issue',
  'reports.download',
  'catalog.read',
  'catalog.manage',
  'billing.read',
  'billing.adjust',
  'billing.payments.record',
  'billing.payments.void',
  'billing.cancel',
  'analytics.clinical',
  'analytics.financial',
  'members.read',
  'members.invite',
  'members.manage',
  'roles.manage',
  'settings.read',
  'settings.manage',
  'audit.read',
  'profile.self',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export const TENANT_STATUSES = [
  'pending_review',
  'active',
  'suspended',
  'restoring',
  'deactivated',
  'closed',
] as const;

export type TenantStatus = (typeof TENANT_STATUSES)[number];
