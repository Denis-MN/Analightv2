// API settings from the environment (P0-06). Parsed once at start-up. A bad
// value stops the API before it listens.
import { z } from 'zod';

const LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;

export interface ApiConfig {
  readonly host: string;
  readonly port: number;
  readonly databaseUrl: string;
  /** Exact browser origins allowed to call the API with credentials (SEC-B-10). */
  readonly webOrigins: readonly string[];
  readonly logLevel: (typeof LEVELS)[number];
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

const Env = z.object({
  API_HOST: z.string().min(1).default('127.0.0.1'),
  API_PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
  DATABASE_URL: z.string().min(1),
  WEB_ORIGINS: z.string().min(1).default('http://localhost:5173'),
  LOG_LEVEL: z.enum(LEVELS).default('info'),
});

export function loadConfig(env: Readonly<Record<string, string | undefined>>): ApiConfig {
  const parsed = Env.safeParse(env);
  if (!parsed.success) {
    const names = [...new Set(parsed.error.issues.map((i) => i.path.join('.')))];
    throw new Error(`API settings missing or invalid: ${names.join(', ')}`);
  }
  const e = parsed.data;
  return {
    host: e.API_HOST,
    port: e.API_PORT,
    databaseUrl: e.DATABASE_URL,
    webOrigins: e.WEB_ORIGINS.split(',').map((o) => origin(o.trim())),
    logLevel: e.LOG_LEVEL,
  };
}
