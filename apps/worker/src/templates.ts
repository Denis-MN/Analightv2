// The words of every email (P0-11, REQ-CMP-04, D-34, SEC-B-03, SEC-B-20).
//
// Plain text only. With no HTML there is nothing to escape, no picture that
// tracks a reader, and the link you see is the link you open.
//
// Fixed text. The only words that come from a person are names of labs and
// people. They never reach a header, and quiet() stops a mail program from
// turning them into a link. No patient data, ever.
import { PATIENTS_SHOWN_PER_HOUR, PRODUCT_NAME, ROLE_LABELS } from '@labflow/contracts';
import type { Email } from '@labflow/db/worker';

type PaymentChange = Extract<Email, { kind: 'payment_details_changed' }>['changes'][number];
type WayToPay = NonNullable<PaymentChange['now']>;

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

/** As the settings page calls them (W-36). */
const MODES = {
  single: 'One approval',
  two_step: 'Two-step',
  none: 'No separate approval',
} as const;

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
    case 'backup_codes_replaced':
      return {
        subject: 'You have new backup codes',
        body: [
          `New backup codes were just made for your ${PRODUCT_NAME} account. The old ones no longer work.`,
          when(email.at),
          NOT_YOU,
        ],
      };
    case 'mfa_moved':
      return {
        subject: 'Two-step sign in moved to a new phone',
        body: [
          `Codes for your ${PRODUCT_NAME} account now come from a different authenticator app. The old one and your old backup codes no longer work.`,
          when(email.at),
          `If this wasn't you, set a new password now, then contact ${PRODUCT_NAME} support:`,
          email.resetLink,
        ],
      };
    case 'mfa_turned_off':
      return {
        subject: 'Two-step sign in is off',
        body: [
          `Two-step sign in was turned off for your ${PRODUCT_NAME} account. Only your password protects it now.`,
          when(email.at),
          "If this wasn't you, set a new password now, then turn two-step sign in on again:",
          email.resetLink,
        ],
      };
    case 'signature_changed':
      return {
        subject: `Your signature was ${email.change}`,
        body: [
          `Your signature in ${quiet(email.labName)} was just ${email.change}.`,
          when(email.at),
          NOT_YOU,
        ],
      };
    case 'payment_details_changed':
      return {
        subject: "Your lab's payment details were changed",
        body: [
          `${quiet(email.changedBy)} changed how patients pay ${quiet(email.labName)}. New invoices show the new details.`,
          ...email.changes.map(wayChanged),
          when(email.at),
          'Every Lab Admin gets this email. If you did not expect the change, open Lab settings, then Payments, and check the full numbers now.',
          "If they are wrong, correct them and talk to the person named above. If that person didn't make the change, they should set a new password at once.",
        ],
      };
    case 'invoice_footer_changed':
      return {
        subject: "Your lab's invoice footer was changed",
        body: [
          `${quiet(email.changedBy)} changed the text at the bottom of ${quiet(email.labName)}'s invoices. New invoices show the new text.`,
          when(email.at),
          'Every Lab Admin gets this email. If you did not expect the change, open Lab settings, then Branding, and read the invoice footer now. Look for payment details that are not yours.',
          "If it is wrong, correct it and talk to the person named above. If that person didn't make the change, they should set a new password at once.",
        ],
      };
    case 'daily_money_check': {
      const day = dayWords(email.day);
      const sum = (name: string, { count, total }: { count: number; total: string }) =>
        `* ${name}: ${count.toLocaleString('en-GB')}, KES ${Number(total).toLocaleString('en-GB', { minimumFractionDigits: 2 })}`;
      return {
        subject: `Your lab's voids, write offs and cancellations on ${day}`,
        body: [
          [
            `On ${day} at ${quiet(email.labName)}:`,
            sum('Voided payments', email.voided),
            sum('Written off', email.writtenOff),
            sum('Cancelled orders', email.cancelledOrders),
          ].join('\n'),
          `See who did them: ${email.link}`,
          "You get this because you're a Lab Admin. It comes only after days with any.",
          `${PRODUCT_NAME} never asks for a password or payment by email.`,
        ],
      };
    }
    case 'patient_limit_reached': {
      const who = quiet(email.person);
      return {
        subject: 'Someone in your lab looked through a lot of patients',
        body: [
          `${who} looked through ${PATIENTS_SHOWN_PER_HOUR.toLocaleString('en-GB')} patients in ${quiet(email.labName)} within an hour. Searching patients and opening past bookings is now paused for them. It opens again within the hour.`,
          when(email.at),
          'Every Lab Admin gets this email, at most once a day for each person. Everyday work does not need this many, so ask them what they were doing.',
          "If it wasn't them, they should set a new password at once. If you are not sure, open Staff and suspend them until you know.",
        ],
      };
    }
    case 'provider_email_changed':
      return {
        subject: "A provider's billing email was changed",
        body: [
          `${quiet(email.changedBy)} changed where ${quiet(email.labName)} sends invoices and statements for ${quiet(email.providerName)}.`,
          `It was: ${email.from ?? 'no address'}\nIt is now: ${email.now ?? 'no address'}`,
          when(email.at),
          'Links to invoices sent to the old address have stopped working.',
          'Every Lab Admin and Finance Officer gets this email. If you did not expect the change, open Providers and check the billing email now.',
          "If it is wrong, correct it and talk to the person named above. If that person didn't make the change, they should set a new password at once.",
        ],
      };
    case 'provider_invoice_link': {
      const [from, to] = email.period;
      const days = from === to ? dayWords(from) : `${dayWords(from)} to ${dayWords(to)}`;
      return {
        subject: `Invoice ${email.invoiceNumber}`,
        body: [
          `${quiet(email.labName)} has sent you invoice ${email.invoiceNumber} for ${quiet(email.providerName)}, ${days}.`,
          `Open it here:\n${email.link}`,
          `The link works until ${clock.format(new Date(email.until))} (East Africa Time). You'll get a 6 digit code to this address to open it.`,
          `${PRODUCT_NAME} never asks for a password or payment by email. If you weren't expecting this, ignore it.`,
        ],
      };
    }
    case 'provider_invoice_code':
      return {
        subject: `Your code for invoice ${email.invoiceNumber}`,
        body: [
          `Your code is ${email.code}`,
          `Enter it on the page where you asked for it. It works for 10 minutes.`,
          `${PRODUCT_NAME} never asks for a password or payment by email. If you didn't ask for a code, ignore this.`,
        ],
      };
    case 'prices_changed': {
      const [by, lab, { item }] = [quiet(email.changedBy), quiet(email.labName), email];
      const n = email.prices.toLocaleString('en-GB');
      const what = email.prices === 1 ? '1 price' : `${n} prices`;
      return {
        subject: "Prices in your lab's catalogue were changed",
        body: [
          item
            ? `${by} changed the price of ${quiet(item.name)} (${quiet(item.code)}) in ${lab}'s catalogue.`
            : `${by} changed ${what} in ${lab}'s catalogue by importing a file.`,
          when(email.at),
          ...(item
            ? [
                "If this person changes more prices one by one in the next hour, you won't get another email. Those changes are in the activity log.",
              ]
            : []),
          'Every Lab Admin gets this email. If you did not expect the change, open Catalogue and check the prices now.',
          "If something is wrong, correct it and talk to the person named above. If that person didn't make the change, they should set a new password at once.",
        ],
      };
    }
    case 'lab_admin_lost': {
      const [who, by, lab] = [quiet(email.adminName), quiet(email.changedBy), quiet(email.labName)];
      const happened = {
        suspended: `${by} suspended ${who}, a Lab Admin of ${lab}.`,
        removed: `${by} removed ${who}, a Lab Admin, from ${lab}.`,
        demoted: `${by} took the Lab Admin role away from ${who} in ${lab}.`,
        left: `${who}, a Lab Admin of ${lab}, left the lab.`,
      }[email.change];
      return {
        subject: 'A Lab Admin of your lab lost access',
        body: [
          happened,
          when(email.at),
          'Every Lab Admin gets this email, and so does the person it is about.',
          email.change === 'left'
            ? `If you did not expect this, ask ${who}. If they didn't leave, they should set a new password at once, and you should open Staff and Lab settings and check what else changed.`
            : "If you did not expect this, talk to the person who did it. If you are still a Lab Admin, open Staff and Lab settings and check what else changed. If that person didn't make the change, they should set a new password at once.",
        ],
      };
    }
    case 'designated_doctor_asked': {
      const lab = quiet(email.labName);
      return {
        subject: email.reminder
          ? 'Reminder: a lab asks you to be its designated Doctor'
          : 'A lab asks you to be its designated Doctor',
        body: [
          `${quiet(email.askedBy)} asks you to be the designated Doctor of ${lab}.`,
          "If you accept, the lab can let its Technicians release results without a separate approval. Reports then carry your name, title, registration number and signature, and you are responsible for them, also for the ones you haven't seen.",
          'Only you can accept, and you can withdraw at any time. Sign in to read more and to answer:',
          email.link,
          'If you do nothing, nothing changes.',
        ],
      };
    }
    case 'designated_doctor_in_use':
      return {
        subject: 'Reports now carry your name and signature',
        body: [
          `${quiet(email.changedBy)} changed how ${quiet(email.labName)} approves results. From now on its Technicians release them without a separate approval, and reports carry your name and signature as the designated Doctor.`,
          when(email.at),
          'You accepted this responsibility. You can withdraw at any time, and it takes effect at once:',
          email.link,
        ],
      };
    case 'designated_doctor_changed': {
      const [who, lab] = [quiet(email.doctorName), quiet(email.labName)];
      const happened = {
        opted_in: `${who} accepted to be the designated Doctor of ${lab}.`,
        declined: `${who} chose not to be the designated Doctor of ${lab}.`,
        withdrew: `${who} withdrew as the designated Doctor of ${lab}.`,
        lost: `${who} is no longer a Doctor in ${lab}, so they can't be its designated Doctor.`,
      }[email.change];
      return {
        subject:
          email.change === 'opted_in'
            ? 'Your designated Doctor accepted'
            : 'Your lab has no designated Doctor now',
        body: [
          happened,
          when(email.at),
          ...(email.fellBack
            ? [
                'Your lab is back on One approval. Results that were not released yet, and new ones, wait for an approval. Reports that are out stay as they are.',
              ]
            : []),
          email.change === 'opted_in'
            ? 'You can now choose "No separate approval" in Lab settings, then Result approval. Nothing changes until you do.'
            : 'To use "No separate approval", choose a designated Doctor in Lab settings, then Result approval.',
          'Every Lab Admin gets this email.',
        ],
      };
    }
    case 'approval_settings_changed': {
      const rule = (on: boolean): string => (on ? 'on' : 'off');
      const days = (n: number): string => `${String(n)} ${n === 1 ? 'day' : 'days'}`;
      return {
        subject: 'How your lab approves results was changed',
        body: [
          `${quiet(email.changedBy)} changed the Result approval settings of ${quiet(email.labName)}.`,
          when(email.at),
          ...(email.mode
            ? [`Approval steps: ${MODES[email.mode[0]]} before, ${MODES[email.mode[1]]} now.`]
            : []),
          ...(email.twoPeople
            ? [
                `The person who entered a result can't approve it: ${rule(email.twoPeople[0])} before, ${rule(email.twoPeople[1])} now.`,
              ]
            : []),
          ...(email.amendmentDays
            ? [
                `Time to amend a released result: ${days(email.amendmentDays[0])} before, ${days(email.amendmentDays[1])} now.`,
              ]
            : []),
          "If you did not expect this, talk to the person who did it. A Lab Admin can change it back in Lab settings, then Result approval. If that person didn't make the change, they should set a new password at once.",
        ],
      };
    }
    case 'platform_owner_added':
      return {
        subject: `You are now a platform owner of ${PRODUCT_NAME}`,
        body: [
          `You are one of the first two platform owners of ${PRODUCT_NAME}. An account was made for this address.`,
          'Set your password here. Type this email address and we send you a link:',
          email.resetLink,
          'Turn on two-step sign in as soon as you are in. The platform tools will need it.',
          "If you didn't expect this, don't set a password, and tell the person who runs the platform.",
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
    case 'confirm_new_email':
      return {
        subject: 'Confirm your new email address',
        body: [
          `You asked to use this address for your ${PRODUCT_NAME} account. Open this link and sign in to confirm it:`,
          email.link,
          'The link works once and lasts 24 hours. Until then, your account keeps its old address.',
          "If you didn't ask for this, ignore this email and don't open the link.",
        ],
      };
    case 'new_email_taken':
      return {
        subject: 'This address is already in use',
        body: [
          `Someone asked to use this address for their ${PRODUCT_NAME} account. It can't be used, because it already belongs to an account, or did until a few days ago.`,
          'Nothing has changed, and there is nothing you need to do.',
        ],
      };
    case 'email_change_asked':
      return {
        subject: 'Your email address is about to change',
        body: [
          `Someone signed in to your ${PRODUCT_NAME} account asked to move it to a different email address.`,
          when(email.at),
          'If it was you, there is nothing to do here. Look for our email at the new address.',
          "If it wasn't you, stop it here:",
          email.cancelLink,
          'The link works for 7 days, even after the address has changed. It keeps this address on your account and signs out every device.',
        ],
      };
    case 'email_changed':
      return {
        subject: 'Your email address was changed',
        body: [
          `Your ${PRODUCT_NAME} account now uses a different email address. Sign in with the new one from now on.`,
          when(email.at),
          `If this wasn't you, use the link in our earlier email, "Your email address is about to change". It works for 7 days from when that email was sent.`,
        ],
      };
    case 'email_change_cancelled':
      return {
        subject: 'Your email address stays the same',
        body: [
          `The change of email address on your ${PRODUCT_NAME} account was cancelled. Your account uses this address, and every device was signed out.`,
          'Your old password no longer works, because whoever asked for the change knew it. Set a new one here:',
          email.resetLink,
        ],
      };
    case 'email_change_undone':
      return {
        subject: 'The change to this address was cancelled',
        body: [
          `Someone asked to use this address for a ${PRODUCT_NAME} account. That was cancelled from the account's own address, so the account doesn't use this one.`,
          "You don't need to do anything.",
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

const ending = (ends: string): string =>
  ends === '' ? '(a short number)' : `ending ${quiet(ends)}`;
const WAY = { paybill: 'Paybill', till: 'Till', bank: 'account' };
function wayText(way: WayToPay | null): string {
  if (way === null) return 'none';
  const { account } = way;
  const typed =
    account === null
      ? ''
      : account === 'invoice_number'
        ? ', account: the invoice number'
        : account === 'patient_id'
          ? ', account: the patient ID'
          : `, account ${ending(account.ends)}`;
  return `${WAY[way.kind]} ${ending(way.ends)}${typed}`;
}
/** Two numbers can end the same, so then it says that they still differ (SEC-C-83). */
function wayChanged({ what, before, now }: PaymentChange): string {
  const [was, is] = [wayText(before), wayText(now)];
  const alike = was === is ? ' They look the same here, but the details are different.' : '';
  return `${what === 'mpesa' ? 'M-Pesa' : 'Bank'} before: ${was}. Now: ${is}.${alike}`;
}

/** "1 Jan 2027". A day has no time zone. */
const dayWords = (day: string): string =>
  new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'UTC' }).format(
    new Date(`${day}T00:00:00Z`),
  );

export function renderEmail(email: Email): Message {
  const { subject, body } = words(email);
  const parts = [
    'Hello,',
    ...body.filter((part) => part !== ''),
    `${PRODUCT_NAME}, built by Analight\nThis is an automatic email. Nobody reads replies to it.`,
  ];
  return { subject, text: `${parts.join('\n\n')}\n` };
}
