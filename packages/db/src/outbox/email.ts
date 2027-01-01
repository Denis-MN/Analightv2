// The emails Laki Health sends, and how their details are sealed in an outbox row
// (P0-10a, architecture/23 section 4, security/21 Q4, REQ-CMP-04).
//
// No patient data in any email (D-34). Links hold one-time tokens after "#", so
// a token never reaches a server log. The database must not keep them readable:
// the API seals each email with AES-256-GCM before it writes the row. The row id
// and topic are bound in, so a sealed value moved to another row won't open.
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

type ApprovalMode = 'single' | 'two_step' | 'none';

/** One way to pay a lab, as an email may say it: the last characters of a number at most. */
export interface WayToPay {
  readonly kind: 'paybill' | 'till' | 'bank';
  readonly ends: string;
  /** Paybill: what the patient types as the account. ends: of a fixed one. */
  readonly account: 'invoice_number' | 'patient_id' | { readonly ends: string } | null;
}

interface MoneySum {
  readonly count: number;
  /** "1500.00" */
  readonly total: string;
}

export type IdentityEmail =
  | { kind: 'verify_email'; to: string; link: string }
  | { kind: 'account_exists'; to: string; signInLink: string; resetLink: string }
  | { kind: 'reset_password'; to: string; link: string }
  /** `at` is when it happened, in ISO 8601. */
  | { kind: 'password_changed'; to: string; at: string }
  /** The old codes stopped (P1-01b). */
  | { kind: 'backup_codes_replaced'; to: string; at: string }
  /** Two-step sign in now uses another phone, or is off (P1-01b). */
  | { kind: 'mfa_moved'; to: string; at: string; resetLink: string }
  | { kind: 'mfa_turned_off'; to: string; at: string; resetLink: string }
  /** Your signature in one lab was added, replaced or removed (SEC-C-63). */
  | {
      kind: 'signature_changed';
      to: string;
      at: string;
      labName: string;
      change: 'added' | 'replaced' | 'removed';
    }
  /** To every Lab Admin: how patients pay the lab was changed (SEC-B-27). */
  | {
      kind: 'payment_details_changed';
      to: string;
      at: string;
      labName: string;
      changedBy: string;
      /** Only what changed. Never a full number (SEC-C-83). */
      changes: readonly {
        readonly what: 'mpesa' | 'bank';
        readonly before: WayToPay | null;
        readonly now: WayToPay | null;
      }[];
    }
  /** To every Lab Admin: the footer can tell patients where to pay (SEC-C-67). */
  | {
      kind: 'invoice_footer_changed';
      to: string;
      at: string;
      labName: string;
      changedBy: string;
    }
  /** To every Lab Admin and the person it happened to (SEC-C-66). */
  | {
      kind: 'lab_admin_lost';
      to: string;
      at: string;
      labName: string;
      adminName: string;
      changedBy: string;
      /** left: by themselves (SEC-C-68). */
      change: 'suspended' | 'removed' | 'demoted' | 'left';
    }
  /** To every Lab Admin: someone was shown the most patients an hour allows (SEC-C-72). */
  | {
      kind: 'patient_limit_reached';
      to: string;
      at: string;
      labName: string;
      person: string;
    }
  /** To every Lab Admin and Finance Officer (security/17 section 4). */
  | {
      kind: 'provider_email_changed';
      to: string;
      at: string;
      labName: string;
      providerName: string;
      changedBy: string;
      /** Provider addresses, before and after. null: none (security/50). */
      from: string | null;
      now: string | null;
    }
  /**
   * To a provider's billing address: an invoice is ready (P1-13e, D-120). Never a patient,
   * a test, a total or how many visits.
   */
  | {
      kind: 'provider_invoice_link';
      to: string;
      labName: string;
      providerName: string;
      invoiceNumber: string;
      /** The first and the last visit, YYYY-MM-DD. */
      period: readonly [string, string];
      link: string;
      until: string;
    }
  /** To the same address: the code that opens it. */
  | { kind: 'provider_invoice_code'; to: string; invoiceNumber: string; code: string }
  /** To every Lab Admin: prices changed by an import, or by someone else (SEC-C-75). */
  | {
      kind: 'prices_changed';
      to: string;
      at: string;
      labName: string;
      changedBy: string;
      /** How many tests and packages have another price now. */
      prices: number;
      /** The one that changed. null: a file was imported. Never an amount. */
      item: { name: string; code: string } | null;
    }
  /** To the Doctor: the lab asks them to be its designated Doctor (REQ-LAB-09). */
  | {
      kind: 'designated_doctor_asked';
      to: string;
      labName: string;
      askedBy: string;
      reminder: boolean;
      link: string;
    }
  /** To the Doctor: results now go out under their name, without their approval. */
  | {
      kind: 'designated_doctor_in_use';
      to: string;
      at: string;
      labName: string;
      changedBy: string;
      link: string;
    }
  /** To every Lab Admin: the opt-in started or ended. */
  | {
      kind: 'designated_doctor_changed';
      to: string;
      at: string;
      labName: string;
      doctorName: string;
      /** lost: suspended, removed, or no longer a Doctor in the lab. */
      change: 'opted_in' | 'declined' | 'withdrew' | 'lost';
      /** The lab released under them, and is back on One approval. */
      fellBack: boolean;
    }
  /** To every Lab Admin, and to the Doctor whose name the lab releases under (SEC-C-80). */
  | {
      kind: 'approval_settings_changed';
      to: string;
      at: string;
      labName: string;
      changedBy: string;
      /** Only what changed: before, then after. */
      mode?: readonly [ApprovalMode, ApprovalMode];
      twoPeople?: readonly [boolean, boolean];
      amendmentDays?: readonly [number, number];
    }
  /**
   * To every active Lab Admin, after a day with any (D-125). Counts and sums only:
   * never a patient, a test, an invoice or who did it.
   */
  | {
      kind: 'daily_money_check';
      to: string;
      labName: string;
      /** YYYY-MM-DD, in the lab. */
      day: string;
      link: string;
      voided: MoneySum;
      writtenOff: MoneySum;
      cancelledOrders: MoneySum;
    }
  /** To each of the first two platform owners (P1-01d). */
  | { kind: 'platform_owner_added'; to: string; resetLink: string }
  | { kind: 'failed_sign_ins'; to: string; at: string; resetLink: string }
  | { kind: 'session_reuse'; to: string; resetLink: string }
  /** To the new address (P1-01a). */
  | { kind: 'confirm_new_email'; to: string; link: string }
  /** To the new address, when it already has an account or is held. */
  | { kind: 'new_email_taken'; to: string }
  /** To the old address: the change was asked for. The link cancels it for 7 days. */
  | { kind: 'email_change_asked'; to: string; at: string; cancelLink: string }
  /** To the old address: the change was made. */
  | { kind: 'email_changed'; to: string; at: string }
  /** To the old address: it is the account's address again. */
  | { kind: 'email_change_cancelled'; to: string; resetLink: string }
  /** To the new address: the change to it was cancelled (SEC-C-60). */
  | { kind: 'email_change_undone'; to: string };

