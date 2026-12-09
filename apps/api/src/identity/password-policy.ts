// Password rule (D-27, REQ-ACC-12, security/15 C4).
//
// No composition rules and no forced expiry. At least 15 characters without
// MFA, 10 with it. At most 64 characters and 72 bytes of UTF-8, whichever is
// smaller: the login service hashes with bcrypt, which ignores everything past
// 72 bytes, so a longer password is refused, never cut. No normalisation:
// imported bcrypt hashes were made from the raw input (D-21).
// It must not contain the email's local part, the person's name or the lab
// name (parts of 4 characters or more, case ignored). The breached list check
// is separate (breached.ts) because it may call out.

export const MIN_WITHOUT_MFA = 15;
export const MIN_WITH_MFA = 10;
export const MAX_CHARS = 64;
export const MAX_BYTES = 72;

export type PasswordProblem = 'too_short' | 'too_long' | 'too_many_bytes' | 'contains_personal';

export interface PasswordContext {
  readonly mfaEnabled: boolean;
  readonly email?: string;
  readonly fullName?: string;
  readonly labName?: string;
}

function personalParts(ctx: PasswordContext): string[] {
  const parts: string[] = [];
  const local = ctx.email?.split('@')[0];
  if (local) parts.push(local, ...local.split(/[^\p{L}\p{N}]+/u));
  for (const text of [ctx.fullName, ctx.labName]) {
    if (text) parts.push(...text.split(/[^\p{L}\p{N}]+/u));
  }
  return [...new Set(parts.map((p) => p.toLowerCase()).filter((p) => Array.from(p).length >= 4))];
}

/** Problems with the password, in a fixed order. Empty means it passes this check. */
export function checkPasswordRule(password: string, ctx: PasswordContext): PasswordProblem[] {
  const problems: PasswordProblem[] = [];
  const chars = Array.from(password).length;
  const min = ctx.mfaEnabled ? MIN_WITH_MFA : MIN_WITHOUT_MFA;
  if (chars < min) problems.push('too_short');
  if (chars > MAX_CHARS) problems.push('too_long');
  if (Buffer.byteLength(password, 'utf8') > MAX_BYTES) problems.push('too_many_bytes');
  const lower = password.toLowerCase();
  if (personalParts(ctx).some((part) => lower.includes(part))) problems.push('contains_personal');
  return problems;
}
