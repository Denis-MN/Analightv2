// withIdentity(requestId, fn): the second and last way application code reaches
// the database (P0-07, architecture/21 section 2, security/15 answer 7).
//
// The callback gets an IdentityStore: typed wrappers around the identity
// SECURITY DEFINER functions, and nothing else. No raw transaction, no SQL.
// labflow_app has no grant on any identity table, so even a mistake here
// can't reach a table directly; the schema guard pins the function list.
//
// One call is one transaction. Only app.request_id is set (transaction local),
// so sign-in events carry the request id. No tenant or user context is set:
// identity data belongs to people, not labs.
import type { Pool, PoolClient } from 'pg';
import { TenantContextError } from '../tenant/with-tenant.js';

const REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type TokenPurpose = 'verify_email' | 'reset_password' | 'invitation';
export type SessionState = 'mfa_pending' | 'active' | 'locked';
export type UserStatus = 'active' | 'disabled';

export interface LoginRecord {
  readonly userId: string;
  readonly status: UserStatus;
  readonly mfaEnabled: boolean;
  readonly emailVerified: boolean;
}

export interface UserProfile {
  readonly email: string;
  readonly fullName: string;
  readonly status: UserStatus;
  readonly mfaEnabled: boolean;
  readonly mfaEnabledAt: Date | null;
  readonly emailVerified: boolean;
  readonly codesLeft: number;
  readonly phone: string | null;
}

export interface SessionRecord {
  readonly sessionId: string;
  readonly userId: string;
  readonly state: SessionState;
  readonly aal: 1 | 2;
  readonly mfaVerifiedAt: Date | null;
  readonly sharedComputer: boolean;
  readonly createdAt: Date;
  readonly expiresAt: Date;
  readonly lastActivityAt: Date;
  readonly rotatedAt: Date;
  /** The cookie held the value from before the last rotation. */
  readonly matchedPrevious: boolean;
  /** The shortest idle limit of the labs it opened. null before the first one. */
  readonly idleMinutes: number | null;
  /** The database clock, so every time comparison uses one clock. */
  readonly now: Date;
}

export interface NewSession {
  readonly userId: string;
  readonly tokenHash: string;
  readonly mfaPending: boolean;
  readonly sharedComputer: boolean;
  readonly lifetimeSeconds: number;
  readonly userAgent: string | null;
  readonly ip: string | null;
}

export interface DeviceSession {
  readonly sessionId: string;
  readonly createdAt: Date;
  readonly lastActivityAt: Date;
  readonly expiresAt: Date;
  readonly sharedComputer: boolean;
  readonly userAgent: string | null;
  /** The lab it opened last. A pointer only: check it with withTenant(). */
  readonly lastLabId: string | null;
}

export interface MfaFactor {
  readonly secretEnc: string;
  readonly keyId: string;
  readonly lastStep: number;
  readonly enabled: boolean;
}

export interface ThrottlePolicy {
  readonly windowSeconds: number;
  /** Failures allowed before any delay. */
  readonly free: number;
  readonly baseDelaySeconds: number;
  readonly maxDelaySeconds: number;
  /** Failures that trigger a notice to the user (0 = never). */
  readonly notifyAt: number;
}

export interface ThrottleResult {
  readonly failures: number;
  readonly notBefore: Date | null;
  readonly notify: boolean;
}

export interface ThrottleStatus {
  readonly failures: number;
  readonly notBefore: Date | null;
  readonly now: Date;
}

export interface AuthEvent {
  readonly userId: string | null;
  /** auth.<name>, for example auth.login or auth.session_reuse. */
  readonly event: string;
  readonly sessionId: string | null;
  readonly ip: string | null;
  readonly userAgent: string | null;
}

export interface IdentityStore {
  loginLookup(email: string): Promise<LoginRecord | null>;
  registerUser(user: {
    id: string;
    email: string;
    fullName: string;
    phone: string | null;
  }): Promise<boolean>;
  userProfile(userId: string): Promise<UserProfile | null>;
  /** Fields left out stay as they are. A null phone takes it off. Records the change. */
  updateProfile(
    userId: string,
    changes: { fullName?: string | undefined; phone?: string | null | undefined },
    from: Pick<AuthEvent, 'sessionId' | 'ip' | 'userAgent'>,
  ): Promise<boolean>;
  markEmailVerified(userId: string): Promise<void>;

