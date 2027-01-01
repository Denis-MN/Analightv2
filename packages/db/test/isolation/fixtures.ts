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
//   * { row, parents } for a table that takes only some rows of a parent, such as
//     one kind of file. The suite makes that parent row too, in each lab.
// Values must be synthetic (D-45, D-73): nothing that looks like a real person,
// lab or patient. app.tenants is the root and is built by the suite.

import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';

export type Fixture = (tenantId: string) => Record<string, unknown>;

/**
 * Synthetic people for membership rows (P0-08). memberships.user_id points at
 * identity.users, so isolation.test.ts creates these before the suite runs.
 * Each call takes the next one, so no lab gets the same person twice.
 */
export const FIXTURE_USERS: readonly string[] = Array.from(
  { length: 32 },
  (_, i) => `00000000-0000-4000-9000-${String(i + 1).padStart(12, '0')}`,
);
let nextUser = 0;
const fixtureUser = (): string => FIXTURE_USERS[nextUser++ % FIXTURE_USERS.length] ?? '';

export interface ExistingRows {
  existing: true;
  /** Column values for the cross-lab insert probe. */
  insert?: Fixture;
}

/** For a table that takes only some rows of a parent: the parent row it needs. */
export interface OwnParents {
  row: Fixture;
  parents: Readonly<Record<string, Fixture>>;
}

export type FixtureEntry = Fixture | ExistingRows | OwnParents;

