// Identity routes (P0-07, architecture/21, doc 06 section 3, security/15).
// REQ-ACC-12 to ACC-15, ACC-18, ACC-21.
//
// Every body is strict and every response is a strict object, so nothing the
// contract doesn't name goes in or out. Tokens from email links arrive in a
// POST body, never in a URL (SEC-B-06).
import { z } from 'zod';
import { defineRoute } from './routes.js';
import { personName, personPhone } from './text.js';

const email = z.email().max(254);
/** The rule itself (length, bytes, breached) is checked by the API. This is only a ceiling. */
const password = z.string().min(1).max(256);
const linkToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const captcha = z.string().min(1).max(4096);
const totpCode = z.string().min(6).max(16);
const backupCode = z.string().min(10).max(32);

/** Where the browser goes next after a sign-in step. */
const SignInStep = z.strictObject({
  next: z.enum(['mfa', 'done']),
  /** The CSRF token bound to the new session. Send it as X-CSRF-Token from now on. */
  csrfToken: z.string(),
});

const Accepted = z.strictObject({ status: z.literal('check_email') });

export const captchaChallenge = defineRoute({
  id: 'captchaChallenge',
  method: 'GET',
  path: '/auth/captcha',
  summary: 'A signed proof-of-work challenge (ALTCHA). Valid for 5 minutes, accepted once.',
  access: { kind: 'public' },
  response: z.strictObject({
    // Signed by the server, so it must reach the browser exactly as made.
    // Strict: a new field from the library fails the tests, not the client.
    parameters: z.strictObject({
      algorithm: z.string(),
      nonce: z.string(),
      salt: z.string(),
      cost: z.number(),
      keyLength: z.number(),
      keyPrefix: z.string(),
      keySignature: z.string().optional(),
      expiresAt: z.number(),
    }),
    signature: z.string().optional(),
  }),
});

export const register = defineRoute({
  id: 'register',
  method: 'POST',
  path: '/auth/register',
  summary:
    'Creates an account and emails a verification link. Always answers "check your email", account or not (SEC-B-32).',
  access: { kind: 'public' },
  body: z.strictObject({
    fullName: personName,
    email,
    password,
    phone: personPhone.optional(),
    captcha,
  }),
  status: 202,
  response: Accepted,
});

export const verifyEmail = defineRoute({
  id: 'verifyEmail',
  method: 'POST',
  path: '/auth/verify-email',
  summary:
    'Spends a verification link token. It never signs anyone in: the link may have come from someone else (SEC-C-50).',
  access: { kind: 'public' },
  body: z.strictObject({ token: linkToken }),
  response: z.strictObject({ status: z.literal('confirmed') }),
});

export const login = defineRoute({
  id: 'login',
  method: 'POST',
  path: '/auth/login',
  summary:
    'Checks email and password. With MFA on, the session waits for a code (next: mfa). Captcha after 3 failures.',
  access: { kind: 'public' },
  body: z.strictObject({
    email,
    password,
    sharedComputer: z.boolean().default(false),
    captcha: captcha.optional(),
  }),
  response: SignInStep,
});

const CodeBody = z.strictObject({ code: totpCode.optional(), backupCode: backupCode.optional() });

export const mfaVerify = defineRoute({
  id: 'mfaVerify',
  method: 'POST',
  path: '/auth/mfa/verify',
  summary: 'The second sign-in step: an authenticator code or a backup code.',
  access: { kind: 'user' },
  allowStates: ['mfa_pending'],
  body: CodeBody,
  response: SignInStep.extend({ codesLeft: z.number().int() }),
});

export const stepUp = defineRoute({
  id: 'stepUp',
  method: 'POST',
  path: '/auth/step-up',
  summary: 'A fresh code for a high-risk action. Valid for 15 minutes (REQ-ACC-16).',
  access: { kind: 'user' },
  body: CodeBody,
  response: z.strictObject({ codesLeft: z.number().int() }),
});

export const mfaEnroll = defineRoute({
  id: 'mfaEnroll',
  method: 'POST',
  path: '/auth/mfa/enroll',
  summary: 'Starts two-step sign in: a new secret as a QR image and a key to type.',
  access: { kind: 'user' },
  response: z.strictObject({
    /** A data: URL for an <img>. Never insert it as markup. */
    qrImage: z.string(),
    key: z.string(),
  }),
});