  createSession(session: NewSession): Promise<string | null>;
  sessionByToken(tokenHash: string): Promise<SessionRecord | null>;
  rotateSession(sessionId: string, currentHash: string, newHash: string): Promise<boolean>;
  touchSession(sessionId: string): Promise<void>;
  sessionMfaPassed(sessionId: string, lifetimeSeconds: number): Promise<boolean>;
  lockSession(sessionId: string): Promise<void>;
  unlockSession(sessionId: string): Promise<boolean>;
  sessionFailure(sessionId: string, kind: 'mfa' | 'unlock', max: number): Promise<number>;
  revokeSession(sessionId: string, reason: string): Promise<void>;
  revokeUserSessions(userId: string, keep: string | null, reason: string): Promise<number>;
  sessionsOfUser(userId: string): Promise<DeviceSession[]>;
  revokeOwnSession(userId: string, sessionId: string): Promise<boolean>;

  mfaGet(userId: string): Promise<MfaFactor | null>;
  mfaBegin(userId: string, secretEnc: string, keyId: string): Promise<boolean>;
  mfaEnable(userId: string, step: number, codeHashes: readonly string[]): Promise<boolean>;
  mfaAcceptStep(userId: string, step: number): Promise<boolean>;
  /** Puts a new secret beside the one in use. False when two-step sign in is off. */
  mfaMoveBegin(userId: string, secretEnc: string, keyId: string): Promise<boolean>;
  /** The waiting secret, for 15 minutes. */
  mfaMoveGet(userId: string): Promise<{ secretEnc: string; keyId: string } | null>;
  /** Swaps the secrets and the backup codes. False if another move started since. */
  mfaMoveFinish(
    userId: string,
    secretEnc: string,
    step: number,
    codeHashes: readonly string[],
  ): Promise<boolean>;
  /** Removes the secret and codes. False when it is off, or for a platform owner. */
  mfaTurnOff(userId: string): Promise<boolean>;
  useRecoveryCode(userId: string, codeHash: string): Promise<boolean>;
  /** Every old code stops. False when two-step sign in is off. */
  replaceRecoveryCodes(userId: string, codeHashes: readonly string[]): Promise<boolean>;

  issueToken(token: {
    purpose: TokenPurpose;
    tokenHash: string;
    userId: string | null;
    email: string | null;
    ttlSeconds: number;
  }): Promise<void>;
  consumeToken(
    purpose: TokenPurpose,
    tokenHash: string,
  ): Promise<{ userId: string | null; email: string | null } | null>;
  /** Who a live token belongs to, without spending it. */
  peekToken(
    purpose: TokenPurpose,
    tokenHash: string,
  ): Promise<{ userId: string | null; email: string | null } | null>;

  /** Another person could still take this address back by cancelling a change (P1-01a). */
  emailHeld(email: string): Promise<boolean>;
  /**
   * Records an email change. available: false means the new address has an
   * account or is held. null: unknown or disabled user, or the same address.
   */
  startEmailChange(change: {
    userId: string;
    newEmail: string;
    confirmHash: string;
    cancelHash: string;
  }): Promise<{ oldEmail: string; available: boolean } | null>;
  /** The address a live link of this person would set, without spending it. */
  peekEmailChange(userId: string, confirmHash: string): Promise<string | null>;
  /** Makes the change. The old address, or null when it can't be made. */
  confirmEmailChange(userId: string, confirmHash: string): Promise<string | null>;
  peekEmailChangeCancel(cancelHash: string): Promise<{ userId: string; oldEmail: string } | null>;
  /**
   * Puts the old address back and ends every session and open link. The new
   * addresses to tell, or null when the link does nothing.
   */
  cancelEmailChange(cancelHash: string): Promise<readonly string[] | null>;

  /** The labs this person has a membership in. Pointers only: check each with withTenant(). */
  labsOfUser(userId: string): Promise<string[]>;
  /** What an invitation link shows before sign in (P0-08). */
  peekInvitation(tokenHash: string): Promise<InvitationPreview | null>;
  /** What the public check page may show for the code in a report's QR (D-40). */
  checkReport(checkHash: string): Promise<ReportCheck | null>;

  /** The lab and the link of a token that can still be used (P1-13e). null for any other. */
  providerInvoiceLink(
    tokenHash: string,
  ): Promise<{ readonly tenantId: string; readonly linkId: string } | null>;

  throttleHit(key: string, policy: ThrottlePolicy): Promise<ThrottleResult>;
  throttleStatus(key: string, windowSeconds: number): Promise<ThrottleStatus>;
  throttleClear(key: string): Promise<void>;

