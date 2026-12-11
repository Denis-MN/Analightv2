// Captcha: ALTCHA proof of work, served by our own API (REQ-ACC-14,
// security/15 answer 3). No third party, no cookies, nothing for the
// subprocessor register.
//
// Challenges are signed with our key and expire after 5 minutes. A solved
// challenge is accepted once: its signature's digest is spent in
// identity.captcha_spent. The cost is a setting we can raise during an attack.
import { randomInt } from 'node:crypto';
import { createChallenge, verifySolution, type Challenge, type Solution } from 'altcha-lib';
import { deriveKey } from 'altcha-lib/algorithms/pbkdf2';
import { tokenDigest } from './secrets.js';

export const CAPTCHA_TTL_SECONDS = 5 * 60;
const ALGORITHM = 'PBKDF2/SHA-256';
const MAX_PAYLOAD = 4096;

export interface CaptchaOptions {
  /** HMAC key for signing challenges, from IdentityKeys.key('captcha'). */
  readonly key: Buffer;
  /** PBKDF2 iterations the browser must find a counter for. */
  readonly cost: number;
  /** The highest counter the browser may have to try. */
  readonly maxCounter: number;
}

export interface Captcha {
  challenge(nowMs: number): Promise<Challenge>;
  /**
   * The digest to spend and when it expires, or null when the payload is
   * malformed, unsigned, expired or wrong. The caller must still spend it.
   */
  check(payload: string, nowMs: number): Promise<{ spendKey: string; expiresAt: Date } | null>;
}

interface Payload {
  challenge: Challenge;
  solution: Solution;
}

function parse(payload: string): Payload | null {
  if (payload.length > MAX_PAYLOAD) return null;
  try {
    const json = Buffer.from(payload, 'base64').toString('utf8');
    const value = JSON.parse(json) as Partial<Payload> | null;
    if (!value || typeof value !== 'object') return null;
    const { challenge, solution } = value;
    if (!challenge || typeof challenge !== 'object' || typeof challenge.parameters !== 'object') {
      return null;
    }
    if (!solution || typeof solution !== 'object') return null;
    if (typeof challenge.signature !== 'string') return null;
    return { challenge, solution };
  } catch {
    return null;
  }
}

export function altcha(options: CaptchaOptions): Captcha {
  const secret = options.key.toString('hex');
  return {
    challenge(nowMs) {
      const counter = randomInt(options.maxCounter);
      return createChallenge({
        algorithm: ALGORITHM,
        cost: options.cost,
        counter,
        deriveKey,
        expiresAt: new Date(nowMs + CAPTCHA_TTL_SECONDS * 1000),
        hmacSignatureSecret: secret,
        hmacKeySignatureSecret: `${secret}:key`,
      });
    },
    async check(payload, nowMs) {
      const parsed = parse(payload);
      if (!parsed) return null;
      const expires = parsed.challenge.parameters.expiresAt;
      if (typeof expires !== 'number' || expires * 1000 <= nowMs) return null;
      if (parsed.challenge.parameters.algorithm !== ALGORITHM) return null;
      let verified: boolean;
      try {
        const result = await verifySolution({
          challenge: parsed.challenge,
          solution: parsed.solution,
          deriveKey,
          hmacSignatureSecret: secret,
          hmacKeySignatureSecret: `${secret}:key`,
        });
        verified = result.verified && !result.expired;
      } catch {
        verified = false;
      }
      if (!verified) return null;
      return {
        spendKey: tokenDigest(parsed.challenge.signature ?? ''),
        expiresAt: new Date(expires * 1000),
      };
    },
  };
}
