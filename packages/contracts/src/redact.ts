// redact(): the one allow-list for everything we log, trace or report
// (REQ-NFR-13, CTL-72, doc 14 "Code level" 1, SEC-B-05).
//
// It works by allow-list, not by hunting for patient data. A field is kept only
// if its name is on the list below and its value has the expected shape: ids
// must be UUIDs, routes must be templates, codes must be codes. Anything else,
// including every nested object, becomes "[redacted]". The key stays, so a
// wrong log call is easy to spot.
//
// Errors keep their class name, code and stack frames. The message never
// survives: database and library messages can quote the values involved.
// Log messages must be event names such as "request.completed".

export const REDACTED = '[redacted]';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EVENT = /^[a-z][a-z0-9_]{0,31}(\.[a-z][a-z0-9_]{0,31}){0,4}$/;
const REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const ERROR_CLASS = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const CODE = /^[A-Z0-9_]{1,64}$/;
const HOSTNAME = /^[A-Za-z0-9.-]{1,253}$/;
// A route template: literal words of at most 32 characters, or :params. A UUID
// (36 characters) or anything with a query string can't match.
const ROUTE = /^(\/(:[A-Za-z][A-Za-z0-9]{0,31}|[a-z][a-z0-9-]{0,31}|\*))+$|^unmatched$/;
const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
const LEVELS = new Set(['trace', 'debug', 'info', 'warn', 'error', 'fatal']);
const MAX_FRAMES = 20;

type Rule = (value: unknown) => unknown;

const matches =
  (pattern: RegExp): Rule =>
  (v) =>
    typeof v === 'string' && pattern.test(v) ? v : undefined;
const integer: Rule = (v) => (Number.isSafeInteger(v) ? v : undefined);
const number: Rule = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const boolean: Rule = (v) => (typeof v === 'boolean' ? v : undefined);
const uuid = matches(UUID);

const RULES: Readonly<Record<string, Rule>> = {
  level: (v) => (LEVELS.has(v as string) || Number.isSafeInteger(v) ? v : undefined),
  time: number,
  pid: integer,
  hostname: matches(HOSTNAME),
  msg: matches(EVENT),
  requestId: matches(REQUEST_ID),
  tenantId: uuid,
  userId: uuid,
  membershipId: uuid,
  jobId: uuid,
  topic: matches(EVENT),
  route: matches(ROUTE),
  method: (v) => (METHODS.has(v as string) ? v : undefined),
  statusCode: integer,
  durationMs: number,
  errorClass: matches(ERROR_CLASS),
  code: matches(CODE),
  stack: (v) => (Array.isArray(v) && v.every((f) => typeof f === 'string') ? v : undefined),
  port: integer,
  count: integer,
  replayed: boolean,
};

/** Class name, code and stack frames of an error. Never its message. */
export function errorFields(error: unknown): Record<string, unknown> {
  if (typeof error !== 'object' || error === null) return { errorClass: REDACTED };
  const out: Record<string, unknown> = {};
  const name = (error as { name?: unknown }).name;
  const ctor = (error as { constructor?: { name?: unknown } }).constructor?.name;
  const errorClass = [name, ctor].find((n) => typeof n === 'string' && ERROR_CLASS.test(n));
  out['errorClass'] = errorClass ?? REDACTED;
  const code = (error as { code?: unknown }).code;
  if (typeof code === 'string' && CODE.test(code)) out['code'] = code;
  const stack = (error as { stack?: unknown }).stack;
  const message = (error as { message?: unknown }).message;
  if (typeof stack === 'string') {
    // The stack starts with "Name: message". Drop that part first, so a
    // message line shaped like a frame can't slip through.
    const text = typeof message === 'string' ? message : '';
    const head = text === '' ? -1 : stack.indexOf(text);
    const frames = (head >= 0 ? stack.slice(head + text.length) : stack)
      .split('\n')
      .filter((line) => /^\s+at \S/.test(line))
      .slice(0, MAX_FRAMES)
      .map((line) => line.trim());
    if (frames.length > 0) out['stack'] = frames;
  }
  return out;
}

/** The allow-listed copy of a log record. Never throws. */
export function redact(record: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (key === 'err' || key === 'error') {
      Object.assign(out, errorFields(value));
      continue;
    }
    const rule = Object.hasOwn(RULES, key) ? RULES[key] : undefined;
    const safe = rule ? rule(value) : undefined;
    out[key] = safe === undefined ? REDACTED : safe;
  }
  return out;
}

/** A log message, if it is an event name. */
export function safeMessage(message: unknown): string {
  return typeof message === 'string' && EVENT.test(message) ? message : REDACTED;
}