  spendCaptcha(solutionHash: string, expiresAt: Date): Promise<boolean>;
  recordEvent(event: AuthEvent): Promise<void>;

  /** Asks the worker for an email, in this transaction (P0-10a). sealed is opaque here. */
  queueEmail(email: { id: string; sealed: string; ttlSeconds: number }): Promise<void>;
}

/** Never anything about the patient (REQ-REP-06). */
export interface ReportCheck {
  readonly labName: string;
  readonly labVerified: boolean;
  readonly licenceNumber: string | null;
  readonly reportNumber: string;
  /** YYYY-MM-DD, in the lab's own time. */
  readonly reportDate: string;
  /** amended: a newer version exists. */
  readonly status: 'valid' | 'amended' | 'replaced';
  readonly interim: boolean;
}

export interface InvitationPreview {
  readonly tenantId: string;
  readonly email: string;
  readonly details: unknown;
  readonly expiresAt: Date;
  readonly state: 'live' | 'expired' | 'used';
}

export class IdentityArgumentError extends Error {
  override readonly name = 'IdentityArgumentError';
}

function digest(value: string): string {
  if (!DIGEST.test(value)) throw new IdentityArgumentError('expected a 64 character hex digest');
  return value;
}

function uuid(value: string): string {
  if (!UUID.test(value)) throw new IdentityArgumentError('expected a UUID');
  return value;
}

function seconds(value: number): number {
  if (!Number.isInteger(value) || value <= 0) {
    throw new IdentityArgumentError('expected a whole number of seconds above zero');
  }
  return value;
}

// The columns the identity functions return. Named, so a typo is a type error.
type Column =
  | 'aal'
  | 'available'
  | 'codes_left'
  | 'created_at'
  | 'details'
  | 'email'
  | 'email_verified'
  | 'enabled'
  | 'expires_at'
  | 'failures'
  | 'full_name'
  | 'id'
  | 'interim'
  | 'ip'
  | 'key_id'
  | 'lab_name'
  | 'lab_verified'
  | 'last_activity_at'
  | 'last_lab_id'
  | 'idle_minutes'
  | 'last_step'
  | 'licence_number'
  | 'link_id'
  | 'matched_previous'
  | 'mfa_enabled'
  | 'mfa_enabled_at'
  | 'mfa_verified_at'
  | 'n'
  | 'not_before'
  | 'notify'
  | 'now'
  | 'ok'
  | 'old_email'
  | 'phone'
  | 'report_date'
  | 'report_number'
  | 'rotated_at'
  | 'secret_enc'
  | 'session_id'
  | 'shared_computer'
  | 'state'
  | 'status'
  | 'told'
  | 'tenant_id'
  | 'user_agent'
  | 'user_id';
type Row = Partial<Readonly<Record<Column, unknown>>>;

