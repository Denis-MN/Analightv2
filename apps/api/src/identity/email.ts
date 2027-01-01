// How the API asks for an email (architecture/21 section 7, architecture/23
// section 4). It never sends one. It writes a sealed row inside the transaction
// that causes the email, so a change that rolls back sends nothing, and the
// worker sends the rest. The words are in apps/worker/src/templates.ts (P0-11).
import { randomUUID } from 'node:crypto';
import {
  IDENTITY_TOPIC,
  queueIdentityEmail,
  queueInvitationEmail,
  type Email,
  type EmailSealer,
  type IdentityEmail,
  type IdentityStore,
  type InvitationEmail,
  type TenantDb,
} from '@labflow/db';

const DAY = 24 * 3600;

/** The page that sends a reset link. It holds no token and names no account. */
export const resetPage = (webUrl: string): string => `${webUrl}/forgot-password`;

/**
 * How long each email is worth sending. Where it holds a link, this is also how
 * long the link lives, so an email never goes out with a dead link in it.
 */
export const EMAIL_TTL_SECONDS: Readonly<Record<Email['kind'], number>> = {
  verify_email: DAY,
  account_exists: DAY,
  reset_password: 30 * 60,
  password_changed: DAY,
  backup_codes_replaced: DAY,
  mfa_moved: DAY,
  mfa_turned_off: DAY,
  signature_changed: DAY,
  payment_details_changed: DAY,
  invoice_footer_changed: DAY,
  lab_admin_lost: DAY,
  patient_limit_reached: DAY,
  provider_email_changed: DAY,
  prices_changed: DAY,
  designated_doctor_asked: DAY,
  designated_doctor_in_use: DAY,
  designated_doctor_changed: DAY,
  approval_settings_changed: DAY,
  daily_money_check: DAY,
  // The code for as long as it works. The link works for two days, but the outbox keeps an
  // email for one at most (0007).
  provider_invoice_link: DAY,
  provider_invoice_code: 10 * 60,
  platform_owner_added: DAY,
  failed_sign_ins: DAY,
  session_reuse: DAY,
  invitation: 3 * DAY,
  confirm_new_email: DAY,
  new_email_taken: DAY,
  email_change_asked: DAY,
  email_changed: DAY,
  email_change_cancelled: DAY,
  email_change_undone: DAY,
};

export interface EmailQueue {
  /** Call it inside withIdentity(), with that transaction's store. */
  identity(store: IdentityStore, email: IdentityEmail): Promise<void>;
  /** The same, from inside withTenant(): a change in a lab that its person must hear about. */
  identityFromLab(db: TenantDb, email: IdentityEmail): Promise<void>;
  /** Call it inside withTenant(), in the transaction that made the invitation. */
  invitation(db: TenantDb, invitationId: string, email: InvitationEmail): Promise<void>;
}

export function emailQueue(sealer: EmailSealer): EmailQueue {
  return {
    async identity(store, email) {
      const id = randomUUID();
      await store.queueEmail({
        id,
        sealed: sealer.seal(id, IDENTITY_TOPIC, email),
        ttlSeconds: EMAIL_TTL_SECONDS[email.kind],
      });
    },
    identityFromLab: (db, email) =>
      queueIdentityEmail(db, sealer, { ttlSeconds: EMAIL_TTL_SECONDS[email.kind], email }),
    invitation: (db, invitationId, email) =>
      queueInvitationEmail(db, sealer, {
        invitationId,
        ttlSeconds: EMAIL_TTL_SECONDS.invitation,
        email,
      }),
  };
}
