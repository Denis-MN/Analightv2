// The words of every email (P0-11, REQ-CMP-04, D-34, SEC-B-03, SEC-B-20).
import { describe, expect, it } from 'vitest';
import type { Email } from '@labflow/db/worker';
import { quiet, renderEmail } from '../src/templates.js';

const to = 'test-user-1@example.test';
const link = 'https://app.example.test/x#t=synthetic-token';
const invitation: Extract<Email, { kind: 'invitation' }> = {
  kind: 'invitation',
  to,
  link,
  labName: 'Test Lab A',
  inviterName: 'Test User 2',
  roles: ['lab_technician', 'pathologist'],
};
const ALL: Email[] = [
  { kind: 'verify_email', to, link },
  {
    kind: 'account_exists',
    to,
    signInLink: 'https://app.example.test/login',
    resetLink: 'https://app.example.test/forgot-password',
  },
  { kind: 'reset_password', to, link },
  { kind: 'password_changed', to, at: '2026-12-25T07:42:00.000Z' },
  ...[false, true].map((reminder) => ({
    kind: 'designated_doctor_asked' as const,
    to,
    labName: 'Test Lab A',
    askedBy: 'Test User 2',
    reminder,
    link: 'https://app.example.test/account/responsibilities',
  })),
  {
    kind: 'designated_doctor_in_use',
    to,
    at: '2026-12-25T07:42:00.000Z',
    labName: 'Test Lab A',
    changedBy: 'Test User 2',
    link: 'https://app.example.test/account/responsibilities',
  },
  ...(
    [
      ['opted_in', false],
      ['declined', false],
      ['withdrew', true],
      ['withdrew', false],
      ['lost', true],
    ] as const
  ).map(([change, fellBack]) => ({
    kind: 'designated_doctor_changed' as const,
    to,
    at: '2026-12-25T07:42:00.000Z',
    labName: 'Test Lab A',
    doctorName: 'Test User 3',
    change,
    fellBack,
  })),
  ...(
    [
      { mode: ['two_step', 'none'], twoPeople: [true, false], amendmentDays: [30, 1] },
      { amendmentDays: [1, 14] },
    ] as const
  ).map((changed) => ({
    kind: 'approval_settings_changed' as const,
    to,
    at: '2026-12-25T07:42:00.000Z',
    labName: 'Test Lab A',
    changedBy: 'Test User 2',
    ...changed,
  })),
  {
    kind: 'platform_owner_added',
    to,
    resetLink: 'https://app.example.test/forgot-password',
  },
  {
    kind: 'mfa_moved',
    to,
    at: '2026-12-25T07:42:00.000Z',
    resetLink: 'https://app.example.test/forgot-password',
  },
  {
    kind: 'mfa_turned_off',
    to,
    at: '2026-12-25T07:42:00.000Z',
    resetLink: 'https://app.example.test/forgot-password',
  },
  {
    kind: 'signature_changed',
    to,
    at: '2026-12-25T07:42:00.000Z',
    labName: 'Test Lab A',
    change: 'replaced',
  },
  {
    kind: 'payment_details_changed',
    to,
    at: '2026-12-25T07:42:00.000Z',
    labName: 'Test Lab A',
    changedBy: 'Test User 2',
    changes: [
      {
        what: 'mpesa',
        before: { kind: 'paybill', ends: '001', account: 'invoice_number' },
        now: { kind: 'paybill', ends: '002', account: { ends: '' } },
      },
      {
        what: 'bank',
        before: { kind: 'bank', ends: '003', account: null },
        now: { kind: 'bank', ends: '003', account: null },
      },
    ],
  },
  {
    kind: 'invoice_footer_changed',
    to,
    at: '2026-12-25T07:42:00.000Z',
    labName: 'Test Lab A',
    changedBy: 'Test User 2',
  },
  {
    kind: 'daily_money_check',
    to,
    labName: 'Test Lab A',
    day: '2027-01-01',
    link: 'https://app.example.test/l/test-lab-a/dashboard?day=2027-01-01',
    voided: { count: 2, total: '1234567.50' },
    writtenOff: { count: 0, total: '0.00' },
    cancelledOrders: { count: 1, total: '100.00' },
  },
  {
    kind: 'patient_limit_reached',
    to,
    at: '2026-12-25T07:42:00.000Z',
    labName: 'Test Lab A',
    person: 'Test User 2',
  },
  {
    kind: 'provider_email_changed',
    to,
    at: '2026-12-25T07:42:00.000Z',
    labName: 'Test Lab A',
    providerName: 'Test Provider 1',
    changedBy: 'Test User 2',
    from: 'billing1@example.test',
    now: null,
  },
  {
    kind: 'provider_invoice_link',
    to,
    labName: 'Test Lab A',
    providerName: 'Test Provider 1',
    invoiceNumber: 'PRV-2030-0001',
    period: ['2030-01-03', '2030-01-07'],
    link: 'https://app.example.test/invoice#synthetic-token',
    until: '2030-01-10T08:00:00.000Z',
  },
  { kind: 'provider_invoice_code', to, invoiceNumber: 'PRV-2030-0001', code: '012345' },
  ...[
    { prices: 1, item: { name: 'Synthetic test', code: 'TST-1' } },
    { prices: 1240, item: null },
  ].map((o) => ({
    kind: 'prices_changed' as const,
    to,
    at: '2026-12-25T07:42:00.000Z',
    labName: 'Test Lab A',
    changedBy: 'Test User 2',
    ...o,
  })),
  ...(['suspended', 'removed', 'demoted', 'left'] as const).map((change) => ({
    kind: 'lab_admin_lost' as const,
    to,
    at: '2026-12-25T07:42:00.000Z',
    labName: 'Test Lab A',
    adminName: 'Test User 3',
    changedBy: 'Test User 2',
    change,
  })),
  { kind: 'backup_codes_replaced', to, at: '2026-12-25T07:42:00.000Z' },
  {
    kind: 'failed_sign_ins',
    to,
    at: '2026-12-25T07:42:00.000Z',
    resetLink: 'https://app.example.test/forgot-password',
  },
  { kind: 'session_reuse', to, resetLink: 'https://app.example.test/forgot-password' },
  invitation,
  { kind: 'confirm_new_email', to, link },
  { kind: 'new_email_taken', to },
  { kind: 'email_change_asked', to, at: '2026-12-25T07:42:00.000Z', cancelLink: link },
  { kind: 'email_changed', to, at: '2026-12-25T07:42:00.000Z' },
  {
    kind: 'email_change_cancelled',
    to,
    resetLink: 'https://app.example.test/forgot-password',
  },
  { kind: 'email_change_undone', to },
];