export const mfaActivate = defineRoute({
  id: 'mfaActivate',
  method: 'POST',
  path: '/auth/mfa/activate',
  summary: 'Turns two-step sign in on with a first code. Returns 8 backup codes, shown once.',
  access: { kind: 'user' },
  body: z.strictObject({ code: totpCode }),
  response: z.strictObject({ backupCodes: z.array(z.string()).length(8) }),
});

export const lock = defineRoute({
  id: 'lock',
  method: 'POST',
  path: '/auth/lock',
  summary: 'Locks this screen now (S-06). The lab is kept; unlocking needs the password.',
  access: { kind: 'user' },
  status: 204,
  response: z.null(),
});

export const unlock = defineRoute({
  id: 'unlock',
  method: 'POST',
  path: '/auth/unlock',
  summary: 'Unlocks with the same person’s password. 5 wrong passwords end the session.',
  access: { kind: 'user' },
  allowStates: ['locked'],
  body: z.strictObject({ password }),
  status: 204,
  response: z.null(),
});

export const logout = defineRoute({
  id: 'logout',
  method: 'POST',
  path: '/auth/logout',
  summary: 'Ends this session.',
  access: { kind: 'user' },
  allowStates: ['mfa_pending', 'locked'],
  status: 204,
  response: z.null(),
});

export const logoutEverywhere = defineRoute({
  id: 'logoutEverywhere',
  method: 'POST',
  path: '/auth/logout-everywhere',
  summary: 'Ends every session of this person, this one included.',
  access: { kind: 'user' },
  status: 204,
  response: z.null(),
});

export const logoutOthers = defineRoute({
  id: 'logoutOthers',
  method: 'POST',
  path: '/auth/logout-others',
  summary: 'Ends every other session of this person. This one stays.',
  access: { kind: 'user' },
  status: 204,
  response: z.null(),
});

export const forgotPassword = defineRoute({
  id: 'forgotPassword',
  method: 'POST',
  path: '/auth/forgot-password',
  summary:
    'Emails a reset link (30 minutes, single use). Always the same answer. Captcha from the 2nd request in an hour.',
  access: { kind: 'public' },
  body: z.strictObject({ email, captcha: captcha.optional() }),
  status: 202,
  response: Accepted,
});

export const resetPassword = defineRoute({
  id: 'resetPassword',
  method: 'POST',
  path: '/auth/reset-password',
  summary: 'Sets a new password with a reset link token. Ends every session.',
  access: { kind: 'public' },
  body: z.strictObject({ token: linkToken, password }),
  status: 204,
  response: z.null(),
});

export const me = defineRoute({
  id: 'me',
  method: 'GET',
  path: '/me',
  summary:
    'The signed-in person and this session. Also answers while locked or waiting for a code.',
  access: { kind: 'user' },
  allowStates: ['mfa_pending', 'locked'],
  response: z.strictObject({
    user: z.strictObject({
      id: z.uuid(),
      email: z.string(),
      fullName: z.string(),
      phone: z.string().nullable(),
      mfaEnabled: z.boolean(),
      mfaEnabledAt: z.iso.datetime().nullable(),
      emailVerified: z.boolean(),
      backupCodesLeft: z.number().int(),
    }),
    session: z.strictObject({
      state: z.enum(['mfa_pending', 'active', 'locked']),
      mfaFresh: z.boolean(),
      sharedComputer: z.boolean(),
      /** The screen locks after this many minutes without activity (REQ-ACC-18). */
      idleMinutes: z.number().int(),
      expiresAt: z.iso.datetime(),
    }),
  }),
});

export const updateMe = defineRoute({
  id: 'updateMe',
  method: 'PATCH',
  path: '/me',
  summary:
    'Changes your own name or phone, in every lab. Left out: unchanged. A null phone takes it off (REQ-ACC-19).',
  access: { kind: 'user' },
  body: z
    .strictObject({ fullName: personName.optional(), phone: personPhone.nullable().optional() })
    .refine((b) => b.fullName !== undefined || b.phone !== undefined, 'nothing to change'),
  response: z.strictObject({ fullName: z.string(), phone: z.string().nullable() }),
});

export const newBackupCodes = defineRoute({
  id: 'newBackupCodes',
  method: 'POST',
  path: '/me/backup-codes',
  summary:
    'Eight new backup codes, shown once. The old ones stop at once. Needs a fresh code (REQ-ACC-16, ACC-17).',
  access: { kind: 'user' },
  response: z.strictObject({ backupCodes: z.array(z.string()) }),
});

