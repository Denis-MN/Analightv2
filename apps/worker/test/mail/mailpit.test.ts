// A real SMTP conversation with the local mail catcher (P0-11, REQ-CMP-04).
// Run with `pnpm test:gotrue`: Mailpit starts with the login service.
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { renderEmail } from '../../src/templates.js';
import { smtpSender } from '../../src/smtp.js';

const api = `http://localhost:${process.env['MAILPIT_UI_PORT'] ?? '8025'}/api/v1`;
const get = async (path: string): Promise<unknown> => (await fetch(`${api}${path}`)).json();

it('delivers the exact words and link, to one person, as plain text', async () => {
  const id = randomUUID();
  const email = {
    kind: 'invitation',
    to: `test-${id}@example.test`,
    link: `https://app.example.test/invite#t=${'synthetic-token-'.repeat(8)}`,
    labName: 'Test Lab A, Mjini Kati \u2013 Ng\u2019ambo',
    inviterName: 'Test User 2',
    roles: ['auditor'],
  } as const;
  await smtpSender({
    host: 'localhost',
    port: Number(process.env['MAILPIT_SMTP_PORT'] ?? 1025),
    from: 'no-reply@example.test',
    login: null,
  }).send(email, id);

  const found = (await get(`/search?query=${encodeURIComponent(`to:${email.to}`)}`)) as {
    messages: { ID: string }[];
  };
  expect(found.messages).toHaveLength(1);
  const message = (await get(`/message/${found.messages[0]?.ID ?? ''}`)) as Record<string, unknown>;
  const { subject, text } = renderEmail(email);
  expect(message).toMatchObject({
    MessageID: `${id}@example.test`,
    Subject: subject,
    From: { Name: 'Laki Health', Address: 'no-reply@example.test' },
    To: [{ Address: email.to }],
    HTML: '',
    Attachments: [],
  });
  expect(String(message['Text']).replaceAll('\r\n', '\n').trim()).toBe(text.trim());
  const headers = (await get(`/message/${found.messages[0]?.ID ?? ''}/headers`)) as object;
  expect(headers).toMatchObject({ 'Auto-Submitted': ['auto-generated'] });
});
