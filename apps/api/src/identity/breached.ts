// Breached password check (D-27, REQ-ACC-12, security/15 answer 4).
//
// The approved design: the Pwned Passwords range API (only 5 hex characters
// of a SHA-1 leave the API, with Add-Padding, 2 second timeout, never logged)
// and a bundled list when it is down. The range API client waits for the PM's
// subprocessor register entry, as Security asked. Until then the bundled list
// is the only check, and it is always consulted.
export interface BreachedPasswords {
  isBreached(password: string): Promise<boolean>;
}

/**
 * Passwords long enough to pass the length rule but known from breach lists.
 * A stand-in for the bundled list, which arrives with the range API client.
 */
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
