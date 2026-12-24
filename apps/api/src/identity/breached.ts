// Breached password check (D-27, REQ-ACC-12, security/15 answer 4).
//
// The approved design: the Pwned Passwords range API (only 5 hex characters
// of a SHA-1 leave the API, with Add-Padding, 2 second timeout, never logged)
// and a bundled list when it is down. Subprocessor register entry SP-01
// (D-78, approved 11 Dec). The bundled list is always consulted too.
import { createHash } from 'node:crypto';

export interface BreachedPasswords {
  isBreached(password: string): Promise<boolean>;
}

/** Passwords long enough to pass the length rule but known from breach lists. */
const KNOWN_BREACHED = [
  '1234567890',
  '12345678910',
  '123456789012',
  '1234567890123456',
  '0987654321',
  '1q2w3e4r5t',
  '1q2w3e4r5t6y',
  'qwertyuiop',
  'qwertyuiop123',
  'qwertyuiopasdfgh',
  'asdfghjkl;',
  'zxcvbnm123',
  'password12',
  'password123',
  'password1234',
  'password12345',
  'passwordpassword',
  'iloveyou123',
  'abcdefghij',
  'abcdefghijklmnop',
  'abc123abc123',
  'qazwsxedcrfv',
  'qazwsxedcrfvtgb',
  '1qaz2wsx3edc',
  '1qaz2wsx3edc4rfv',
  'letmein123',
  'welcome123',
  'admin12345',
  'administrator',
  'changeme123',
  '1111111111',
  '0000000000',
  '123123123123',
  'aaaaaaaaaa',
  'football123',
  'princess123',
  'monkey12345',
  'sunshine123',
  'trustno1trustno1',
  'correcthorsebatterystaple',
] as const;

export function bundledList(extra: readonly string[] = []): BreachedPasswords {
  const known = new Set([...KNOWN_BREACHED, ...extra].map((p) => p.toLowerCase()));
  return { isBreached: (password) => Promise.resolve(known.has(password.toLowerCase())) };
}

export const PWNED_RANGE_URL = 'https://api.pwnedpasswords.com/range/';
/** SP-01 condition: never wait longer than this for the range API. */
export const PWNED_TIMEOUT_MS = 2000;

export interface PwnedOptions {
  readonly fallback: BreachedPasswords;
  /** For tests. Default: global fetch. */
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
  readonly baseUrl?: string;
}

/**
 * The Pwned Passwords range API (k-anonymity). Sends the first 5 hex
 * characters of the SHA-1 and nothing else: no user, IP, email or lab. Padded
 * responses hide how many suffixes matched. If the call fails or is slow, the
 * bundled list decides. Nothing about the call is logged, on success or
 * failure (SP-01 conditions).
 */
export function pwnedRange(options: PwnedOptions): BreachedPasswords {
  const doFetch = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? PWNED_TIMEOUT_MS;
  const baseUrl = options.baseUrl ?? PWNED_RANGE_URL;
  return {
    async isBreached(password) {
      if (await options.fallback.isBreached(password)) return true;
      const sha1 = createHash('sha1').update(password, 'utf8').digest('hex').toUpperCase();
      const prefix = sha1.slice(0, 5);
      const suffix = sha1.slice(5);
      try {
        const response = await doFetch(`${baseUrl}${prefix}`, {
          headers: { 'Add-Padding': 'true' },
          signal: AbortSignal.timeout(timeoutMs),
          redirect: 'error',
        });
        if (!response.ok) return false;
        const body = await response.text();
        for (const line of body.split('\n')) {
          const [hash, count] = line.trim().split(':');
          // Padding rows have a count of 0.
          if (hash === suffix && Number(count) > 0) return true;
        }
        return false;
      } catch {
        // Down or slow: the bundled list already said no. Deliberately silent.
        return false;
      }
    },
  };
}