/** P0-08. Lab name, inviter name and roles only. */
export interface InvitationEmail {
  kind: 'invitation';
  to: string;
  link: string;
  labName: string;
  inviterName: string;
  /** Role keys. The worker has the words for them. */
  roles: readonly string[];
}

export type Email = IdentityEmail | InvitationEmail;

export const INVITATION_TOPIC = 'email.invitation';
export const IDENTITY_TOPIC = 'email.identity';

const MIN_SECRET = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** OUTBOX_SECRET, held by the API and the worker and used for nothing else (SEC-C-45). */
function outboxKey(outboxSecret: string): Buffer {
  if (outboxSecret.length < MIN_SECRET) throw new Error('OUTBOX_SECRET is too short');
  return Buffer.from(hkdfSync('sha256', outboxSecret, 'labflow-outbox-v1', 'email', 32));
}

const boundTo = (rowId: string, topic: string): Buffer =>
  Buffer.from(`${rowId.toLowerCase()}|${topic}`, 'utf8');

export interface EmailSealer {
  seal(rowId: string, topic: string, email: Email): string;
}

/** API side. */
export function createEmailSealer(outboxSecret: string): EmailSealer {
  const key = outboxKey(outboxSecret);
  return {
    seal(rowId, topic, email) {
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(boundTo(rowId, topic));
      const body = Buffer.concat([cipher.update(JSON.stringify(email), 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
    },
  };
}

export interface EmailOpener {
  /** null when the value was changed, moved to another row, or sealed with another key. */
  open(rowId: string, topic: string, sealed: string): Email | null;
}

/** Worker side (@labflow/db/worker). */
export function createEmailOpener(outboxSecret: string): EmailOpener {
  const key = outboxKey(outboxSecret);
  return {
    open(rowId, topic, sealed) {
      try {
        const blob = Buffer.from(sealed, 'base64url');
        const decipher = createDecipheriv('aes-256-gcm', key, blob.subarray(0, IV_BYTES), {
          authTagLength: TAG_BYTES,
        });
        decipher.setAAD(boundTo(rowId, topic));
        decipher.setAuthTag(blob.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
        const text = Buffer.concat([
          decipher.update(blob.subarray(IV_BYTES + TAG_BYTES)),
          decipher.final(),
        ]).toString('utf8');
        // Only our own API can make a value that passes the tag check.
        return JSON.parse(text) as Email;
      } catch {
        return null;
      }
    },
  };
}
