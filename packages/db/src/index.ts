// Public API of @labflow/db (P0-03). Application code uses createDatabase()
// and withTenant() only, plus withIdentity() for user-level identity data (P0-07). The raw pool is not exported (lint rule, NFR-07).
export { brokenConstraint } from './client/errors.js';
export {
  assertTenantContext,
  createDatabase,
  TenantContextError,
  type Database,
  type TenantContext,
  type TenantDb,
} from './tenant/with-tenant.js';
export {
  IdentityArgumentError,
  type AuthEvent,
  type DeviceSession,
  type IdentityStore,
  type InvitationPreview,
  type ReportCheck,
  type LoginRecord,
  type MfaFactor,
  type NewSession,
  type SessionRecord,
  type SessionState,
  type ThrottlePolicy,
  type ThrottleResult,
  type ThrottleStatus,
  type TokenPurpose,
  type UserProfile,
  type UserStatus,
} from './identity/with-identity.js';
export {
  FirstOwnersError,
  setUpFirstOwners,
  type FirstOwner,
  type FirstOwnersPlan,
} from './client/first-owners.js';
export {
  checkSchema,
  formatViolations,
  type Queryable,
  type Violation,
} from './guard/schema-guard.js';
export {
  assertLocalMarker,
  assertSeedAllowed,
  markerFromConfig,
  SeedRefusedError,
  type SeedTarget,
} from './seed/guard.js';
export {
  findStoredResponse,
  isDuplicateKey,
  saveStoredResponse,
  type NewStoredResponse,
  type StoredResponse,
} from './idempotency/store.js';
export * as tenancy from './tenancy/store.js';
export type {
  Invitation,
  InvitationStatus,
  Lab,
  LabChanges,
  Member,
  MemberChanges,
  MembershipStatus,
  NewInvitation,
  OwnMembership,
} from './tenancy/store.js';
export * as labSettings from './settings/store.js';
export * as designatedDoctor from './settings/doctor.js';
export type { DesignatedDoctor } from './settings/doctor.js';
export { nextNumber, type NumberKind } from './settings/numbers.js';
export type { PageState, PaymentValues, SecurityValues } from './settings/store.js';
export {
  QUIET_TABLES,
  recordActivitySearch,
  searchActivity,
  TOLD_TABLES,
} from './audit/activity.js';
export { exportWait, recordExport, recordRead, type ReadEvent } from './audit/store.js';
export * as bookings from './bookings/store.js';
export * as billing from './billing/store.js';
export { financeOverview } from './billing/finance.js';
export * as providerActivity from './billing/provider-activity.js';
export * as providerLinks from './billing/provider-links.js';
export * as providerInvoices from './billing/provider-invoices.js';
export * as moneyCheck from './billing/money-check.js';
export * as invoiceDocuments from './billing/documents.js';
export * as visits from './visits/store.js';
export * as results from './results/store.js';
export * as trends from './results/trends.js';
export * as notifications from './notifications/store.js';
export * as approvals from './results/approvals.js';
export {
  benchOverview,
  expectedToday,
  frontDesk,
  owedToday,
  recentReports,
  type Part as DashboardPart,
} from './results/dashboard.js';
export * as catalog from './catalog/store.js';
export * as patients from './patients/store.js';
export * as providers from './providers/store.js';
export * as reports from './reports/store.js';
export { checkHash, createCheckCodes, type CheckCodes } from './reports/check-code.js';
export * as files from './files/store.js';
export type { FileRecord } from './files/store.js';
export { queueIdentityEmail, queueInvitationEmail } from './outbox/store.js';
export {
  createEmailSealer,
  IDENTITY_TOPIC,
  type Email,
  type EmailSealer,
  type IdentityEmail,
  type WayToPay,
  type InvitationEmail,
} from './outbox/email.js';
