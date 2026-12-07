// Fixture rows for the tenant isolation suite (P0-04, P0-05, REQ-TEN-04).
//
// Every table in app and audit needs an entry here, keyed by its qualified
// name, or the suite fails. That is on purpose: a new table can't reach main
// without being checked for leaks. Partitions are found from their parent and
// need no entry.
//
// An entry is either:
//   * a function returning the extra column values a valid row needs. The
//     suite fills id, tenant_id and every composite foreign key itself, from
//     rows of the same lab;
//   * { existing: true } for a table that triggers fill (the audit log). The
//     suite uses a row each lab already has, and probes inserts with `insert`
//     if one is given.
// Values must be synthetic (D-45, D-73): nothing that looks like a real person,
// lab or patient. app.tenants is the root and is built by the suite.

export type Fixture = (tenantId: string) => Record<string, unknown>;

export interface ExistingRows {
  existing: true;
  /** Column values for the cross-lab insert probe. */
  insert?: Fixture;
}

export type FixtureEntry = Fixture | ExistingRows;

export const FIXTURES: Readonly<Record<string, FixtureEntry>> = {
  // Every lab has events from its own creation (P0-05).
  'audit.audit_events': {
    existing: true,
    insert: () => ({ action: 'isolation.probe', entity_type: 'isolation' }),
  },
  // Written only by the sealing trigger. The app role has no rights on it.
  'audit.chain_heads': { existing: true },
  // P0-08 adds memberships, roles, invitations and settings here.
};
