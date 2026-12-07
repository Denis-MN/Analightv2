// Public API of @labflow/db (P0-03). Application code uses createDatabase()
// and withTenant() only. The raw pool is not exported (lint rule, NFR-07).
export {
  assertTenantContext,
  createDatabase,
  TenantContextError,
  type Database,
  type TenantContext,
  type TenantDb,
} from './tenant/with-tenant.js';
export {
  checkSchema,
  formatViolations,
  type Queryable,
  type Violation,
} from './guard/schema-guard.js';
export {
  assertLocalMarker,
  assertSeedAllowed,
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