export const moveMfa = defineRoute({
  id: 'moveMfa',
  method: 'POST',
  path: '/me/mfa/move',
  summary:
    'Starts moving two-step sign in to a new phone. The old one works until the move is confirmed, within 15 minutes. Needs a fresh code (REQ-ACC-16, ACC-17).',
  access: { kind: 'user' },
  response: z.strictObject({
    /** A data: URL for an <img>. Never insert it as markup. */
    qrImage: z.string(),
    key: z.string(),
  }),
});

export const confirmMoveMfa = defineRoute({
  id: 'confirmMoveMfa',
  method: 'POST',
  path: '/me/mfa/move/confirm',
  summary:
    'Finishes the move with a code from the new phone. The old phone and old backup codes stop, and every other session ends.',
  access: { kind: 'user' },
  body: z.strictObject({ code: totpCode }),
  response: z.strictObject({ backupCodes: z.array(z.string()).length(8) }),
});

export const turnOffMfa = defineRoute({
  id: 'turnOffMfa',
  method: 'POST',
  path: '/me/mfa/turn-off',
  summary:
    'Turns two-step sign in off. Needs a fresh code and the password, which must be long enough to stand alone. Refused for roles that need it (REQ-ACC-12, ACC-15).',
  access: { kind: 'user' },
  body: z.strictObject({ currentPassword: password }),
  status: 204,
  response: z.null(),
});

export const mySessions = defineRoute({
  id: 'mySessions',
  method: 'GET',
  path: '/me/sessions',
  summary: 'This person’s signed-in devices. The lab is named only while they belong to it.',
  access: { kind: 'user' },
  response: z.strictObject({
    sessions: z.array(
      z.strictObject({
        id: z.uuid(),
        current: z.boolean(),
        createdAt: z.iso.datetime(),
        lastActiveAt: z.iso.datetime(),
        sharedComputer: z.boolean(),
        userAgent: z.string().nullable(),
        lastLab: z.string().nullable(),
      }),
    ),
  }),
});

export const endMySession = defineRoute({
  id: 'endMySession',
  method: 'DELETE',
  path: '/me/sessions/:sessionId',
  summary: 'Signs out one of this person’s own devices.',
  access: { kind: 'user' },
  status: 204,
  response: z.null(),
});

export const changePassword = defineRoute({
  id: 'changePassword',
  method: 'PUT',
  path: '/me/password',
  summary: 'Changes the password. Every other session ends (security/15 C1).',
  access: { kind: 'user' },
  body: z.strictObject({ currentPassword: password, newPassword: password }),
  status: 204,
  response: z.null(),
});

export const requestEmailChange = defineRoute({
  id: 'requestEmailChange',
  method: 'POST',
  path: '/me/email-change',
  summary:
    'Asks to change the email. Needs the password, and a fresh code with MFA on. Always answers "check your email" (SEC-B-32).',
  access: { kind: 'user' },
  body: z.strictObject({ newEmail: email, currentPassword: password }),
  status: 202,
  response: Accepted,
});

export const confirmEmailChange = defineRoute({
  id: 'confirmEmailChange',
  method: 'POST',
  path: '/me/email-change/confirm',
  summary:
    'Makes the change with the link sent to the new address, signed in as the person who asked. Every other session ends.',
  access: { kind: 'user' },
  body: z.strictObject({ token: linkToken }),
  response: z.strictObject({ status: z.literal('changed') }),
});

export const cancelEmailChange = defineRoute({
  id: 'cancelEmailChange',
  method: 'POST',
  path: '/auth/cancel-email-change',
  summary:
    'Keeps or puts back the old address with the link sent to it (7 days). Ends every session. It never signs anyone in.',
  access: { kind: 'public' },
  body: z.strictObject({ token: linkToken }),
  response: z.strictObject({ status: z.literal('cancelled') }),
});

export const AUTH_ROUTES = [
  captchaChallenge,
  register,
  verifyEmail,
  login,
  mfaVerify,
  stepUp,
  mfaEnroll,
  mfaActivate,
  lock,
  unlock,
  logout,
  logoutEverywhere,
  logoutOthers,
  forgotPassword,
  resetPassword,
  me,
  updateMe,
  newBackupCodes,
  moveMfa,
  confirmMoveMfa,
  turnOffMfa,
  mySessions,
  endMySession,
  changePassword,
  requestEmailChange,
  confirmEmailChange,
  cancelEmailChange,
] as const;
