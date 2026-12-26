// The login service behind an adapter (ADR-004, architecture/21 section 6).
//
// GoTrue only checks passwords and stores their hashes. The tokens its password
// grant returns are revoked at once and never stored or sent to the browser.
// MFA runs in the API (security/15 answer 2). The admin token is the only
// GoTrue credential the API holds (SEC-C-02); it never signs anything.
export interface IdentityProvider {
  /** The user id when the password is right, otherwise null. */
  checkPassword(email: string, password: string): Promise<string | null>;
  /** Creates a user with a confirmed email at the login service. We track verification ourselves. */
  createUser(email: string, password: string): Promise<string>;
  setPassword(userId: string, password: string): Promise<void>;
  /**
   * The address the person signs in with. Setting the one they have changes
   * nothing. False when another user of the login service has it.
   */
  setEmail(userId: string, email: string): Promise<boolean>;
  /** Takes back an account that was just made. Never for an account in use. */
  deleteUser(userId: string): Promise<void>;
}

export class IdentityProviderError extends Error {
  override readonly name = 'IdentityProviderError';
}

export interface GoTrueOptions {
  readonly url: string;
  readonly adminToken: string;
  /** Per call. The login service is on the private network, so it should be quick. */
  readonly timeoutMs?: number;
  readonly fetch?: typeof fetch;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function userIdFrom(body: unknown): string {
  const direct = (body as { id?: unknown } | null)?.id;
  const nested = (body as { user?: { id?: unknown } } | null)?.user?.id;
  const id = typeof nested === 'string' ? nested : direct;
  if (typeof id !== 'string' || !UUID.test(id)) {
    throw new IdentityProviderError('login service returned no user id');
  }
  return id;
}

export function goTrue(options: GoTrueOptions): IdentityProvider {
  const base = options.url.replace(/\/+$/, '');
  const doFetch = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 5000;

  const call = async (
    path: string,
    init: { method: string; body?: unknown; bearer?: string | undefined },
  ): Promise<{ status: number; body: unknown }> => {
    let response: Response;
    try {
      response = await doFetch(`${base}${path}`, {
        method: init.method,
        headers: {
          'content-type': 'application/json',
          ...(init.bearer ? { authorization: `Bearer ${init.bearer}` } : {}),
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'error',
      });
    } catch {
      // The cause may echo the request. Keep only the fact that it failed.
      throw new IdentityProviderError('login service unreachable');
    }
    const text = await response.text();
    let body: unknown;
    try {
      body = text ? (JSON.parse(text) as unknown) : null;
    } catch {
      body = null;
    }
    return { status: response.status, body };
  };

  const admin = (path: string, method: string, body: unknown) =>
    call(path, { method, body, bearer: options.adminToken });

  return {
    async checkPassword(email, password) {
      const r = await call('/token?grant_type=password', {
        method: 'POST',
        body: { email, password },
      });
      if (r.status === 400 || r.status === 401 || r.status === 422) return null;
      if (r.status !== 200)
        throw new IdentityProviderError(`password check failed (${String(r.status)})`);
      const userId = userIdFrom(r.body);
      const access = (r.body as { access_token?: unknown }).access_token;
      if (typeof access === 'string') {
        // We never use these tokens. Revoke them straight away.
        await call('/logout?scope=local', { method: 'POST', bearer: access });
      }
      return userId;
    },
    async createUser(email, password) {
      const r = await admin('/admin/users', 'POST', { email, password, email_confirm: true });
      if (r.status !== 200 && r.status !== 201) {
        throw new IdentityProviderError(`create user failed (${String(r.status)})`);
      }
      return userIdFrom(r.body);
    },
    async setPassword(userId, password) {
      if (!UUID.test(userId)) throw new IdentityProviderError('bad user id');
      const r = await admin(`/admin/users/${userId}`, 'PUT', { password });
      if (r.status !== 200)
        throw new IdentityProviderError(`set password failed (${String(r.status)})`);
    },
    async setEmail(userId, email) {
      if (!UUID.test(userId)) throw new IdentityProviderError('bad user id');
      // We checked the address ourselves, so no email from the login service.
      const r = await admin(`/admin/users/${userId}`, 'PUT', { email, email_confirm: true });
      // On this call GoTrue passes on Postgres's own unique error, with status 500.
      const problem = r.body as { code?: unknown; error_code?: unknown } | null;
      if (problem?.code === '23505' || problem?.error_code === 'email_exists') return false;
      if (r.status !== 200)
        throw new IdentityProviderError(`set email failed (${String(r.status)})`);
      return true;
    },
    async deleteUser(userId) {
      if (!UUID.test(userId)) throw new IdentityProviderError('bad user id');
      const r = await admin(`/admin/users/${userId}`, 'DELETE', { should_soft_delete: false });
      if (r.status !== 200)
        throw new IdentityProviderError(`delete user failed (${String(r.status)})`);
    },
  };
}
