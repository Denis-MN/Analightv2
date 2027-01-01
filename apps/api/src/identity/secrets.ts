// Keys and digests for identity (P0-07, architecture/21, security/15).
//
// One root secret (AUTH_SECRET) gives a separate key per purpose by HKDF, so a
// key used for one job can never verify another. The TOTP encryption keys are
// separate (MFA_KEYS) because they need rotation with a key id.
// Locally both come from .env; in staging from the secrets manager.
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

export type KeyPurpose = 'csrf' | 'throttle' | 'recovery' | 'captcha' | 'invoice-code';

export interface IdentityKeys {
  /** HMAC-SHA256 of value under the purpose's key, as hex. */
  mac(purpose: KeyPurpose, value: string): string;
  /** The raw key, for libraries that take one (captcha). */
  key(purpose: KeyPurpose): Buffer;
  encryptMfaSecret(secret: string): { secretEnc: string; keyId: string };
  /** null when the key id is unknown or the data was tampered with. */
  decryptMfaSecret(secretEnc: string, keyId: string): string | null;
}

const MIN_SECRET = 32;
const KEY_ID = /^[a-z0-9_-]{1,32}$/;

function derive(secret: string, info: string): Buffer {
  return Buffer.from(hkdfSync('sha256', secret, 'labflow-identity-v1', info, 32));
}

/**
 * authSecret: at least 32 characters.
 * mfaKeys: "id:secret,id:secret". The first is used to encrypt, all to decrypt.
 */
export function createIdentityKeys(authSecret: string, mfaKeys: string): IdentityKeys {
  if (authSecret.length < MIN_SECRET) throw new Error('AUTH_SECRET is too short');
  const purposeKeys = new Map<KeyPurpose, Buffer>(
    (['csrf', 'throttle', 'recovery', 'captcha', 'invoice-code'] as const).map((p) => [
      p,
      derive(authSecret, p),
    ]),
  );
  const mfa = mfaKeys.split(',').map((entry) => {
    const at = entry.indexOf(':');
    const id = entry.slice(0, at).trim();
    const secret = entry.slice(at + 1).trim();
    if (at < 1 || !KEY_ID.test(id) || secret.length < MIN_SECRET) {
      throw new Error('MFA_KEYS must be id:secret pairs, each secret 32 characters or more');
    }
    return { id, key: derive(secret, 'mfa-secret') };
  });
  const current = mfa[0];
  if (!current) throw new Error('MFA_KEYS is empty');

  const keyFor = (purpose: KeyPurpose): Buffer => {
    const k = purposeKeys.get(purpose);
    if (!k) throw new Error('unknown key purpose');
    return k;
  };

  return {
    mac: (purpose, value) => createHmac('sha256', keyFor(purpose)).update(value).digest('hex'),
    key: keyFor,
    encryptMfaSecret(secret) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', current.key, iv);
      cipher.setAAD(Buffer.from(current.id));
      const body = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
      const blob = Buffer.concat([iv, cipher.getAuthTag(), body]);
      return { secretEnc: blob.toString('base64url'), keyId: current.id };
    },
    decryptMfaSecret(secretEnc, keyId) {
      const entry = mfa.find((m) => m.id === keyId);
      if (!entry) return null;
      try {
        const blob = Buffer.from(secretEnc, 'base64url');
        const decipher = createDecipheriv('aes-256-gcm', entry.key, blob.subarray(0, 12));
        decipher.setAAD(Buffer.from(keyId));
        decipher.setAuthTag(blob.subarray(12, 28));
        return Buffer.concat([decipher.update(blob.subarray(28)), decipher.final()]).toString(
          'utf8',
        );
      } catch {
        return null;
      }
    },
  };
}

/** A new random token for a cookie or an email link: 32 bytes, base64url. */
export function newToken(): string {
  return randomBytes(32).toString('base64url');
}

/** What the database stores for a token: its SHA-256 as hex. */
export function tokenDigest(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** Constant-time comparison of two strings. */
export function sameString(a: string, b: string): boolean {
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Emails are compared in one form: trimmed and lower case. */
export function normaliseEmail(email: string): string {
  return email.trim().toLowerCase();
}
