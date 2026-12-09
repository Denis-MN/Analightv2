// Backup codes (D-37, REQ-ACC-15, architecture/21 section 4).
//
// 8 codes of 10 characters from a 32 character alphabet: 50 bits each. They
// are shown once. The database keeps an HMAC of each (a slow hash adds nothing
// at 50 bits, and the HMAC allows a direct lookup). Codes are read leniently:
// case, spaces and dashes are ignored, and the look-alike letters are not in
// the alphabet at all.
import { randomInt } from 'node:crypto';
import type { IdentityKeys } from './secrets.js';

const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
export const CODE_COUNT = 8;
const CODE_LENGTH = 10;

export function newRecoveryCodes(): string[] {
  return Array.from({ length: CODE_COUNT }, () => {
    let code = '';
    for (let i = 0; i < CODE_LENGTH; i++) code += ALPHABET.charAt(randomInt(ALPHABET.length));
    return `${code.slice(0, 5)}-${code.slice(5)}`;
  });
}

/** The canonical form, or null when it can't be a code. */
export function normaliseRecoveryCode(input: string): string | null {
  const code = input.toUpperCase().replace(/[\s-]/g, '');
  if (code.length !== CODE_LENGTH) return null;
  for (const ch of code) if (!ALPHABET.includes(ch)) return null;
  return code;
}

export function recoveryCodeDigest(keys: IdentityKeys, code: string): string {
  const canonical = normaliseRecoveryCode(code);
  if (canonical === null) throw new Error('not a recovery code');
  return keys.mac('recovery', canonical);
}
