// Words about a new password (P-07, D-27, REQ-ACC-12). The API decides. The meter
// only helps while typing, so it never says a password is accepted.
import type { ApiError } from './api.js';

const WORDS: Readonly<Record<string, string>> = {
  too_short: 'Too short',
  breached: 'This password has appeared in a data breach. Choose another.',
  contains_personal: "Don't use your name, email or lab name.",
};

/** Why the API refused the password, or null when that wasn't the problem. */
export function passwordProblem(error: ApiError, field = 'password'): string | null {
  const wrong = error.fields.find((f) => f.pointer === `/body/${field}`);
  if (error.code !== 'PASSWORD_REJECTED' || !wrong) return null;
  return WORDS[wrong.code] ?? wrong.message;
}

export interface Strength {
  /** Filled segments, 0 to 4. */
  readonly level: 0 | 1 | 2 | 3 | 4;
  readonly label: string;
}

/** mayHaveTwoStep: a reset doesn't know, so 10 characters may be enough there. */
export function strengthOf(password: string, mayHaveTwoStep: boolean): Strength {
  const characters = Array.from(password);
  if (characters.length === 0) return { level: 0, label: '' };
  if (characters.length < 10) return { level: 1, label: 'Too short' };
  if (characters.length < 15) {
    return mayHaveTwoStep
      ? { level: 2, label: 'Long enough only if two-step sign in is on' }
      : { level: 1, label: 'Too short' };
  }
  if (new Set(characters).size < 8) return { level: 2, label: 'Easy to guess' };
  return characters.length < 20 ? { level: 3, label: 'Good' } : { level: 4, label: 'Strong' };
}
