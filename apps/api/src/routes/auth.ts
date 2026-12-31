// Identity handlers (P0-07, architecture/21, security/15).
// REQ-ACC-12 to ACC-15, ACC-18, ACC-21, SEC-B-06, SEC-B-08, SEC-B-32.
//
// Database work runs in short withIdentity() transactions, never across a
// call to the login service. A transaction that records a failure commits
// before the error is thrown, so the count isn't rolled back with it.
// Sign in, registration, forgot password, reset and email verification take
// at least minResponseMs, so timing doesn't tell an unknown email from a
// known one (security/15 C3).
import { setTimeout as sleep } from 'node:timers/promises';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  cancelEmailChange,
  captchaChallenge,
  changePassword,
  confirmEmailChange,
  confirmMoveMfa,
  endMySession,
  forgotPassword,
  lock,
  login,
  logout,
  logoutEverywhere,
  logoutOthers,
  me,
  MFA_ROLES,
  mfaActivate,
  mfaEnroll,
  mfaVerify,
  moveMfa,
  mySessions,
  newBackupCodes,
  register,
  requestEmailChange,
  resetPassword,
  stepUp,
  TENANT_STATUSES,
  turnOffMfa,
  unlock,
  updateMe,
  verifyEmail,
  type FieldError,
} from '@labflow/contracts';
import { tenancy, type CheckCodes, type IdentityStore } from '@labflow/db';
import { AppError } from '../http/errors.js';
import { isMfaFresh, labAccess, type Session } from '../http/guards.js';
import type { addRoute, RouteDeps } from '../http/routes.js';
import { clearCsrfCookie } from '../http/security.js';
import type { BreachedPasswords } from '../identity/breached.js';
import type { Captcha } from '../identity/captcha.js';
import { EMAIL_TTL_SECONDS, resetPage, type EmailQueue } from '../identity/email.js';
import { IdentityProviderError, type IdentityProvider } from '../identity/idp.js';
import { checkPasswordRule, type PasswordContext } from '../identity/password-policy.js';
import {
  newRecoveryCodes,
  normaliseRecoveryCode,
  recoveryCodeDigest,
} from '../identity/recovery-codes.js';
import { newToken, normaliseEmail, tokenDigest, type IdentityKeys } from '../identity/secrets.js';
import {
  lifetimeSeconds,
  MFA_PENDING_SECONDS,
  userAgentOf,
  type SessionManager,
} from '../identity/sessions.js';
import {
  ACCOUNT_EMAIL_CHANGE,
  ACCOUNT_FORGOT,
  ACCOUNT_LOGIN,
  ACCOUNT_MFA,
  CAPTCHA_AFTER,
  FORGOT_CAPTCHA_AFTER,
  IP_LOGIN,
  IP_SIGNUP,
  retryAfterSeconds,
  SESSION_MFA_MAX,
  SESSION_UNLOCK_MAX,
  throttleKeys,
} from '../identity/throttle.js';
import { enrolmentQr, groupedSecret, newTotpSecret, verifyTotp } from '../identity/totp.js';

export interface IdentityDeps {
  readonly idp: IdentityProvider;
  readonly keys: IdentityKeys;
  readonly captcha: Captcha;
  readonly breached: BreachedPasswords;
  readonly email: EmailQueue;
  readonly sessions: SessionManager;
  /** The web app's origin, for links in emails. */
  readonly webUrl: string;
  /** The code in a report's QR. Its key is used for nothing else (security/49). */
  readonly checkCodes: CheckCodes;
  /** Sign-in style answers take at least this long (security/15 C3). */
  readonly minResponseMs: number;
}

const VERIFY_TTL = EMAIL_TTL_SECONDS.verify_email;
const RESET_TTL = EMAIL_TTL_SECONDS.reset_password;

const PASSWORD_MESSAGES: Record<string, string> = {
  too_short: 'Use at least 15 characters, or 10 once two-step sign in is on.',
  too_long: 'Use 64 characters or fewer.',
  too_many_bytes: 'This password is too long once encoded. Use fewer special characters.',
  contains_personal: 'Do not use your name, email or lab name in your password.',
  breached: 'This password has appeared in a data breach. Choose another.',
  wrong_password: 'Your current password is not right.',
};

function passwordError(field: string, code: string): FieldError {
  return { pointer: `/body/${field}`, code, message: PASSWORD_MESSAGES[code] ?? 'Invalid value.' };
}