function storeFor(client: PoolClient): IdentityStore {
  const rows = async (text: string, values: unknown[]): Promise<Row[]> =>
    (await client.query<Row>(text, values)).rows;
  const one = async (text: string, values: unknown[]): Promise<Row | null> =>
    (await rows(text, values))[0] ?? null;
  const flag = async (text: string, values: unknown[]): Promise<boolean> =>
    (await one(text, values))?.ok === true;

  const date = (v: unknown): Date => v as Date;
  const dateOrNull = (v: unknown): Date | null =>
    v === null || v === undefined ? null : (v as Date);
  const text = (v: unknown): string => v as string;
  const textOrNull = (v: unknown): string | null =>
    v === null || v === undefined ? null : (v as string);

  return {
    async loginLookup(email) {
      const r = await one('SELECT * FROM identity.login_lookup($1)', [email]);
      if (!r) return null;
      return {
        userId: text(r.user_id),
        status: r.status as UserStatus,
        mfaEnabled: r.mfa_enabled === true,
        emailVerified: r.email_verified === true,
      };
    },
    registerUser(user) {
      return flag('SELECT identity.register_user($1, $2, $3, $4) AS ok', [
        uuid(user.id),
        user.email,
        user.fullName,
        user.phone,
      ]);
    },
    async userProfile(userId) {
      const r = await one('SELECT * FROM identity.user_profile($1)', [uuid(userId)]);
      if (!r) return null;
      return {
        email: text(r.email),
        fullName: text(r.full_name),
        status: r.status as UserStatus,
        mfaEnabled: r.mfa_enabled === true,
        emailVerified: r.email_verified === true,
        codesLeft: Number(r.codes_left),
        mfaEnabledAt: dateOrNull(r.mfa_enabled_at),
        phone: textOrNull(r.phone),
      };
    },
    updateProfile(userId, changes, from) {
      return flag('SELECT identity.profile_update($1, $2, $3, $4, $5, $6::inet, $7) AS ok', [
        uuid(userId),
        changes.fullName ?? null,
        changes.phone !== undefined,
        changes.phone ?? null,
        from.sessionId === null ? null : uuid(from.sessionId),
        from.ip,
        from.userAgent,
      ]);
    },
    async markEmailVerified(userId) {
      await client.query('SELECT identity.mark_email_verified($1)', [uuid(userId)]);
    },

    async createSession(s) {
      const r = await one(
        `SELECT identity.session_create($1, $2, $3, $4, make_interval(secs => $5), $6, $7::inet) AS id`,
        [
          uuid(s.userId),
          digest(s.tokenHash),
          s.mfaPending,
          s.sharedComputer,
          seconds(s.lifetimeSeconds),
          s.userAgent,
          s.ip,
        ],
      );
      return textOrNull(r?.id ?? null);
    },
    async sessionByToken(tokenHash) {
      const r = await one('SELECT * FROM identity.session_by_token($1)', [digest(tokenHash)]);
      if (!r) return null;
      return {
        sessionId: text(r.session_id),
        userId: text(r.user_id),
        state: r.state as SessionState,
        aal: r.aal === 2 ? 2 : 1,
        mfaVerifiedAt: dateOrNull(r.mfa_verified_at),
        sharedComputer: r.shared_computer === true,
        createdAt: date(r.created_at),
        expiresAt: date(r.expires_at),
        lastActivityAt: date(r.last_activity_at),
        rotatedAt: date(r.rotated_at),
        matchedPrevious: r.matched_previous === true,
        idleMinutes: typeof r.idle_minutes === 'number' ? r.idle_minutes : null,
        now: date(r.now),
      };
    },
    rotateSession(sessionId, currentHash, newHash) {
      return flag('SELECT identity.session_rotate($1, $2, $3) AS ok', [
        uuid(sessionId),
        digest(currentHash),
        digest(newHash),
      ]);
    },
    async touchSession(sessionId) {
      await client.query('SELECT identity.session_touch($1)', [uuid(sessionId)]);
    },
    sessionMfaPassed(sessionId, lifetimeSeconds) {
      return flag('SELECT identity.session_mfa_passed($1, make_interval(secs => $2)) AS ok', [
        uuid(sessionId),
        seconds(lifetimeSeconds),
      ]);
    },
    async lockSession(sessionId) {
      await client.query('SELECT identity.session_lock($1)', [uuid(sessionId)]);
    },
    unlockSession(sessionId) {
      return flag('SELECT identity.session_unlock($1) AS ok', [uuid(sessionId)]);
    },
    async sessionFailure(sessionId, kind, max) {
      const r = await one('SELECT identity.session_failure($1, $2, $3) AS n', [
        uuid(sessionId),
        kind,
        max,
      ]);
      return Number(r?.n ?? max);
    },
    async revokeSession(sessionId, reason) {
      await client.query('SELECT identity.session_revoke($1, $2)', [uuid(sessionId), reason]);
    },
    async revokeUserSessions(userId, keep, reason) {
      const r = await one('SELECT identity.sessions_revoke_user($1, $2, $3) AS n', [
        uuid(userId),
        keep === null ? null : uuid(keep),
        reason,
      ]);
      return Number(r?.n ?? 0);
    },
    async sessionsOfUser(userId) {
      const list = await rows('SELECT * FROM identity.sessions_of_user($1)', [uuid(userId)]);
      return list.map((r) => ({
        sessionId: text(r.session_id),
        createdAt: date(r.created_at),
        lastActivityAt: date(r.last_activity_at),
        expiresAt: date(r.expires_at),
        sharedComputer: r.shared_computer === true,
        userAgent: textOrNull(r.user_agent),
        lastLabId: textOrNull(r.last_lab_id),
      }));
    },
    revokeOwnSession(userId, sessionId) {
      return flag('SELECT identity.session_revoke_own($1, $2) AS ok', [
        uuid(userId),
        uuid(sessionId),
      ]);
    },

    async mfaGet(userId) {
      const r = await one('SELECT * FROM identity.mfa_get($1)', [uuid(userId)]);
      if (!r) return null;
      return {
        secretEnc: text(r.secret_enc),
        keyId: text(r.key_id),
        lastStep: Number(r.last_step),
        enabled: r.enabled === true,
      };
    },
    mfaBegin(userId, secretEnc, keyId) {
      return flag('SELECT identity.mfa_begin($1, $2, $3) AS ok', [uuid(userId), secretEnc, keyId]);
    },
    mfaEnable(userId, step, codeHashes) {
      return flag('SELECT identity.mfa_enable($1, $2, $3) AS ok', [
        uuid(userId),
        step,
        codeHashes.map(digest),
      ]);
    },
    mfaAcceptStep(userId, step) {
      return flag('SELECT identity.mfa_accept_step($1, $2) AS ok', [uuid(userId), step]);
    },
    mfaMoveBegin(userId, secretEnc, keyId) {
      return flag('SELECT identity.mfa_move_begin($1, $2, $3) AS ok', [
        uuid(userId),
        secretEnc,
        keyId,
      ]);
    },
    async mfaMoveGet(userId) {
      const r = await one('SELECT * FROM identity.mfa_move_get($1)', [uuid(userId)]);
      return r ? { secretEnc: text(r.secret_enc), keyId: text(r.key_id) } : null;
    },
    mfaMoveFinish(userId, secretEnc, step, codeHashes) {
      return flag('SELECT identity.mfa_move_finish($1, $2, $3, $4) AS ok', [
        uuid(userId),
        secretEnc,
        step,
        codeHashes.map(digest),
      ]);
    },
    mfaTurnOff(userId) {
      return flag('SELECT identity.mfa_turn_off($1) AS ok', [uuid(userId)]);
    },
    useRecoveryCode(userId, codeHash) {
      return flag('SELECT identity.recovery_code_use($1, $2) AS ok', [
        uuid(userId),
        digest(codeHash),
      ]);
    },
    replaceRecoveryCodes(userId, codeHashes) {
      return flag('SELECT identity.recovery_codes_replace($1, $2) AS ok', [
        uuid(userId),
        codeHashes.map(digest),
      ]);
    },

    async issueToken(t) {
      await client.query('SELECT identity.token_issue($1, $2, $3, $4, make_interval(secs => $5))', [
        t.purpose,
        digest(t.tokenHash),
        t.userId === null ? null : uuid(t.userId),
        t.email,
        seconds(t.ttlSeconds),
      ]);
    },
    async consumeToken(purpose, tokenHash) {
      const r = await one('SELECT * FROM identity.token_consume($1, $2)', [
        purpose,
        digest(tokenHash),
      ]);
      if (!r) return null;
      return { userId: textOrNull(r.user_id), email: textOrNull(r.email) };
    },

    async peekToken(purpose, tokenHash) {
      const r = await one('SELECT * FROM identity.token_peek($1, $2)', [
        purpose,
        digest(tokenHash),
      ]);
      if (!r) return null;
      return { userId: textOrNull(r.user_id), email: textOrNull(r.email) };
    },

    emailHeld(email) {
      return flag('SELECT identity.email_held($1) AS ok', [email]);
    },
    async startEmailChange(c) {
      const r = await one('SELECT * FROM identity.email_change_start($1, $2, $3, $4)', [
        uuid(c.userId),
        c.newEmail,
        digest(c.confirmHash),
        digest(c.cancelHash),
      ]);
      return r ? { oldEmail: text(r.old_email), available: r.available === true } : null;
    },
    async peekEmailChange(userId, confirmHash) {
      const r = await one('SELECT identity.email_change_peek($1, $2) AS email', [
        uuid(userId),
        digest(confirmHash),
      ]);
      return textOrNull(r?.email);
    },
    async confirmEmailChange(userId, confirmHash) {
      const r = await one('SELECT identity.email_change_confirm($1, $2) AS old_email', [
        uuid(userId),
        digest(confirmHash),
      ]);
      return textOrNull(r?.old_email);
    },
    async peekEmailChangeCancel(cancelHash) {
      const r = await one('SELECT * FROM identity.email_change_cancel_peek($1)', [
        digest(cancelHash),
      ]);
      return r ? { userId: text(r.user_id), oldEmail: text(r.old_email) } : null;
    },
    async cancelEmailChange(cancelHash) {
      const r = await one('SELECT identity.email_change_cancel($1) AS told', [digest(cancelHash)]);
      return (r?.told ?? null) as string[] | null;
    },

    async labsOfUser(userId) {
      const found = await rows('SELECT * FROM identity.labs_of_user($1)', [uuid(userId)]);
      return found.map((r) => text(r.tenant_id));
    },

    async peekInvitation(tokenHash) {
      const r = await one('SELECT * FROM identity.invitation_peek($1)', [digest(tokenHash)]);
      if (!r) return null;
      return {
        tenantId: text(r.tenant_id),
        email: text(r.email),
        details: r.details,
        expiresAt: date(r.expires_at),
        state: r.state as InvitationPreview['state'],
      };
    },

    async providerInvoiceLink(hash) {
      const r = await one('SELECT * FROM identity.provider_invoice_link($1)', [digest(hash)]);
      return r ? { tenantId: text(r.tenant_id), linkId: text(r.link_id) } : null;
    },

    async checkReport(hash) {
      const r = await one('SELECT * FROM identity.report_check($1)', [digest(hash)]);
      if (!r) return null;
      return {
        labName: text(r.lab_name),
        labVerified: r.lab_verified === true,
        licenceNumber: r.licence_number === null ? null : text(r.licence_number),
        reportNumber: text(r.report_number),
        reportDate: text(r.report_date),
        status: r.status as ReportCheck['status'],
        interim: r.interim === true,
      };
    },

    async throttleHit(key, p) {
      const r = await one(
        `SELECT * FROM identity.throttle_hit($1, make_interval(secs => $2), $3,
                  make_interval(secs => $4), make_interval(secs => $5), $6)`,
        [
          digest(key),
          seconds(p.windowSeconds),
          p.free,
          seconds(p.baseDelaySeconds),
          seconds(p.maxDelaySeconds),
          p.notifyAt,
        ],
      );
      return {
        failures: Number(r?.failures ?? 0),
        notBefore: dateOrNull(r?.not_before ?? null),
        notify: r?.notify === true,
      };
    },
    async throttleStatus(key, windowSeconds) {
      const r = await one('SELECT * FROM identity.throttle_status($1, make_interval(secs => $2))', [
        digest(key),
        seconds(windowSeconds),
      ]);
      return {
        failures: Number(r?.failures ?? 0),
        notBefore: dateOrNull(r?.not_before ?? null),
        now: date(r?.now),
      };
    },
    async throttleClear(key) {
      await client.query('SELECT identity.throttle_clear($1)', [digest(key)]);
    },

    spendCaptcha(solutionHash, expiresAt) {
      return flag('SELECT identity.captcha_spend($1, $2) AS ok', [digest(solutionHash), expiresAt]);
    },
    async recordEvent(e) {
      await client.query('SELECT identity.record_event($1, $2, $3, $4::inet, $5)', [
        e.userId === null ? null : uuid(e.userId),
        e.event,
        e.sessionId === null ? null : uuid(e.sessionId),
        e.ip,
        e.userAgent,
      ]);
    },
    async queueEmail(e) {
      await client.query('SELECT identity.email_enqueue($1, $2, make_interval(secs => $3))', [
        uuid(e.id),
        e.sealed,
        seconds(e.ttlSeconds),
      ]);
    },
  };
}

