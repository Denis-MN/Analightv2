// The SMTP adapter against a small fake mail server (P0-11). It never sends
// without encryption to a real server, and no server text leaves it.
import { createServer, type Server } from 'node:net';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { isPlainAddress, smtpSender } from '../src/smtp.js';

const FROM = 'no-reply@example.test';
const email = {
  kind: 'password_changed',
  to: 'test-user-1@example.test',
  at: '2026-12-25T07:42:00.000Z',
} as const;
let server: Server | undefined;
let commands: string[];

afterEach(async () => {
  await new Promise<void>((resolve) => {
    if (server)
      server.close(() => {
        resolve();
      });
    else resolve();
  });
  server = undefined;
});

/** Answers each command by its first word. null: says nothing at all. */
async function fake(replies: Record<string, string> | null): Promise<number> {
  commands = [];
  const made = createServer((socket) => {
    socket.on('error', () => undefined);
    if (!replies) return;
    socket.write('220 ready\r\n');
    let data = false;
    socket.on('data', (chunk) => {
      for (const line of chunk.toString('utf8').split('\r\n').filter(Boolean)) {
        if (data) {
          if (line === '.') {
            data = false;
            socket.write('250 taken\r\n');
          }
          continue;
        }
        commands.push(line);
        const word = line.split(' ')[0]?.toUpperCase() ?? '';
        data = word === 'DATA';
        socket.write(`${replies[word] ?? (data ? '354 go' : '250 ok')}\r\n`);
      }
    });
  });
  server = made;
  await new Promise<void>((resolve) => made.listen(0, '127.0.0.1', resolve));
  const address = made.address();
  return typeof address === 'object' && address ? address.port : 0;
}
const local = (port: number) => ({ host: '127.0.0.1', port, from: FROM, login: null });

describe('smtpSender()', () => {
  it('sends to the one address', async () => {
    const port = await fake({});
    await smtpSender(local(port)).send(email, randomUUID());
    expect(commands).toContain(`MAIL FROM:<${FROM}>`);
    expect(commands.filter((c) => c.startsWith('RCPT'))).toEqual([`RCPT TO:<${email.to}>`]);
  });

  it('never signs in or sends to a server that offers no encryption', async () => {
    const port = await fake({});
    const login = { user: 'synthetic', password: 'synthetic-mail-login' };
    const sending = smtpSender({ ...local(port), login }).send(email, randomUUID());
    await expect(sending).rejects.toMatchObject({ name: 'MailError' });
    expect(commands.some((c) => /^(AUTH|MAIL|RCPT|DATA)/i.test(c))).toBe(false);
  });

  it('gives up for good on a mailbox that does not exist', async () => {
    const port = await fake({ RCPT: `550 5.1.1 <${email.to}> unknown` });
    await expect(smtpSender(local(port)).send(email, randomUUID())).rejects.toMatchObject({
      name: 'JobRefused',
      code: 'NO_SUCH_MAILBOX',
    });
  });

  it.each([
    ['a server that is busy', { RCPT: '451 4.3.0 later' }],
    ['a server that refuses us, not the mailbox', { RCPT: '554 5.7.1 relay denied' }],
    ['a refused sender', { MAIL: '550 5.1.8 bad sender' }],
  ])('can be tried again after %s, without its words', async (_name, replies) => {
    const port = await fake(replies);
    const error: unknown = await smtpSender(local(port))
      .send(email, randomUUID())
      .catch((e: unknown) => e);
    expect(error).toMatchObject({
      name: 'MailError',
      code: 'EENVELOPE',
      message: 'the mail server did not take the email',
    });
    expect((error as Error).cause).toBeUndefined();
  });

  it('stops waiting for a silent server', async () => {
    const port = await fake(null);
    const sending = smtpSender(local(port), 100).send(email, randomUUID());
    await expect(sending).rejects.toMatchObject({ code: 'ETIMEDOUT' });
  }, 15_000);

  it.each([
    'a@example.test, b@example.test',
    'A <a@example.test>',
    'a@example.test\r\nBcc: b@example.test',
    '"a b"@example.test',
    'a@b@example.test',
  ])('refuses %j before connecting', async (to) => {
    expect(isPlainAddress(to)).toBe(false);
    const sending = smtpSender(local(1)).send({ ...email, to }, randomUUID());
    await expect(sending).rejects.toMatchObject({ code: 'BAD_ADDRESS' });
  });
});
