// Fixture rows for the tenant isolation suite (P0-04, REQ-TEN-04).
//
// Every table in app needs an entry here, or the suite fails. That is on
// purpose: a new table can't reach main without being checked for leaks.
//
// An entry returns the extra column values a valid row needs. The suite fills
// id, tenant_id and every composite foreign key itself, from rows of the same
// lab. Values must be synthetic (D-45, D-73): nothing that looks like a real
// person, lab or patient. app.tenants is the root and is built by the suite.

export type Fixture = (tenantId: string) => Record<string, unknown>;

export const FIXTURES: Readonly<Record<string, Fixture>> = {
  // P0-08 adds memberships, roles, invitations and settings here.
};