const LEFTOVER = `SELECT coalesce(current_setting('app.request_id', true), '') <> ''
  OR coalesce(current_setting('app.tenant_id', true), '') <> ''
  OR coalesce(current_setting('app.user_id', true), '') <> '' AS leftover`;

export async function runInIdentity<T>(
  pool: Pool,
  requestId: string,
  fn: (store: IdentityStore) => Promise<T>,
): Promise<T> {
  if (!REQUEST_ID.test(requestId)) {
    throw new TenantContextError('requestId must be 1 to 128 safe characters');
  }
  const client = await pool.connect();
  let destroy = false;
  let open = false;
  try {
    await client.query('BEGIN');
    open = true;
    await client.query("SELECT set_config('app.request_id', $1, true)", [requestId]);
    const value = await fn(storeFor(client));
    await client.query('COMMIT');
    open = false;
    const after = await client.query<{ leftover: boolean }>(LEFTOVER);
    if (after.rows[0]?.leftover !== false) {
      destroy = true;
      throw new TenantContextError('Context outlived its transaction');
    }
    return value;
  } catch (error) {
    if (open) {
      try {
        await client.query('ROLLBACK');
      } catch {
        destroy = true;
      }
    }
    destroy =
      destroy ||
      !(error instanceof Error) ||
      /Connection terminated|ECONNRESET/i.test(error.message);
    throw error;
  } finally {
    client.release(destroy);
  }
}
