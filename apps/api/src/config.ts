// API settings from the environment (P0-06). Parsed once at start-up. A bad
// value stops the API before it listens.
import { isIP } from 'node:net';
import { isStorageEndpoint } from '@labflow/storage';
import { z } from 'zod';

const LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;

export interface ApiConfig {
  readonly host: string;
  readonly port: number;
  readonly databaseUrl: string;
  /** Exact browser origins allowed to call the API with credentials (SEC-B-10). */
  readonly webOrigins: readonly string[];
  /** The web server or load balancer in front, by address. Empty: nobody (security/14). */
  readonly trustedProxies: readonly string[];
  readonly logLevel: (typeof LEVELS)[number];
  /** Root secret for identity keys (architecture/21). 32 characters or more. */
  readonly authSecret: string;
  /** Seals emails for the worker, which holds only this one (SEC-C-45). */
  readonly outboxSecret: string;
  /** Makes the code in a report's QR, and nothing else (security/49). */
  readonly reportCheckKey: string;
  /** TOTP secret encryption keys, "id:secret,...", newest first. */
  readonly mfaKeys: string;
  readonly goTrueUrl: string;
  /** The login service admin token. The API holds no signing key (SEC-C-02). */
  readonly goTrueAdminToken: string;
  /** PBKDF2 iterations per captcha try. Raise it during an attack. */
  readonly captchaCost: number;
  readonly captchaMaxCounter: number;
  /** Sign-in style answers take at least this long (security/15 C3). */
  readonly authMinResponseMs: number;
  /** The picture service, on a network only the API shares with it (SEC-C-62). */
  readonly picturesUrl: string;
  /** Private object storage, S3 compatible (P0-09, ADR-016). */
  readonly storage: {
    readonly endpoint: string;
    readonly region: string;
    readonly bucket: string;
    readonly accessKey: string;
    readonly secretKey: string;
  };
}

function origin(value: string): string {
  const url = new URL(value);
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.origin !== value) throw new Error(`WEB_ORIGINS entry ${value} must be a bare origin`);
  if (url.protocol !== 'https:' && !local) {
    throw new Error(`WEB_ORIGINS entry ${value} must use https`);
  }
  return value;
}

/** An address, or a small range: /24 or narrower, /64 for IPv6. Never "everyone". */
function isProxyAddress(value: string): boolean {
  const [address = '', prefix, extra] = value.split('/');
  const version = isIP(address);
  if (version === 0 || extra !== undefined) return false;
  if (prefix === undefined) return true;
  const bits = Number(prefix);
  return (
    /^\d{1,3}$/.test(prefix) &&
    (version === 4 ? bits >= 24 && bits <= 32 : bits >= 64 && bits <= 128)
  );
}
const list = (value: string): string[] =>
  value
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);

/**
 * The API signs in as labflow_app and nothing else. With the worker's queue
 * login it could read every lab's jobs, and as the owner it could change the
 * schema (security/21 Q3, SEC-C-22). Poolers may add a suffix to the user name.
 */
function isAppLogin(value: string): boolean {
  if (!URL.canParse(value)) return false;
  return !/^labflow_(jobs|owner|auth)\b/i.test(decodeURIComponent(new URL(value).username));
}

const Env = z.object({
  API_HOST: z.string().min(1).default('127.0.0.1'),
  API_PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
  DATABASE_URL: z.string().refine(isAppLogin),
  WEB_ORIGINS: z.string().min(1).default('http://localhost:5173'),
  TRUSTED_PROXIES: z
    .string()
    .default('')
    .refine((v) => list(v).every(isProxyAddress)),
  LOG_LEVEL: z.enum(LEVELS).default('info'),
  AUTH_SECRET: z.string().min(32),
  OUTBOX_SECRET: z.string().min(32),
  REPORT_CHECK_KEY: z.string().min(32),
  MFA_KEYS: z.string().min(34),
  GOTRUE_URL: z.url().default('http://localhost:9999'),
  GOTRUE_ADMIN_TOKEN: z.string().min(20),
  CAPTCHA_COST: z.coerce.number().int().min(100).max(1_000_000).default(1000),
  CAPTCHA_MAX_COUNTER: z.coerce.number().int().min(10).max(1_000_000).default(5000),
  AUTH_MIN_RESPONSE_MS: z.coerce.number().int().min(0).max(5000).default(400),
  PICTURES_URL: z.url({ protocol: /^http$/ }).default('http://127.0.0.1:3100'),
  S3_ENDPOINT: z.string().refine(isStorageEndpoint),
  S3_REGION: z.string().regex(/^[a-z0-9-]{1,40}$/),
  S3_BUCKET: z.string().regex(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/),
  S3_ACCESS_KEY: z.string().min(1),
  S3_SECRET_KEY: z.string().min(16),
});

export function loadConfig(env: Readonly<Record<string, string | undefined>>): ApiConfig {
  const parsed = Env.safeParse(env);
  if (!parsed.success) {
    const names = [...new Set(parsed.error.issues.map((i) => i.path.join('.')))];
    throw new Error(`API settings missing or invalid: ${names.join(', ')}`);
  }
  const e = parsed.data;
  if (e.OUTBOX_SECRET === e.AUTH_SECRET) {
    throw new Error('API settings invalid: OUTBOX_SECRET must not be AUTH_SECRET');
  }
  if ([e.AUTH_SECRET, e.OUTBOX_SECRET].includes(e.REPORT_CHECK_KEY)) {
    throw new Error('API settings invalid: REPORT_CHECK_KEY needs a value of its own');
  }
  return {
    host: e.API_HOST,
    port: e.API_PORT,
    databaseUrl: e.DATABASE_URL,
    webOrigins: e.WEB_ORIGINS.split(',').map((o) => origin(o.trim())),
    trustedProxies: list(e.TRUSTED_PROXIES),
    logLevel: e.LOG_LEVEL,
    authSecret: e.AUTH_SECRET,
    outboxSecret: e.OUTBOX_SECRET,
    reportCheckKey: e.REPORT_CHECK_KEY,
    mfaKeys: e.MFA_KEYS,
    goTrueUrl: e.GOTRUE_URL,
    goTrueAdminToken: e.GOTRUE_ADMIN_TOKEN,
    captchaCost: e.CAPTCHA_COST,
    captchaMaxCounter: e.CAPTCHA_MAX_COUNTER,
    authMinResponseMs: e.AUTH_MIN_RESPONSE_MS,
    picturesUrl: e.PICTURES_URL,
    storage: {
      endpoint: e.S3_ENDPOINT,
      region: e.S3_REGION,
      bucket: e.S3_BUCKET,
      accessKey: e.S3_ACCESS_KEY,
      secretKey: e.S3_SECRET_KEY,
    },
  };
}