export const FIXTURES: Readonly<Record<string, FixtureEntry>> = {
  // Every lab has events from its own creation (P0-05).
  'audit.audit_events': {
    existing: true,
    // App-written events must use read.*, export.* or auth.* (SEC-C-20).
    insert: () => ({ action: 'read.isolation_probe', entity_type: 'isolation' }),
  },
  // Written only by the sealing trigger. The app role has no rights on it.
  'audit.chain_heads': { existing: true },
  // P0-06. A stored response to a POST with an Idempotency-Key.
  'app.idempotency_keys': () => ({
    user_id: '00000000-0000-4000-8000-000000000001',
    // Built, not written out, so the secret scanner doesn't take it for a key.
    key: 'probe'.repeat(4),
    request_hash: '0'.repeat(64),
    status_code: 201,
    response: JSON.stringify({ ok: true }),
  }),
  // P0-08. A person's membership in a lab, the roles they hold, invitations.
  'app.memberships': () => ({ user_id: fixtureUser(), title: 'Synthetic title' }),
  'app.membership_roles': () => ({ role: 'auditor' }),
  // P1-03c. One extra permission for one member. One that reads, because the
  // member may be an Auditor (migration 0021).
  'app.membership_permission_grants': () => ({
    permission: 'billing.read',
    reason: 'Synthetic reason',
    granted_by: '00000000-0000-4000-8000-000000000001',
  }),
  'app.invitations': () => ({
    email: 'invitee@example.test',
    roles: '{auditor}',
    token_hash: randomBytes(32).toString('hex'),
    invited_by: '00000000-0000-4000-8000-000000000001',
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
  }),
  // P0-09. A stored file. The key must sit under the row's own lab.
  'app.files': (tenantId) => ({
    kind: 'logo',
    storage_key: `tenants/${tenantId}/logo/2026/12/${randomUUID()}.png`,
    mime_type: 'image/png',
    size_bytes: 1,
    sha256: '0'.repeat(64),
  }),
  // P1-02a. One row per lab for each settings page.
  'app.lab_security_settings': () => ({ updated_by: '00000000-0000-4000-8000-000000000001' }),
  // P1-10a. Two-step, so one result below can be checked and then sent back.
  'app.lab_approval_settings': () => ({
    approval_mode: 'two_step',
    updated_by: '00000000-0000-4000-8000-000000000001',
  }),
  // P1-10c. The Doctor the lab asked. The owner with nobody at work may ask anyone.
  'app.designated_doctors': () => ({ asked_by: '00000000-0000-4000-8000-000000000001' }),
  'app.lab_payment_settings': () => ({ updated_by: '00000000-0000-4000-8000-000000000001' }),
  // P1-02c. The logo comes from the lab's own app.files row above.
  'app.lab_branding_settings': () => ({ updated_by: '00000000-0000-4000-8000-000000000001' }),
  // P1-03b. What a lab calls two roles, and whether it uses Lab Manager.
  'app.lab_role_settings': () => ({ updated_by: '00000000-0000-4000-8000-000000000001' }),
  // P1-02b. The prefix is unique across labs. Counters: read only for the app role.
  'app.lab_numbering_settings': () => ({
    patient_prefix: Array.from({ length: 5 }, () => 'ABCDEFGHIJ'[randomInt(10)]).join(''),
    updated_by: '00000000-0000-4000-8000-000000000001',
  }),
  // P1-05a. A published notice, so the lab's patient below can point at it.
  'app.privacy_notices': () => ({
    number: 1,
    who_we_are: 'Synthetic',
    what_we_collect: 'Synthetic',
    who_sees: 'Synthetic',
    provider_line: 'Synthetic line about results',
    how_long: 'Synthetic',
    your_rights: 'Synthetic',
    updated_by: '00000000-0000-4000-8000-000000000001',
    published_at: new Date().toISOString(),
    published_by: '00000000-0000-4000-8000-000000000001',
  }),
  // P1-07. Before patients, who can point at one.
  'app.providers': () => ({
    name: `Test Provider ${randomUUID()}`,
    kind: 'clinic',
    terms_days: 30,
    created_by: '00000000-0000-4000-8000-000000000001',
  }),
  'app.patients': () => ({
    patient_number: 'TST-0001',
    full_name: 'Test Patient',
    birth_date: '1990-01-01',
    birth_estimated: false,
    sex: 'other',
    phone: '+254700000000',
    residence: 'Test Town',
    registered_by: '00000000-0000-4000-8000-000000000001',
  }),
  // P1-04a. One test, in one category. It also stands for the package and the
  // test in it, because the suite makes one row of each table for each lab.
  'app.test_categories': () => ({ name: `Synthetic ${randomUUID()}`, sort_order: 1 }),
  'app.test_subcategories': () => ({ name: `Synthetic ${randomUUID()}`, sort_order: 1 }),
  'app.catalog_items': () => ({
    code: `TST-${randomBytes(6).toString('hex')}`,
    name: 'Synthetic test',
    kind: 'number',
    created_by: '00000000-0000-4000-8000-000000000001',
  }),
  'app.panel_components': () => ({ sort_order: 1 }),
  'app.reference_ranges': () => ({ from_months: 0, low: 1, high: 2, decimals: 0, sort_order: 1 }),
  'app.catalog_prices': () => ({
    number: randomInt(1, 1_000_000),
    amount: 1,
    set_by: '00000000-0000-4000-8000-000000000001',
  }),
  // P1-04d.
  'app.catalog_imports': () => ({
    file_name: 'synthetic.csv',
    added: 1,
    updated: 0,
    imported_by: '00000000-0000-4000-8000-000000000001',
  }),
  // P1-06a. The patient and the test come from the lab's own rows above.
  'app.bookings': () => ({
    scheduled_at: new Date(Date.now() + 86_400_000).toISOString(),
    booked_by: '00000000-0000-4000-8000-000000000001',
  }),
  'app.booking_items': () => ({}),
  // P1-08a. On credit, because the suite links it to the lab's own provider.
  'app.visits': () => ({
    visit_number: `VIS-${randomUUID()}`,
    opened_by: '00000000-0000-4000-8000-000000000001',
    collected_at: new Date(Date.now() - 3_600_000).toISOString(),
    requested_by: 'Test Provider',
    payment_mode: 'credit',
  }),
  'app.orders': () => ({ code: 'TST-1', name: 'Synthetic', is_package: false, sort_order: 1 }),
  'app.order_tests': () => ({
    snapshot: JSON.stringify({ code: 'TST-1', name: 'Synthetic', kind: 'number', ranges: [] }),
    specimen: 'Serum',
    sort_order: 1,
  }),
  // P1-09a. The first version for the test above.
  'app.result_versions': () => ({
    version_no: 1,
    kind: 'number',
    result_value: '1',
    numeric_value: 1,
    entered_by: '00000000-0000-4000-8000-000000000001',
  }),
  // P1-15e. How far one person read.
  'app.notification_reads': () => ({
    user_id: randomUUID(),
    kind: 'sent_back',
    seen_at: '2026-01-01T00:00:00Z',
  }),
  // P1-10a. The version above, checked, and then sent back. The suite makes them in
  // this order.
  'app.result_approvals': () => ({
    step: 'check',
    approved_by: '00000000-0000-4000-8000-000000000002',
    approver_name: 'Isolation User 2',
  }),
  'app.result_returns': () => ({
    comment: 'Synthetic comment',
    returned_by: '00000000-0000-4000-8000-000000000002',
  }),
  // P1-10e. Of the same version. The owner with nobody at work may do that.
  'app.result_withdrawals': () => ({ withdrawn_by: '00000000-0000-4000-8000-000000000001' }),
  // P1-11b. One for each visit, and its first version. As the owner with nobody at work,
  // so what it says is what is here.
  'app.reports': () => ({ report_number: `RPT-${randomUUID()}` }),
  'app.report_versions': () => ({
    version_no: 1,
    interim: false,
    amended: false,
    snapshot: '{}',
    check_hash: randomBytes(32).toString('hex'),
    issued_by: '00000000-0000-4000-8000-000000000001',
  }),
  'app.invoices': () => ({
    invoice_number: `INV-${randomUUID()}`,
    payment_mode: 'credit',
    issue_date: '2026-01-01',
    total: '100.00',
    created_by: '00000000-0000-4000-8000-000000000001',
  }),
  'app.invoice_lines': () => ({
    code: 'TST-1',
    description: 'Synthetic',
    list_price: '100.00',
    price: '100.00',
    sort_order: 1,
  }),
  // P1-12a. A price of the line above, and a payment. The invoice is on credit, which the
  // owner with nobody at work may pay. Voided, because the suite may pay before the
  // invoice has its line, when nothing is owed.
  'app.invoice_adjustments': () => ({
    number: 1,
    kind: 'price',
    value: '90.00',
    reason: 'Synthetic reason',
    made_by: '00000000-0000-4000-8000-000000000001',
  }),
  // P1-12e. As the owner with nobody at work, so nothing moves.
  'app.visit_payer_changes': () => ({
    number: 1,
    payment_mode: 'credit',
    reason: 'Synthetic reason',
    made_by: '00000000-0000-4000-8000-000000000001',
  }),
  // P1-13a. As the owner with nobody at work, so what it says is what is here.
  'app.provider_invoices': () => ({
    invoice_number: `PRV-${randomUUID()}`,
    issue_date: '2026-01-02',
    due_date: '2026-02-01',
    created_by: '00000000-0000-4000-8000-000000000001',
  }),
  // Not live, so the lab's invoice is free for the suite's own try.
  'app.provider_invoice_items': () => ({ amount: '100.00', live: false }),
  // P1-13b. Not live, so it adds nothing to the invoice.
  'app.payment_splits': () => ({
    amount: '1.00',
    round: 1,
    made_by: '00000000-0000-4000-8000-000000000001',
    live: false,
  }),
  // P1-12g. A day long over.
  'app.daily_money_emails': () => ({ day: '2026-01-02' }),
  // P1-12d. As the owner with nobody at work, so what it says is what is here.
  'app.invoice_documents': () => ({
    number: 1,
    snapshot: '{}',
    made_by: '00000000-0000-4000-8000-000000000001',
  }),
  // P1-13e. Ended, so a second one of the invoice is turned away by the keys.
  'app.provider_invoice_links': () => ({
    sent_to: 'billing@example.test',
    sent_by: '00000000-0000-4000-8000-000000000001',
    expires_at: '2030-01-02T00:00:00Z',
    token_hash: createHash('sha256').update(randomUUID()).digest('hex'),
    ended_at: new Date().toISOString(),
    ended_why: 'replaced',
  }),
  'app.payments': () => ({
    amount: '1.00',
    method: 'bank',
    reference: 'TST-1',
    paid_on: '2026-01-02',
    recorded_by: '00000000-0000-4000-8000-000000000001',
    voided_at: new Date().toISOString(),
    voided_by: '00000000-0000-4000-8000-000000000001',
    void_reason: 'Synthetic reason',
  }),
  // P1-08c. The visit comes from the lab's own row above. The file must be a request
  // form (D-116), and the one above is a logo. Ended, so a second row of the visit is
  // turned away by the keys and not by the rule of one at a time.
  'app.visit_request_forms': {
    row: () => ({
      added_by: '00000000-0000-4000-8000-000000000001',
      ended_at: new Date().toISOString(),
    }),
    parents: {
      'app.files': (tenantId) => ({
        kind: 'request_form',
        storage_key: `tenants/${tenantId}/request_form/2026/12/${randomUUID()}.jpg`,
        mime_type: 'image/jpeg',
        size_bytes: 1,
        sha256: '0'.repeat(64),
      }),
    },
  },
  'app.tenant_counters': () => ({ kind: 'patient', period: 0, last_value: 1 }),
  // P0-10a. Work a lab's change asks for. sealed is opaque to the database.
  'app.outbox': () => ({
    topic: 'email.invitation',
    ref_id: randomUUID(),
    sealed: 'synthetic',
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
  }),
};
