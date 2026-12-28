// Sends one email over SMTP (P0-11, REQ-CMP-04).
//
// Encrypted and signed in, or not at all: only a mail catcher on the same
// machine may be plain. A mail server's answer can repeat an address, so no text
// from it leaves this file, only a fixed code.
import { createTransport } from 'nodemailer';
import type { EmailSender } from './email.js';
import { JobRefused } from './refused.js';
import { PRODUCT_NAME } from '@labflow/contracts';
import { renderEmail } from './templates.js';

export interface MailConfig {
  readonly host: string;
  readonly port: number;
  /** The address every email comes from, on our verified domain. */
  readonly from: string;
  /** null: a local mail catcher, without encryption or a login. */
  readonly login: { readonly user: string; readonly password: string } | null;
}

export class MailError extends Error {
  override readonly name = 'MailError';
  constructor(readonly code: string) {
    super('the mail server did not take the email');
  }
}

/** One plain address. No list, name, comment or quoted part for a parser to misread. */
const ADDRESS =
  /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])$/;
export const isPlainAddress = (value: string): boolean => ADDRESS.test(value);

const STEP_MS = 5_000;
/** The outbox row is locked meanwhile, so well inside 30 seconds (email.ts). */
const TOTAL_MS = 20_000;

/** The server says this mailbox doesn't exist (enhanced status 5.1.x). Trying again won't help. */
function noSuchMailbox(error: object): boolean {
  const { command, response } = error as { command?: unknown; response?: unknown };
  return command === 'RCPT TO' && typeof response === 'string' && /^5\d\d[ -]5\.1\./.test(response);
}

function safeCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^E[A-Z]{2,20}$/.test(code) ? code : 'UNKNOWN';
}

export function smtpSender(config: MailConfig, totalMs = TOTAL_MS): EmailSender {
  const { host, port, from, login } = config;
  const domain = from.slice(from.indexOf('@') + 1);
  const transport = createTransport({
    host,
    port,
    secure: login !== null && port === 465,
    requireTLS: login !== null,
    ignoreTLS: login === null,
    tls: { minVersion: 'TLSv1.2' },
    ...(login ? { auth: { user: login.user, pass: login.password } } : {}),
    connectionTimeout: STEP_MS,
    greetingTimeout: STEP_MS,
    dnsTimeout: STEP_MS,
    socketTimeout: STEP_MS * 2,
    disableFileAccess: true,
    disableUrlAccess: true,
  });

  return {
    async send(email, id) {
      if (!isPlainAddress(email.to)) throw new JobRefused('BAD_ADDRESS');
      const { subject, text } = renderEmail(email);
      let timer: NodeJS.Timeout | undefined;
      const tooLong = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new MailError('ETIMEDOUT'));
        }, totalMs);
      });
      try {
        await Promise.race([
          transport.sendMail({
            envelope: { from, to: email.to },
            from: { name: PRODUCT_NAME, address: from },
            to: { name: '', address: email.to },
            subject,
            text,
            // The same for every try, so a mail program can drop a second copy.
            messageId: `<${id}@${domain}>`,
            headers: { 'Auto-Submitted': 'auto-generated' },
          }),
          tooLong,
        ]);
      } catch (error) {
        if (error instanceof MailError) throw error;
        if (typeof error === 'object' && error !== null && noSuchMailbox(error)) {
          throw new JobRefused('NO_SUCH_MAILBOX');
        }
        throw new MailError(safeCode(error));
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
