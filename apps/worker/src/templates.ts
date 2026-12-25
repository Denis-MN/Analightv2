// The words of every email (P0-11, REQ-CMP-04, D-34, SEC-B-03, SEC-B-20).
//
// Plain text only. With no HTML there is nothing to escape, no picture that
// tracks a reader, and the link you see is the link you open.
//
// Fixed text. The only words that come from a person are the lab's and the
// inviter's name, in the invitation. They never reach a header, and quiet()
// stops a mail program from turning them into a link. No patient data, ever.
import { ROLE_LABELS } from '@labflow/contracts';
import type { Email } from '@labflow/db/worker';

/** Changes in one place when the platform gets its name (D-90). */
export const PRODUCT_NAME = 'LabFlow';

export interface Message {
  readonly subject: string;
  readonly text: string;
}

const MAX_NAME = 120;

/** One line of plain words: no hidden characters, and nothing that looks like a link. */
export function quiet(value: string): string {
  const line = value
    .normalize('NFKC')
    .replace(/[\p{C}\p{Z}\s]+/gu, ' ')
    .replace(/:(?=\/)/g, ': ')
    .replace(/([.。])(?=\S)/g, '$1 ')
    .replace(/\s*@\s*/g, ' at ')
    .trim();
  const letters = Array.from(line);
  return letters.length > MAX_NAME ? `${letters.slice(0, MAX_NAME).join('')}...` : line;
}

const rolesLine = (roles: readonly string[]): string => {
  const labels: Readonly<Record<string, string>> = ROLE_LABELS;
  const names = roles.flatMap((r) => (Object.hasOwn(labels, r) ? [labels[r]] : []));
  return names.length === 0
    ? ''
    : `${names.length === 1 ? 'Your role' : 'Your roles'}: ${names.join(', ')}.`;
};

const clock = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Africa/Nairobi',
});
const when = (at: string): string => `When: ${clock.format(new Date(at))} (East Africa Time)`;

const NOT_YOU = `If this wasn't you, open ${PRODUCT_NAME}, choose "Forgot password" and set a new one now.`;

function words(email: Email): { subject: string; body: string[] } {
  switch (email.kind) {
    case 'verify_email':
      return {
        subject: 'Confirm your email address',
        body: [
          `Confirm this address to finish setting up your ${PRODUCT_NAME} account:`,
          email.link,
          'The link works once and lasts 24 hours.',
          "If you didn't sign up, you can ignore this email.",
        ],
      };
    case 'account_exists':
      return {
        subject: `You already have a ${PRODUCT_NAME} account`,
        body: [
          `Someone tried to sign up to ${PRODUCT_NAME} with this address. It already has an account, so nothing has changed.`,
          'Sign in here:',
          email.signInLink,
          'Forgot your password? Set a new one here:',
          email.resetLink,
          "If you didn't try to sign up, you can ignore this email.",
        ],
      };
    case 'reset_password':
      return {
        subject: 'Reset your password',
        body: [
          `Choose a new password for your ${PRODUCT_NAME} account:`,
          email.link,
          'The link works once and lasts 30 minutes.',
          "If you didn't ask for this, you can ignore this email. Your password stays the same.",
        ],
      };
    case 'password_changed':
      return {
        subject: 'Your password was changed',
        body: [
          `The password of your ${PRODUCT_NAME} account was just changed.`,
          when(email.at),
          NOT_YOU,
        ],
      };
    case 'failed_sign_ins':
      return {
        subject: 'Failed attempts to sign in',
        body: [
          `Someone tried to sign in to your ${PRODUCT_NAME} account several times with a wrong password. None of those attempts worked.`,
          when(email.at),
          "If it was you, there is nothing to do. If it wasn't, make sure your password is one you use nowhere else.",
          'Forgot your password? Set a new one here:',
          email.resetLink,
        ],
      };
    case 'session_reuse':
      return {
        subject: 'We signed you out to be safe',
        body: [
          `Someone used an old sign-in to your ${PRODUCT_NAME} account. That can mean it was copied, so we signed you out.`,
          'To be safe, set a new password:',
          email.resetLink,
        ],
      };
    case 'invitation':
      return {
        subject: `You're invited to join a lab on ${PRODUCT_NAME}`,
        body: [
          `${quiet(email.inviterName)} invited you to join ${quiet(email.labName)}.`,
          rolesLine(email.roles),
          `If you're new to ${PRODUCT_NAME}, you'll set a password and confirm this address.`,
          'Accept the invitation here:',
          email.link,
          'The link lasts 72 hours and only works for this email address.',
          "If you don't know this person or lab, ignore this email.",
        ],
      };
  }
}

export function renderEmail(email: Email): Message {
  const { subject, body } = words(email);
  const parts = [
    'Hello,',
    ...body.filter((part) => part !== ''),
    `${PRODUCT_NAME}, built by Analight\nThis is an automatic email. Nobody reads replies to it.`,
  ];
  return { subject, text: `${parts.join('\n\n')}\n` };
}