export function registerAuthRoutes(
  app: FastifyInstance,
  deps: RouteDeps,
  identity: IdentityDeps,
  add: typeof addRoute,
): void {
  const { idp, keys, captcha, breached, email, sessions } = identity;
  const db = deps.database;
  const tk = throttleKeys(keys);

  const tx = <T>(request: FastifyRequest, fn: (s: IdentityStore) => Promise<T>): Promise<T> =>
    db.withIdentity(request.id, fn);

  const padded = async <T>(fn: () => Promise<T>): Promise<T> => {
    const start = performance.now();
    try {
      return await fn();
    } finally {
      const left = identity.minResponseMs - (performance.now() - start);
      if (left > 0) await sleep(left);
    }
  };

  const idpCall = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (error) {
      if (error instanceof IdentityProviderError) throw new AppError('SERVICE_UNAVAILABLE');
      throw error;
    }
  };

  const event = (
    s: IdentityStore,
    request: FastifyRequest,
    userId: string | null,
    name: string,
    sessionId: string | null = null,
  ): Promise<void> =>
    s.recordEvent({
      userId,
      event: name,
      sessionId,
      ip: request.ip,
      userAgent: userAgentOf(request),
    });

  /** Verifies and spends a captcha solution. Throws CAPTCHA_REQUIRED otherwise. */
  const spendCaptcha = async (request: FastifyRequest, payload: string | undefined) => {
    const fail = new AppError('CAPTCHA_REQUIRED', undefined, { captchaRequired: true });
    if (!payload) throw fail;
    const solved = await captcha.check(payload, Date.now());
    if (!solved) throw fail;
    const spent = await tx(request, (s) => s.spendCaptcha(solved.spendKey, solved.expiresAt));
    if (!spent) throw fail;
  };

  /** The password rule and the breached list. Throws PASSWORD_REJECTED with reasons. */
  const checkNewPassword = async (field: string, password: string, ctx: PasswordContext) => {
    const problems: string[] = checkPasswordRule(password, ctx);
    if (problems.length === 0 && (await breached.isBreached(password))) problems.push('breached');
    if (problems.length > 0) {
      throw new AppError(
        'PASSWORD_REJECTED',
        problems.map((p) => passwordError(field, p)),
      );
    }
  };

  const tooSoon = (notBefore: Date | null, now: Date, captchaRequired = false): AppError =>
    new AppError('RATE_LIMITED', undefined, {
      retryAfter: retryAfterSeconds(notBefore, now),
      captchaRequired,
    });

  const signedIn = (
    reply: FastifyReply,
    started: { sessionId: string; token: string },
    mfaPending: boolean,
    sharedComputer: boolean,
  ) => {
    sessions.setCookie(
      reply,
      started.token,
      sharedComputer ? null : mfaPending ? MFA_PENDING_SECONDS : lifetimeSeconds(false),
    );
    clearCsrfCookie(reply);
    return {
      next: mfaPending ? ('mfa' as const) : ('done' as const),
      csrfToken: sessions.csrfFor(started.sessionId),
    };
  };

  /** A new cookie value for the same session, which ends when it was going to. */
  const keepCookie = (reply: FastifyReply, session: Session, token: string | null): void => {
    if (!token) return;
    const left = (session.expiresAt.getTime() - session.now.getTime()) / 1000;
    sessions.setCookie(reply, token, session.sharedComputer ? null : left);
  };

  const link = (path: string, token: string): string => `${identity.webUrl}${path}#t=${token}`;

  // Captcha ----------------------------------------------------------------------------
  add(app, deps, captchaChallenge, async () => {
    const { parameters, signature } = await captcha.challenge(Date.now());
    const { expiresAt } = parameters;
    // Always set by altcha(); the strict contract refuses any other change.
    if (expiresAt === undefined) throw new Error('captcha challenge without expiry');
    return { parameters: { ...parameters, expiresAt }, ...(signature ? { signature } : {}) };
  });

  // Registration and verification ----------------------------------------------------------
  add(app, deps, register, ({ body, request }) =>
    padded(async () => {
      const ip = await tx(request, (s) => s.throttleHit(tk.ipSignup(request.ip), IP_SIGNUP));
      if (ip.notBefore) throw tooSoon(ip.notBefore, new Date());
      await spendCaptcha(request, body.captcha);
      const address = normaliseEmail(body.email);
      await checkNewPassword('password', body.password, {
        mfaEnabled: false,
        email: address,
        fullName: body.fullName,
      });

      const existing = await tx(request, async (s) => {
        if (!(await s.loginLookup(address))) {
          // Held for someone who can still cancel an email change: same answer, nothing sent.
          return s.emailHeld(address);
        }
        await email.identity(s, {
          kind: 'account_exists',
          to: address,
          signInLink: `${identity.webUrl}/login`,
          resetLink: resetPage(identity.webUrl),
        });
        return true;
      });
      if (existing) return { status: 'check_email' as const };

      const userId = await idpCall(() => idp.createUser(address, body.password));
      const token = newToken();
      await tx(request, async (s) => {
        const ok = await s.registerUser({
          id: userId,
          email: address,
          fullName: body.fullName,
          phone: body.phone ?? null,
        });
        if (!ok) return;
        await s.issueToken({
          purpose: 'verify_email',
          tokenHash: tokenDigest(token),
          userId,
          email: null,
          ttlSeconds: VERIFY_TTL,
        });
        await email.identity(s, {
          kind: 'verify_email',
          to: address,
          link: link('/verify-email', token),
        });
        await event(s, request, userId, 'auth.registered');
      });
      return { status: 'check_email' as const };
    }),
  );

  // No session here (SEC-C-50). A stranger could send someone their own confirm
  // link, and that person would then be working in the stranger's account.
  add(app, deps, verifyEmail, ({ body, request }) =>
    padded(async () => {
      const confirmed = await tx(request, async (s) => {
        const owner = await s.consumeToken('verify_email', tokenDigest(body.token));
        if (!owner?.userId) return false;
        await s.markEmailVerified(owner.userId);
        const profile = await s.userProfile(owner.userId);
        if (profile?.status !== 'active') return false;
        await event(s, request, owner.userId, 'auth.email_verified');
        return true;
      });
      if (!confirmed) throw new AppError('TOKEN_INVALID');
      return { status: 'confirmed' as const };
    }),
  );

  // Sign in --------------------------------------------------------------------------------
  add(app, deps, login, ({ body, request, reply }) =>
    padded(async () => {
      const address = normaliseEmail(body.email);
      const accountKey = tk.accountLogin(address);
      const pre = await tx(request, async (s) => ({
        ip: await s.throttleHit(tk.ipLogin(request.ip), IP_LOGIN),
        account: await s.throttleStatus(accountKey, ACCOUNT_LOGIN.windowSeconds),
      }));
      const captchaRequired = pre.account.failures >= CAPTCHA_AFTER;
      if (pre.ip.notBefore) throw tooSoon(pre.ip.notBefore, pre.account.now, captchaRequired);
      if (pre.account.notBefore)
        throw tooSoon(pre.account.notBefore, pre.account.now, captchaRequired);
      if (captchaRequired) await spendCaptcha(request, body.captcha);

      const userId = await idpCall(() => idp.checkPassword(address, body.password));
      const replaced = request.labflowSession ?? null;

      const outcome = await tx(request, async (s) => {
        const record = await s.loginLookup(address);
        const good = userId !== null && record?.userId === userId && record.status === 'active';
        if (!good) {
          const hit = await s.throttleHit(accountKey, ACCOUNT_LOGIN);
          await event(s, request, record?.userId ?? null, 'auth.login_failed');
          if (hit.notify && record) {
            await email.identity(s, {
              kind: 'failed_sign_ins',
              to: address,
              at: new Date().toISOString(),
              resetLink: resetPage(identity.webUrl),
            });
          }
          return { kind: 'failed' as const, failures: hit.failures };
        }
        await s.throttleClear(accountKey);
        if (!record.emailVerified) {
          const token = newToken();
          await s.issueToken({
            purpose: 'verify_email',
            tokenHash: tokenDigest(token),
            userId: record.userId,
            email: null,
            ttlSeconds: VERIFY_TTL,
          });
          await email.identity(s, {
            kind: 'verify_email',
            to: address,
            link: link('/verify-email', token),
          });
          return { kind: 'unverified' as const };
        }
        if (replaced) await s.revokeSession(replaced.sessionId, 'replaced');
        const started = await sessions.start(s, request, {
          userId: record.userId,
          mfaPending: record.mfaEnabled,
          sharedComputer: body.sharedComputer,
        });
        if (!started) return { kind: 'failed' as const, failures: 0 };
        await event(
          s,
          request,
          record.userId,
          record.mfaEnabled ? 'auth.login_password' : 'auth.login',
          started.sessionId,
        );
        return { kind: 'ok' as const, started, mfaPending: record.mfaEnabled };
      });

      if (outcome.kind === 'failed') {
        throw new AppError('LOGIN_FAILED', undefined, {
          captchaRequired: outcome.failures >= CAPTCHA_AFTER,
        });
      }
      if (outcome.kind === 'unverified') throw new AppError('EMAIL_NOT_VERIFIED');
      return signedIn(reply, outcome.started, outcome.mfaPending, body.sharedComputer);
    }),
  );

  /** Checks a TOTP or backup code for the session's user. Shared by sign in and step-up. */
  const acceptCode = async (
    session: Session,
    body: { code?: string | undefined; backupCode?: string | undefined },
    request: FastifyRequest,
    reply: FastifyReply,
    eventName: string,
  ): Promise<{ codesLeft: number }> => {
    if ((body.code === undefined) === (body.backupCode === undefined)) {
      throw new AppError('VALIDATION_FAILED', [
        { pointer: '/body', code: 'one_of', message: 'Send either code or backupCode.' },
      ]);
    }
    const key = tk.accountMfa(session.userId);
    const result = await tx(request, async (s) => {
      const status = await s.throttleStatus(key, ACCOUNT_MFA.windowSeconds);
      if (status.notBefore) return { kind: 'delayed' as const, status };
      let ok = false;
      if (body.code !== undefined) {
        const factor = await s.mfaGet(session.userId);
        const secret =
          factor?.enabled === true ? keys.decryptMfaSecret(factor.secretEnc, factor.keyId) : null;
        const step =
          secret && factor
            ? verifyTotp(secret, body.code, status.now.getTime(), factor.lastStep)
            : null;
        ok = step !== null && (await s.mfaAcceptStep(session.userId, step));
      } else if (body.backupCode !== undefined) {
        const canonical = normaliseRecoveryCode(body.backupCode);
        ok =
          canonical !== null &&
          (await s.useRecoveryCode(session.userId, recoveryCodeDigest(keys, canonical)));
      }
      if (!ok) {
        await s.throttleHit(key, ACCOUNT_MFA);
        const n = await s.sessionFailure(session.sessionId, 'mfa', SESSION_MFA_MAX);
        await event(s, request, session.userId, 'auth.mfa_failed', session.sessionId);
        return { kind: 'failed' as const, revoked: n >= SESSION_MFA_MAX };
      }
      await s.throttleClear(key);
      await s.sessionMfaPassed(session.sessionId, lifetimeSeconds(session.sharedComputer));
      await event(
        s,
        request,
        session.userId,
        body.backupCode !== undefined ? 'auth.backup_code_used' : eventName,
        session.sessionId,
      );
      const token = await sessions.rotate(s, request);
      const profile = await s.userProfile(session.userId);
      return { kind: 'ok' as const, token, codesLeft: profile?.codesLeft ?? 0 };
    });
    if (result.kind === 'delayed') throw tooSoon(result.status.notBefore, result.status.now);
    if (result.kind === 'failed') {
      if (result.revoked) sessions.clearCookie(reply);
      throw new AppError('MFA_CODE_INVALID');
    }
    if (result.token) {
      sessions.setCookie(
        reply,
        result.token,
        session.sharedComputer ? null : lifetimeSeconds(false),
      );
    }
    return { codesLeft: result.codesLeft };
  };

  add(app, deps, mfaVerify, async ({ body, session, request, reply }) => {
    const { codesLeft } = await acceptCode(session, body, request, reply, 'auth.mfa_verified');
    return { next: 'done' as const, csrfToken: sessions.csrfFor(session.sessionId), codesLeft };
  });

  add(app, deps, stepUp, ({ body, session, request, reply }) =>
    acceptCode(session, body, request, reply, 'auth.step_up'),
  );

  // MFA enrolment ----------------------------------------------------------------------------
  add(app, deps, mfaEnroll, async ({ session, request }) => {
    const secret = newTotpSecret();
    const sealed = keys.encryptMfaSecret(secret);
    const result = await tx(request, async (s) => {
      const profile = await s.userProfile(session.userId);
      if (!profile || profile.mfaEnabled) return null;
      const started = await s.mfaBegin(session.userId, sealed.secretEnc, sealed.keyId);
      return started ? profile.email : null;
    });
    if (result === null) throw new AppError('MFA_ALREADY_ENABLED');
    return { qrImage: enrolmentQr(secret, result), key: groupedSecret(secret) };
  });

  add(app, deps, mfaActivate, async ({ body, session, request, reply }) => {
    const codes = newRecoveryCodes();
    const result = await tx(request, async (s) => {
      const factor = await s.mfaGet(session.userId);
      if (!factor) return { kind: 'not_started' as const };
      if (factor.enabled) return { kind: 'already' as const };
      const secret = keys.decryptMfaSecret(factor.secretEnc, factor.keyId);
      const now = (await s.throttleStatus(tk.accountMfa(session.userId), 60)).now;
      const step = secret ? verifyTotp(secret, body.code, now.getTime(), 0) : null;
      const enabled =
        step !== null &&
        (await s.mfaEnable(
          session.userId,
          step,
          codes.map((c) => recoveryCodeDigest(keys, c)),
        ));
      if (!enabled) {
        await s.throttleHit(tk.accountMfa(session.userId), ACCOUNT_MFA);
        return { kind: 'wrong' as const };
      }
      await s.sessionMfaPassed(session.sessionId, lifetimeSeconds(session.sharedComputer));
      await event(s, request, session.userId, 'auth.mfa_enabled', session.sessionId);
      return { kind: 'ok' as const, token: await sessions.rotate(s, request) };
    });
    if (result.kind === 'not_started') throw new AppError('MFA_NOT_STARTED');
    if (result.kind === 'already') throw new AppError('MFA_ALREADY_ENABLED');
    if (result.kind === 'wrong') throw new AppError('MFA_CODE_INVALID');
    if (result.token) {
      sessions.setCookie(
        reply,
        result.token,
        session.sharedComputer ? null : lifetimeSeconds(false),
      );
    }
    return { backupCodes: codes };
  });

  // Lock, unlock, sign out ------------------------------------------------------------------
  add(app, deps, lock, async ({ session, request }) => {
    await tx(request, async (s) => {
      await s.lockSession(session.sessionId);
      await event(s, request, session.userId, 'auth.locked', session.sessionId);
    });
    return null;
  });

  add(app, deps, unlock, async ({ body, session, request, reply }) => {
    const pre = await tx(request, async (s) => {
      const profile = await s.userProfile(session.userId);
      const status = profile
        ? await s.throttleStatus(tk.accountLogin(profile.email), ACCOUNT_LOGIN.windowSeconds)
        : null;
      return { profile, status };
    });
    if (!pre.profile || !pre.status) throw new AppError('UNAUTHENTICATED');
    if (pre.status.notBefore) throw tooSoon(pre.status.notBefore, pre.status.now);
    const address = pre.profile.email;
    const userId = await idpCall(() => idp.checkPassword(address, body.password));
    const result = await tx(request, async (s) => {
      if (userId !== session.userId) {
        await s.throttleHit(tk.accountLogin(address), ACCOUNT_LOGIN);
        const n = await s.sessionFailure(session.sessionId, 'unlock', SESSION_UNLOCK_MAX);
        await event(s, request, session.userId, 'auth.unlock_failed', session.sessionId);
        return { kind: 'failed' as const, revoked: n >= SESSION_UNLOCK_MAX };
      }
      await s.throttleClear(tk.accountLogin(address));
      await s.unlockSession(session.sessionId);
      await event(s, request, session.userId, 'auth.unlocked', session.sessionId);
      return { kind: 'ok' as const, token: await sessions.rotate(s, request) };
    });
    if (result.kind === 'failed') {
      if (result.revoked) sessions.clearCookie(reply);
      throw new AppError('LOGIN_FAILED');
    }
    if (result.token) {
      sessions.setCookie(
        reply,
        result.token,
        session.sharedComputer
          ? null
          : (session.expiresAt.getTime() - session.now.getTime()) / 1000,
      );
    }
    return null;
  });

  add(app, deps, logout, async ({ session, request, reply }) => {
    await tx(request, async (s) => {
      await s.revokeSession(session.sessionId, 'signed_out');
      await event(s, request, session.userId, 'auth.logout', session.sessionId);
    });
    sessions.clearCookie(reply);
    return null;
  });

  add(app, deps, logoutEverywhere, async ({ session, request, reply }) => {
    await tx(request, async (s) => {
      await s.revokeUserSessions(session.userId, null, 'signed_out_everywhere');
      await event(s, request, session.userId, 'auth.logout_everywhere', session.sessionId);
    });
    sessions.clearCookie(reply);
    return null;
  });

  add(app, deps, logoutOthers, async ({ session, request }) => {
    await tx(request, async (s) => {
      await s.revokeUserSessions(session.userId, session.sessionId, 'signed_out_others');
      await event(s, request, session.userId, 'auth.logout_others', session.sessionId);
    });
    return null;
  });

  // Forgotten and changed passwords ----------------------------------------------------------
  add(app, deps, forgotPassword, ({ body, request }) =>
    padded(async () => {
      const address = normaliseEmail(body.email);
      const key = tk.accountForgot(address);
      const pre = await tx(request, async (s) => ({
        ip: await s.throttleHit(tk.ipSignup(request.ip), IP_SIGNUP),
        account: await s.throttleStatus(key, ACCOUNT_FORGOT.windowSeconds),
      }));
      if (pre.ip.notBefore) throw tooSoon(pre.ip.notBefore, pre.account.now);
      if (pre.account.failures >= FORGOT_CAPTCHA_AFTER) await spendCaptcha(request, body.captcha);
      // Over the hourly limit: the same answer, and nothing is sent.
      if (pre.account.notBefore) return { status: 'check_email' as const };

      const token = newToken();
      await tx(request, async (s) => {
        await s.throttleHit(key, ACCOUNT_FORGOT);
        const record = await s.loginLookup(address);
        if (record?.status !== 'active') return;
        await s.issueToken({
          purpose: 'reset_password',
          tokenHash: tokenDigest(token),
          userId: record.userId,
          email: null,
          ttlSeconds: RESET_TTL,
        });
        await email.identity(s, {
          kind: 'reset_password',
          to: address,
          link: link('/reset-password', token),
        });
        await event(s, request, record.userId, 'auth.reset_requested');
      });
      return { status: 'check_email' as const };
    }),
  );

  add(app, deps, resetPassword, ({ body, request }) =>
    padded(async () => {
      const hash = tokenDigest(body.token);
      const owner = await tx(request, async (s) => {
        const t = await s.peekToken('reset_password', hash);
        return t?.userId ? { userId: t.userId, profile: await s.userProfile(t.userId) } : null;
      });
      const profile = owner?.profile;
      if (!owner || profile?.status !== 'active') throw new AppError('TOKEN_INVALID');
      await checkNewPassword('password', body.password, {
        mfaEnabled: profile.mfaEnabled,
        email: profile.email,
        fullName: profile.fullName,
      });
      const spent = await tx(request, (s) => s.consumeToken('reset_password', hash));
      if (spent?.userId !== owner.userId) throw new AppError('TOKEN_INVALID');
      await idpCall(() => idp.setPassword(owner.userId, body.password));
      await tx(request, async (s) => {
        await s.revokeUserSessions(owner.userId, null, 'password_reset');
        await s.throttleClear(tk.accountLogin(profile.email));
        await event(s, request, owner.userId, 'auth.password_reset');
        await email.identity(s, {
          kind: 'password_changed',
          to: profile.email,
          at: new Date().toISOString(),
        });
      });
      return null;
    }),
  );

  add(app, deps, changePassword, async ({ body, session, request, reply }) => {
    const pre = await tx(request, async (s) => {
      const profile = await s.userProfile(session.userId);
      const status = profile
        ? await s.throttleStatus(tk.accountLogin(profile.email), ACCOUNT_LOGIN.windowSeconds)
        : null;
      return { profile, status };
    });
    if (!pre.profile || !pre.status) throw new AppError('UNAUTHENTICATED');
    if (pre.status.notBefore) throw tooSoon(pre.status.notBefore, pre.status.now);
    const profile = pre.profile;
    const userId = await idpCall(() => idp.checkPassword(profile.email, body.currentPassword));
    if (userId !== session.userId) {
      await tx(request, (s) => s.throttleHit(tk.accountLogin(profile.email), ACCOUNT_LOGIN));
      throw new AppError('PASSWORD_REJECTED', [passwordError('currentPassword', 'wrong_password')]);
    }
    await checkNewPassword('newPassword', body.newPassword, {
      mfaEnabled: profile.mfaEnabled,
      email: profile.email,
      fullName: profile.fullName,
    });
    await idpCall(() => idp.setPassword(session.userId, body.newPassword));
    const token = await tx(request, async (s) => {
      await s.revokeUserSessions(session.userId, session.sessionId, 'password_changed');
      await event(s, request, session.userId, 'auth.password_changed', session.sessionId);
      await email.identity(s, {
        kind: 'password_changed',
        to: profile.email,
        at: new Date().toISOString(),
      });
      return sessions.rotate(s, request);
    });
    if (token) {
      sessions.setCookie(
        reply,
        token,
        session.sharedComputer
          ? null
          : (session.expiresAt.getTime() - session.now.getTime()) / 1000,
      );
    }
    return null;
  });

  // Changing the email (P1-01a, SEC-B-01, security/15 C5) ------------------------------------
  // The address lives in two places: our users table and the login service. The
  // login service goes first and the link is spent last, so a call that stops
  // half way is finished by opening the same link again.
  add(app, deps, requestEmailChange, ({ body, session, request }) =>
    padded(async () => {
      const pre = await tx(request, async (s) => {
        const profile = await s.userProfile(session.userId);
        if (!profile) return null;
        const login = await s.throttleStatus(
          tk.accountLogin(profile.email),
          ACCOUNT_LOGIN.windowSeconds,
        );
        return { profile, login };
      });
      if (!pre) throw new AppError('UNAUTHENTICATED');
      if (pre.profile.mfaEnabled && !isMfaFresh(session)) throw new AppError('MFA_REQUIRED');
      if (pre.login.notBefore) throw tooSoon(pre.login.notBefore, pre.login.now);
      const current = pre.profile.email;
      const userId = await idpCall(() => idp.checkPassword(current, body.currentPassword));
      if (userId !== session.userId) {
        await tx(request, (s) => s.throttleHit(tk.accountLogin(current), ACCOUNT_LOGIN));
        throw new AppError('PASSWORD_REJECTED', [
          passwordError('currentPassword', 'wrong_password'),
        ]);
      }
      const address = normaliseEmail(body.newEmail);
      if (address === current) {
        throw new AppError('VALIDATION_FAILED', [
          {
            pointer: '/body/newEmail',
            code: 'same_email',
            message: 'This is already your email address.',
          },
        ]);
      }
      const confirm = newToken();
      const cancel = newToken();
      const limit = await tx(request, async (s) => {
        const hit = await s.throttleHit(
          tk.accountEmailChange(session.userId),
          ACCOUNT_EMAIL_CHANGE,
        );
        if (hit.notBefore) return hit.notBefore;
        const started = await s.startEmailChange({
          userId: session.userId,
          newEmail: address,
          confirmHash: tokenDigest(confirm),
          cancelHash: tokenDigest(cancel),
        });
        if (!started) throw new AppError('UNAUTHENTICATED');
        await email.identity(
          s,
          started.available
            ? {
                kind: 'confirm_new_email',
                to: address,
                link: link('/confirm-email-change', confirm),
              }
            : { kind: 'new_email_taken', to: address },
        );
        await email.identity(s, {
          kind: 'email_change_asked',
          to: started.oldEmail,
          at: new Date().toISOString(),
          cancelLink: link('/cancel-email-change', cancel),
        });
        await event(s, request, session.userId, 'auth.email_change_asked', session.sessionId);
        return null;
      });
      if (limit) throw tooSoon(limit, new Date());
      return { status: 'check_email' as const };
    }),
  );

  /** Sets the login service back to the address our own record holds. */
  const syncLoginEmail = async (request: FastifyRequest, userId: string): Promise<void> => {
    const profile = await tx(request, (s) => s.userProfile(userId));
    if (profile) await idpCall(() => idp.setEmail(userId, profile.email));
  };

  // Signed in as the person who asked, not only the link: otherwise a stranger
  // could move their own account to someone's address and hope they click (SEC-C-50).
  add(app, deps, confirmEmailChange, async ({ body, session, request, reply }) => {
    const hash = tokenDigest(body.token);
    const address = await tx(request, (s) => s.peekEmailChange(session.userId, hash));
    if (address === null) throw new AppError('TOKEN_INVALID');
    if (!(await idpCall(() => idp.setEmail(session.userId, address)))) {
      throw new AppError('TOKEN_INVALID');
    }
    const done = await tx(request, async (s) => {
      const old = await s.confirmEmailChange(session.userId, hash);
      if (old === null) return null;
      await s.revokeUserSessions(session.userId, session.sessionId, 'email_changed');
      await event(s, request, session.userId, 'auth.email_changed', session.sessionId);
      await email.identity(s, { kind: 'email_changed', to: old, at: new Date().toISOString() });
      return { token: await sessions.rotate(s, request) };
    });
    if (!done) {
      // Cancelled or taken since the check above.
      await syncLoginEmail(request, session.userId);
      throw new AppError('TOKEN_INVALID');
    }
    if (done.token) {
      sessions.setCookie(
        reply,
        done.token,
        session.sharedComputer
          ? null
          : (session.expiresAt.getTime() - session.now.getTime()) / 1000,
      );
    }
    return { status: 'changed' as const };
  });

  add(app, deps, cancelEmailChange, ({ body, request }) =>
    padded(async () => {
      const hash = tokenDigest(body.token);
      const found = await tx(request, (s) => s.peekEmailChangeCancel(hash));
      if (!found) throw new AppError('TOKEN_INVALID');
      if (!(await idpCall(() => idp.setEmail(found.userId, found.oldEmail)))) {
        throw new AppError('SERVICE_UNAVAILABLE');
      }
      // Whoever asked for the change knew the password. Nobody knows this one, so
      // the next sign in has to go through "forgot password" (SEC-C-60).
      await idpCall(() => idp.setPassword(found.userId, newToken()));
      const cancelled = await tx(request, async (s) => {
        const told = await s.cancelEmailChange(hash);
        if (!told) return false;
        for (const to of told) await email.identity(s, { kind: 'email_change_undone', to });
        await event(s, request, found.userId, 'auth.email_change_cancelled');
        await email.identity(s, {
          kind: 'email_change_cancelled',
          to: found.oldEmail,
          resetLink: resetPage(identity.webUrl),
        });
        return true;
      });
      // A confirm that ran at the same moment may have written after us.
      await syncLoginEmail(request, found.userId);
      if (!cancelled) throw new AppError('TOKEN_INVALID');
      return { status: 'cancelled' as const };
    }),
  );

  // The signed-in person ---------------------------------------------------------------------
  add(app, deps, me, async ({ session, request }) => {
    const profile = await tx(request, (s) => s.userProfile(session.userId));
    if (!profile) throw new AppError('UNAUTHENTICATED');
    return {
      user: {
        id: session.userId,
        email: profile.email,
        fullName: profile.fullName,
        phone: profile.phone,
        mfaEnabled: profile.mfaEnabled,
        mfaEnabledAt: profile.mfaEnabledAt?.toISOString() ?? null,
        emailVerified: profile.emailVerified,
        backupCodesLeft: profile.codesLeft,
      },
      session: {
        state: session.state,
        mfaFresh: isMfaFresh(session),
        sharedComputer: session.sharedComputer,
        idleMinutes: session.idleMinutes,
        expiresAt: session.expiresAt.toISOString(),
      },
    };
  });

  add(app, deps, updateMe, async ({ body, session, request }) => {
    const profile = await tx(request, async (s) => {
      const from = {
        sessionId: session.sessionId,
        ip: request.ip,
        userAgent: userAgentOf(request),
      };
      if (!(await s.updateProfile(session.userId, body, from))) return null;
      return s.userProfile(session.userId);
    });
    if (!profile) throw new AppError('UNAUTHENTICATED');
    return { fullName: profile.fullName, phone: profile.phone };
  });

  add(app, deps, newBackupCodes, async ({ session, request }) => {
    const codes = newRecoveryCodes();
    await tx(request, async (s) => {
      const profile = await s.userProfile(session.userId);
      if (!profile) throw new AppError('UNAUTHENTICATED');
      if (!profile.mfaEnabled) throw new AppError('MFA_NOT_STARTED');
      if (!isMfaFresh(session)) throw new AppError('MFA_REQUIRED');
      const replaced = await s.replaceRecoveryCodes(
        session.userId,
        codes.map((c) => recoveryCodeDigest(keys, c)),
      );
      if (!replaced) throw new AppError('MFA_NOT_STARTED');
      await event(s, request, session.userId, 'auth.backup_codes_replaced', session.sessionId);
      await email.identity(s, {
        kind: 'backup_codes_replaced',
        to: profile.email,
        at: new Date().toISOString(),
      });
    });
    return { backupCodes: codes };
  });

  // Moving two-step sign in, or turning it off (P1-01b, REQ-ACC-15 to 17) ----------------------
  add(app, deps, moveMfa, async ({ session, request }) => {
    const secret = newTotpSecret();
    const sealed = keys.encryptMfaSecret(secret);
    const address = await tx(request, async (s) => {
      const profile = await s.userProfile(session.userId);
      if (!profile) throw new AppError('UNAUTHENTICATED');
      if (!profile.mfaEnabled) throw new AppError('MFA_NOT_STARTED');
      if (!isMfaFresh(session)) throw new AppError('MFA_REQUIRED');
      if (!(await s.mfaMoveBegin(session.userId, sealed.secretEnc, sealed.keyId))) {
        throw new AppError('MFA_NOT_STARTED');
      }
      await event(s, request, session.userId, 'auth.mfa_move_started', session.sessionId);
      return profile.email;
    });
    return { qrImage: enrolmentQr(secret, address), key: groupedSecret(secret) };
  });

  add(app, deps, confirmMoveMfa, async ({ body, session, request, reply }) => {
    if (!isMfaFresh(session)) throw new AppError('MFA_REQUIRED');
    const codes = newRecoveryCodes();
    const key = tk.accountMfa(session.userId);
    const result = await tx(request, async (s) => {
      const status = await s.throttleStatus(key, ACCOUNT_MFA.windowSeconds);
      if (status.notBefore) return { kind: 'delayed' as const, status };
      const waiting = await s.mfaMoveGet(session.userId);
      const profile = await s.userProfile(session.userId);
      if (!waiting || !profile) return { kind: 'not_started' as const };
      const secret = keys.decryptMfaSecret(waiting.secretEnc, waiting.keyId);
      const step = secret ? verifyTotp(secret, body.code, status.now.getTime(), 0) : null;
      const moved =
        step !== null &&
        (await s.mfaMoveFinish(
          session.userId,
          waiting.secretEnc,
          step,
          codes.map((c) => recoveryCodeDigest(keys, c)),
        ));
      if (!moved) {
        await s.throttleHit(key, ACCOUNT_MFA);
        await event(s, request, session.userId, 'auth.mfa_failed', session.sessionId);
        return { kind: 'wrong' as const };
      }
      await s.throttleClear(key);
      await s.revokeUserSessions(session.userId, session.sessionId, 'mfa_moved');
      await s.sessionMfaPassed(session.sessionId, lifetimeSeconds(session.sharedComputer));
      await event(s, request, session.userId, 'auth.mfa_moved', session.sessionId);
      await email.identity(s, {
        kind: 'mfa_moved',
        to: profile.email,
        at: new Date().toISOString(),
        resetLink: resetPage(identity.webUrl),
      });
      return { kind: 'ok' as const, token: await sessions.rotate(s, request) };
    });
    if (result.kind === 'delayed') throw tooSoon(result.status.notBefore, result.status.now);
    if (result.kind === 'not_started') throw new AppError('MFA_NOT_STARTED');
    if (result.kind === 'wrong') throw new AppError('MFA_CODE_INVALID');
    keepCookie(reply, session, result.token);
    return { backupCodes: codes };
  });

  /** True when a lab this person still belongs to asks for MFA, for their role or for everyone. */
  const needsMfa = async (session: Session, request: FastifyRequest): Promise<boolean> => {
    const labs = await tx(request, (s) => s.labsOfUser(session.userId));
    for (const tenantId of labs) {
      const own = await db.withTenant(
        { tenantId, userId: session.userId, requestId: request.id },
        (t) => tenancy.findOwnMembership(t),
      );
      if (!own || own.status === 'removed') continue;
      if (own.labRequiresMfa || MFA_ROLES.some((r) => own.roles.includes(r))) {
        return true;
      }
    }
    return false;
  };

  add(app, deps, turnOffMfa, async ({ body, session, request, reply }) => {
    const pre = await tx(request, async (s) => {
      const profile = await s.userProfile(session.userId);
      if (!profile) throw new AppError('UNAUTHENTICATED');
      const login = await s.throttleStatus(
        tk.accountLogin(profile.email),
        ACCOUNT_LOGIN.windowSeconds,
      );
      return { profile, login };
    });
    const { profile, login: attempts } = pre;
    if (!profile.mfaEnabled) throw new AppError('MFA_NOT_STARTED');
    if (!isMfaFresh(session)) throw new AppError('MFA_REQUIRED');
    if (await needsMfa(session, request)) throw new AppError('MFA_NEEDED_BY_ROLE');
    if (attempts.notBefore) throw tooSoon(attempts.notBefore, attempts.now);
    const userId = await idpCall(() => idp.checkPassword(profile.email, body.currentPassword));
    if (userId !== session.userId) {
      await tx(request, (s) => s.throttleHit(tk.accountLogin(profile.email), ACCOUNT_LOGIN));
      throw new AppError('PASSWORD_REJECTED', [passwordError('currentPassword', 'wrong_password')]);
    }
    // 10 characters were enough with a second step. Alone, it needs 15 (REQ-ACC-12).
    await checkNewPassword('currentPassword', body.currentPassword, {
      mfaEnabled: false,
      email: profile.email,
      fullName: profile.fullName,
    });
    const token = await tx(request, async (s) => {
      if (!(await s.mfaTurnOff(session.userId))) throw new AppError('MFA_NEEDED_BY_ROLE');
      await s.revokeUserSessions(session.userId, session.sessionId, 'mfa_turned_off');
      await event(s, request, session.userId, 'auth.mfa_turned_off', session.sessionId);
      await email.identity(s, {
        kind: 'mfa_turned_off',
        to: profile.email,
        at: new Date().toISOString(),
        resetLink: resetPage(identity.webUrl),
      });
      return sessions.rotate(s, request);
    });
    keepCookie(reply, session, token);
    return null;
  });

  /** The lab's name, while this person may still open it. */
  const labName = async (session: Session, request: FastifyRequest, tenantId: string) => {
    const found = await db.withTenant(
      { tenantId, userId: session.userId, requestId: request.id },
      async (t) => ({ own: await tenancy.findOwnMembership(t), lab: await tenancy.getLab(t) }),
    );
    const status = TENANT_STATUSES.find((k) => k === found.lab?.status);
    if (found.own?.status !== 'active' || !status || labAccess(status, 'GET') === 'hidden') {
      return null;
    }
    return found.lab?.name ?? null;
  };

  add(app, deps, mySessions, async ({ session, request }) => {
    const list = await tx(request, (s) => s.sessionsOfUser(session.userId));
    const names = new Map<string, string | null>();
    for (const id of new Set(list.map((d) => d.lastLabId))) {
      if (id) names.set(id, await labName(session, request, id));
    }
    return {
      sessions: list.map((d) => ({
        id: d.sessionId,
        current: d.sessionId === session.sessionId,
        createdAt: d.createdAt.toISOString(),
        lastActiveAt: d.lastActivityAt.toISOString(),
        sharedComputer: d.sharedComputer,
        userAgent: d.userAgent,
        lastLab: d.lastLabId ? (names.get(d.lastLabId) ?? null) : null,
      })),
    };
  });

  add(app, deps, endMySession, async ({ params, session, request, reply }) => {
    const ended = await tx(request, async (s) => {
      const ok = await s.revokeOwnSession(session.userId, params.sessionId);
      if (ok) await event(s, request, session.userId, 'auth.session_ended', params.sessionId);
      return ok;
    });
    if (!ended) throw new AppError('NOT_FOUND');
    if (params.sessionId === session.sessionId) sessions.clearCookie(reply);
    return null;
  });
}
