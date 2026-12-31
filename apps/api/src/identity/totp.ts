// TOTP run by the API (D-37, REQ-ACC-15, security/15 answer 2).
//
// RFC 6238 through the otpauth library: SHA-1, 6 digits, 30 second steps, one
// step either side. The secret is 20 random bytes, stored encrypted
// (secrets.ts). verifyTotp returns the step the code belongs to, and the
// database accepts each step once and never an older one, so a code can't be
// replayed (identity.mfa_accept_step).
import { PRODUCT_NAME } from '@labflow/contracts';
import { Secret, TOTP } from 'otpauth';
import { renderSVG } from 'uqr';

export const PERIOD_SECONDS = 30;

export function newTotpSecret(): string {
  return new Secret({ size: 20 }).base32;
}

/** The secret in groups of 4, for typing in by hand (O-07). */
export function groupedSecret(base32: string): string {
  return base32.replace(/(.{4})(?=.)/g, '$1 ');
}

/**
 * The otpauth:// URI and a QR image of it, as a data URL for an <img> element.
 * The web app never inserts the SVG as markup (SEC-B-20).
 */
export function enrolmentQr(base32: string, accountLabel: string): string {
  const uri = new TOTP({
    issuer: PRODUCT_NAME,
    label: accountLabel,
    secret: Secret.fromBase32(base32),
    algorithm: 'SHA1',
    digits: 6,
    period: PERIOD_SECONDS,
  }).toString();
  const svg = renderSVG(uri, { ecc: 'M', border: 2 });
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
}

/** A 6 digit code, spaces allowed (P-06). null when it can't be one. */
export function normaliseTotpCode(input: string): string | null {
  const code = input.replace(/\s/g, '');
  return /^[0-9]{6}$/.test(code) ? code : null;
}

/**
 * The time step the code matches, within one step either side, or null.
 * Steps at or before lastStep are refused here as well as in the database.
 */
export function verifyTotp(
  base32: string,
  code: string,
  nowMs: number,
  lastStep: number,
): number | null {
  const token = normaliseTotpCode(code);
  if (token === null) return null;
  const delta = TOTP.validate({
    token,
    secret: Secret.fromBase32(base32),
    algorithm: 'SHA1',
    digits: 6,
    period: PERIOD_SECONDS,
    timestamp: nowMs,
    window: 1,
    afterCounter: lastStep,
  });
  if (delta === null) return null;
  return Math.floor(nowMs / 1000 / PERIOD_SECONDS) + delta;
}

/** For tests: the code for a moment in time. */
export function totpCodeAt(base32: string, nowMs: number): string {
  return TOTP.generate({
    secret: Secret.fromBase32(base32),
    algorithm: 'SHA1',
    digits: 6,
    period: PERIOD_SECONDS,
    timestamp: nowMs,
  });
}
