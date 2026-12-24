// Breached password check (D-27, REQ-ACC-12, security/15 answer 4).
//
// The approved design: the Pwned Passwords range API (only 5 hex characters
// of a SHA-1 leave the API, with Add-Padding, 2 second timeout, never logged)
// and a bundled list when it is down. Subprocessor register entry SP-01
// (D-78, approved 11 Dec). The bundled list is always consulted too.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export interface BreachedPasswords {
  isBreached(password: string): Promise<boolean>;
}

const LIST_FILE = new URL('../../assets/breached-passwords.bin', import.meta.url);
const ENTRY_BYTES = 8;
const LIST_ENTRIES = 100_000;

/** Known from breach lists, but not in the bundled file. */
const ALSO_KNOWN = ['trustno1trustno1', 'correcthorsebatterystaple'] as const;

/** The start of the SHA-1, as scripts/build-breached-list.mjs stores it. */
const entryFor = (password: string): Buffer =>
  createHash('sha1').update(password.toLowerCase(), 'utf8').digest().subarray(0, ENTRY_BYTES);

function contains(list: Buffer, entry: Buffer): boolean {
  let low = 0;
  let high = list.length / ENTRY_BYTES - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const order = list.compare(entry, 0, ENTRY_BYTES, mid * ENTRY_BYTES, (mid + 1) * ENTRY_BYTES);
    if (order === 0) return true;
    if (order < 0) low = mid + 1;
    else high = mid - 1;
  }
  return false;
}

/**
 * The 100,000 most common breached passwords of 10 characters or more, as
 * sorted hash prefixes (SEC-C-33, assets/README.md). A missing or cut file
 * stops the API at start-up, so the check can't quietly become weaker.
 */
export function bundledList(extra: readonly string[] = []): BreachedPasswords {
  const list = readFileSync(LIST_FILE);
  if (list.length !== LIST_ENTRIES * ENTRY_BYTES) {
    throw new Error('The bundled breached password list is damaged');
  }
  const also = new Set([...ALSO_KNOWN, ...extra].map((p) => p.toLowerCase()));
  return {
    isBreached: (password) =>
      Promise.resolve(also.has(password.toLowerCase()) || contains(list, entryFor(password))),
  };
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
