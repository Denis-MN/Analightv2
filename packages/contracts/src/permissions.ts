// Permissions and lab statuses (doc 04 section 4.1 as updated for CR-02, doc 05 section 1).
// Which role holds which permission is in roles.ts.

export const PERMISSIONS = [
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
  // Erases a photo of another patient's request form for good (D-116). Lab Admin only.
  'orders.erase_form',
  'results.read',
  'results.enter',
  'results.check',
  'results.approve',
  'results.return',
  'results.amend',
  'results.amend_late',
  'reports.read',
  'reports.issue',
  'reports.download',
  'catalog.read',
  // Prices only. The one catalogue permission a member can be given as an extra
  // ("Edit catalogue prices", REQ-ACC-24).
  'catalog.manage',
  // Tests, units, ranges, packages and categories. Ranges decide which values are
  // flagged, so this comes with the Lab Admin role only.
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
