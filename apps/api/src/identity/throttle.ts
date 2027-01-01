// Login protection and identity rate limits (REQ-ACC-14, SEC-B-08,
// architecture/21 section 5, security/15 C2).
//
// Counts live in Postgres (identity.throttle), shared by every API instance.
// Keys are HMACs of what they count, never a raw email or IP. No hard lockout:
// an account gets a captcha and growing delays, an IP only a high ceiling.
import type { ThrottlePolicy } from '@labflow/db';
import { normaliseEmail, type IdentityKeys } from './secrets.js';

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Failed sign-ins and unlocks for one account. */
export const ACCOUNT_LOGIN: ThrottlePolicy = {
  windowSeconds: DAY,
  free: 3,
  baseDelaySeconds: 30,
  maxDelaySeconds: 15 * MINUTE,
  notifyAt: 10,
};
/** The captcha appears once an account has this many failures. */
export const CAPTCHA_AFTER = 3;

/** Every sign-in attempt from one address: a ceiling for spraying, set high. */
export const IP_LOGIN: ThrottlePolicy = {
  windowSeconds: 10 * MINUTE,
  free: 100,
  baseDelaySeconds: 10 * MINUTE,
  maxDelaySeconds: 10 * MINUTE,
  notifyAt: 0,
};

/** Wrong MFA codes for one account, across sessions. Cleared by a right code. */
export const ACCOUNT_MFA: ThrottlePolicy = {
  windowSeconds: DAY,
  free: 5,
  baseDelaySeconds: 30,
  maxDelaySeconds: 15 * MINUTE,
  notifyAt: 10,
};
/** Wrong codes in one session before it is revoked. */
export const SESSION_MFA_MAX = 5;
/** Wrong unlock passwords in one session before it is revoked (security/15 answer 5). */
export const SESSION_UNLOCK_MAX = 5;

/** Reset requests per account: 5 an hour, captcha from the 2nd (doc 04 section 2.3). */
export const ACCOUNT_FORGOT: ThrottlePolicy = {
  windowSeconds: HOUR,
  free: 5,
  baseDelaySeconds: HOUR,
  maxDelaySeconds: HOUR,
  notifyAt: 0,
};
export const FORGOT_CAPTCHA_AFTER = 1;

/** Email changes asked for by one person: each one sends two emails (P1-01a). */
export const ACCOUNT_EMAIL_CHANGE: ThrottlePolicy = {
  windowSeconds: HOUR,
  free: 5,
  baseDelaySeconds: HOUR,
  maxDelaySeconds: HOUR,
  notifyAt: 0,
};

/** Registrations and reset requests per address. */
export const IP_SIGNUP: ThrottlePolicy = {
  windowSeconds: HOUR,
  free: 20,
  baseDelaySeconds: HOUR,
  maxDelaySeconds: HOUR,
  notifyAt: 0,
};

/** Public report checks per address: a waiting room can share one (REQ-REP-06). */
export const IP_REPORT_CHECK: ThrottlePolicy = {
  windowSeconds: 600,
  free: 60,
  baseDelaySeconds: 60,
  maxDelaySeconds: 600,
  notifyAt: 0,
};

/** The page of a provider's invoice, every press of it (architecture/25, limits). */
export const IP_INVOICE_LINK: ThrottlePolicy = {
  windowSeconds: MINUTE,
  free: 10,
  baseDelaySeconds: MINUTE,
  maxDelaySeconds: MINUTE,
  notifyAt: 0,
};

export interface ThrottleKeys {
  accountLogin(email: string): string;
  ipLogin(ip: string): string;
  accountMfa(userId: string): string;
  accountForgot(email: string): string;
  accountEmailChange(userId: string): string;
  ipSignup(ip: string): string;
  ipReportCheck(ip: string): string;
  ipInvoiceLink(ip: string): string;
}

export function throttleKeys(keys: IdentityKeys): ThrottleKeys {
  const k = (scope: string, value: string): string => keys.mac('throttle', `${scope}\n${value}`);
  return {
    accountLogin: (email) => k('login-account', normaliseEmail(email)),
    ipLogin: (ip) => k('login-ip', ip),
    accountMfa: (userId) => k('mfa-account', userId),
    accountForgot: (email) => k('forgot-account', normaliseEmail(email)),
    accountEmailChange: (userId) => k('email-change-account', userId),
    ipSignup: (ip) => k('signup-ip', ip),
    ipReportCheck: (ip) => k('report-check-ip', ip),
    ipInvoiceLink: (ip) => k('invoice-link-ip', ip),
  };
}

/** Whole seconds until notBefore, at least 1, or 0 when there is no delay. */
export function retryAfterSeconds(notBefore: Date | null, now: Date): number {
  if (!notBefore) return 0;
  const ms = notBefore.getTime() - now.getTime();
  return ms > 0 ? Math.ceil(ms / 1000) : 0;
}