describe('renderEmail()', () => {
  // The snapshot is the reviewed wording. A change to it is a change to review.
  it.each(ALL.map((e) => [e.kind, e] as const))('%s', (_kind, email) => {
    const message = renderEmail(email);
    expect(`Subject: ${message.subject}\n\n${message.text}`).toMatchSnapshot();
    expect(message.text).not.toMatch(/undefined|null|<[a-z]/);
  });

  it('puts each link alone on its line, unchanged', () => {
    expect(renderEmail({ kind: 'reset_password', to, link }).text.split('\n')).toContain(link);
  });

  it('keeps names out of the subject, and stops them making links or lines', () => {
    const { subject, text } = renderEmail({
      ...invitation,
      labName: 'Win\r\n\r\nhttps://evil.example.test/a now',
      inviterName: 'Call www.example.test or a@example.test',
    });
    expect(subject).toBe(renderEmail(invitation).subject);
    const links = text.match(/https?:\/\/\S+|\S+@\S+|\bwww\.\S+|\w\.\w+/g);
    expect(links?.every((found) => link.includes(found))).toBe(true);
    expect(text.split('\n').filter((l) => l.includes('Win'))).toHaveLength(1);
  });

  it('ignores a role it has no word for', () => {
    expect(renderEmail({ ...invitation, roles: ['constructor'] }).text).not.toContain('role');
  });
});

describe('quiet()', () => {
  it.each([
    ["St. Test's Lab", "St. Test's Lab"],
    ['Maabara ya Mfano (T) Ltd.', 'Maabara ya Mfano (T) Ltd.'],
    ['a\u202Eb\u200Bc', 'a b c'],
    ['evil\uFF0Eexample\u3002test', 'evil. example\u3002 test'],
    ['x'.repeat(200), `${'x'.repeat(120)}...`],
  ])('%j', (given, expected) => {
    expect(quiet(given)).toBe(expected);
  });
});
