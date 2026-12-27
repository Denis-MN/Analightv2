// Route contracts (P0-06, doc 06, doc 05 section 2, CTL-01, CTL-11, CTL-73).
//
// Every API route is declared here first, with its access rule, and the API
// refuses to start with a route that wasn't (default deny). defineRoute()
// checks the rules that keep patient data and tenant ids out of the wrong
// places, so a bad contract fails when the module loads, in every test:
//   * the access rule is explicit: public, any signed-in user, or a lab
//     permission. Lab routes, and only lab routes, start /labs/:labId;
//   * path parameters are UUIDs and nothing else, so no name, phone or token
//     can sit in a path (REQ-NFR-14);
//   * query parameters come from SAFE_QUERY_KEYS only;
//   * query and body schemas are strict, so unknown fields are refused, and
//     no field may name a tenant or lab (the lab comes from the path, CTL-01);
//   * every object in a response is strict at every depth, so a field the
//     contract doesn't list fails the request instead of reaching the
//     browser (P0-07, security/15 C6);
//   * Idempotency-Key routes are lab POSTs, because the key is stored in the
//     request's own lab transaction;
//   * only signed-in user routes may also accept a locked or MFA-pending
//     session (the sign-in steps), and step-up is for lab routes (P0-07).
import { z } from 'zod';
import { SAFE_QUERY_KEYS, TENANT_KEY_PATTERN } from './http.js';
import { PERMISSIONS, type Permission } from './permissions.js';

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export type Access =
  | { readonly kind: 'public' }
  | { readonly kind: 'user' }
  | { readonly kind: 'lab'; readonly permission: Permission };

/** Session states besides 'active' that a user route may accept (architecture/21). */
export type ExtraSessionState = 'mfa_pending' | 'locked';

export interface RouteContract {
  /** Stable operation id, for OpenAPI and logs. camelCase. */
  readonly id: string;
  readonly method: Method;
  /** Relative to API_PREFIX. Parameters as :name, for example /labs/:labId/visits/:visitId. */
  readonly path: string;
  readonly summary: string;
  readonly access: Access;
  readonly query?: z.ZodObject;
  readonly body?: z.ZodObject;
  /** Every response is parsed by this, so fields it doesn't name never leave the API. */
  readonly response: z.ZodType;
  /** Success status. Default 200. */
  readonly status?: 200 | 201 | 202 | 204;
  readonly idempotent?: boolean;
  /** User routes only: also run for these session states. Default: active sessions only. */
  readonly allowStates?: readonly ExtraSessionState[];
  /** Lab routes only: needs an MFA code from the last 15 minutes (REQ-ACC-16, SEC-B-07). */
  readonly stepUp?: boolean;
  /**
   * A lab POST that only reads, because what it looks for can't be in an address
   * (SEC-B-06). Treated as a read: works in a read-only lab, and an Auditor's is
   * recorded.
   */
  readonly reads?: boolean;
  /** A lab GET of one person's record: every look is recorded, whoever it is (SEC-B-15). */
  readonly recordsView?: boolean;
  /** A read whose handler records it, for everyone, because it adds what it found. */
  readonly recordsItself?: boolean;
  /** The largest body, for a route that takes a picture. Default: the API's 1 MB. */
  readonly maxBodyBytes?: number;
}

/** The parameter names in a path template. */
export type PathParamNames<P extends string> = P extends `${string}:${infer Name}/${infer Rest}`
  ? Name | PathParamNames<`/${Rest}`>
  : P extends `${string}:${infer Name}`
    ? Name
    : never;

export type ParamsOf<C extends RouteContract> = Readonly<Record<PathParamNames<C['path']>, string>>;
export type QueryOf<C extends RouteContract> = C['query'] extends z.ZodObject
  ? z.output<C['query']>
  : Record<string, never>;
export type BodyOf<C extends RouteContract> = C['body'] extends z.ZodObject
  ? z.output<C['body']>
  : undefined;
export type ResponseOf<C extends RouteContract> = z.input<C['response']>;
/** What a client sends: fields with a default may be left out. */
export type SentBodyOf<C extends RouteContract> = C['body'] extends z.ZodObject
  ? z.input<C['body']>
  : undefined;
/** What a client holds after parsing the answer. */
export type AnswerOf<C extends RouteContract> = z.output<C['response']>;

export class ContractError extends Error {
  override readonly name = 'ContractError';
}

const SEGMENT = /^(:[a-z][A-Za-z0-9]{0,31}|[a-z][a-z0-9-]{0,31})$/;
const ID = /^[a-z][A-Za-z0-9]{0,63}$/;
/** No route takes more than this. The web server refuses anything above 2 MB. */
export const MAX_BODY_BYTES = 1_500_000;
const LAB_PREFIX = '/labs/:labId';
/** Body keys an idempotent route may never have (SEC-C-28). */
export const CREDENTIAL_KEY_PATTERN = /password|secret|code|pin|token|otp/i;

/** Path parameter names, in order. */
export function pathParams(path: string): string[] {
  return path
    .split('/')
    .filter((s) => s.startsWith(':'))
    .map((s) => s.slice(1));
}

/** A schema for a route's path parameters: every one a UUID. */
export function paramsSchema(path: string): z.ZodObject {
  return z.strictObject(Object.fromEntries(pathParams(path).map((name) => [name, z.uuid()])));
}

function isStrict(schema: z.ZodObject): boolean {
  return schema.def.catchall instanceof z.ZodNever;
}

/** Every object schema inside a schema, at any depth, the schema itself included. */
function objectsIn(schema: z.ZodType, seen = new Set<z.ZodType>()): z.ZodObject[] {
  if (seen.has(schema)) return [];
  seen.add(schema);
  const found: z.ZodObject[] = schema instanceof z.ZodObject ? [schema] : [];
  const def = schema.def as unknown as Record<string, unknown>;
  const children: unknown[] = Object.values(def);
  if (schema instanceof z.ZodObject) {
    const shape: Record<string, unknown> = schema.shape;
    children.push(...Object.values(shape));
  }
  for (const value of children) {
    const items: unknown[] = Array.isArray(value) ? value : [value];
    for (const item of items) if (item instanceof z.ZodType) found.push(...objectsIn(item, seen));
  }
  return found;
}

/** Every object key in a schema, at any depth, so a nested tenant_id is caught too. */
function schemaKeys(schema: z.ZodType, seen = new Set<z.ZodType>()): string[] {
  if (seen.has(schema)) return [];
  seen.add(schema);
  const def = schema.def as unknown as Record<string, unknown>;
  const keys: string[] = [];
  if (schema instanceof z.ZodObject) {
    for (const [key, child] of Object.entries(schema.shape)) {
      keys.push(key, ...schemaKeys(child as z.ZodType, seen));
    }
    return keys;
  }
  for (const value of Object.values(def)) {
    if (value instanceof z.ZodType) keys.push(...schemaKeys(value, seen));
    if (Array.isArray(value)) {
      for (const item of value) if (item instanceof z.ZodType) keys.push(...schemaKeys(item, seen));
    }
  }
  return keys;
}

function check(contract: RouteContract): void {
  const fail = (why: string): never => {
    throw new ContractError(`Route ${contract.method} ${contract.path}: ${why}`);
  };
  if (!ID.test(contract.id)) fail('id must be camelCase letters and digits');
  if (!contract.path.startsWith('/') || contract.path.endsWith('/')) {
    fail('path must start with / and not end with /');
  }
  const segments = contract.path.split('/').slice(1);
  if (segments.some((s) => !SEGMENT.test(s))) {
    fail('path segments must be lower case words or :params');
  }
  const names = pathParams(contract.path);
  if (new Set(names).size !== names.length) fail('a path parameter appears twice');

  const access = contract.access as Access | undefined;
  if (!access) fail('access must be declared (default deny)');
  const isLabPath = contract.path === LAB_PREFIX || contract.path.startsWith(`${LAB_PREFIX}/`);
  if (access?.kind === 'lab') {
    if (!isLabPath) fail(`lab routes must start with ${LAB_PREFIX}`);
    if (!(PERMISSIONS as readonly string[]).includes(access.permission)) {
      fail(`unknown permission ${access.permission}`);
    }
  } else {
    if (isLabPath) fail('a route under /labs/:labId must declare a lab permission');
    if (names.includes('labId')) fail(':labId is only for lab routes');
  }

  if (contract.query) {
    if (!isStrict(contract.query)) fail('query schema must be strict (z.strictObject)');
    const bad = Object.keys(contract.query.shape).filter(
      (k) => !(SAFE_QUERY_KEYS as readonly string[]).includes(k),
    );
    if (bad.length > 0) fail(`query keys not in SAFE_QUERY_KEYS: ${bad.join(', ')}`);
  }
  if (contract.body) {
    if (contract.method === 'GET' || contract.method === 'DELETE') {
      fail(`${contract.method} routes take no body`);
    }
    if (!isStrict(contract.body)) fail('body schema must be strict (z.strictObject)');
    const tenantKeys = schemaKeys(contract.body).filter((k) => TENANT_KEY_PATTERN.test(k));
    if (tenantKeys.length > 0) fail(`body names a tenant or lab: ${tenantKeys.join(', ')}`);
  }
  if (contract.idempotent && (contract.method !== 'POST' || access?.kind !== 'lab')) {
    fail('only lab POST routes can take an Idempotency-Key');
  }
  // SEC-C-28: a stored response must never be keyed on a credential, so an
  // idempotent body can't carry one at any depth.
  if (contract.idempotent && contract.body) {
    const secret = schemaKeys(contract.body).filter((k) => CREDENTIAL_KEY_PATTERN.test(k));
    if (secret.length > 0) fail(`idempotent body carries a credential: ${secret.join(', ')}`);
  }
  const max = contract.maxBodyBytes;
  if (max !== undefined && (!contract.body || max <= 0 || max > MAX_BODY_BYTES)) {
    fail('maxBodyBytes needs a body and has a ceiling');
  }
  if (contract.allowStates && access?.kind !== 'user') {
    fail('allowStates is for signed-in user routes only');
  }
  if (
    contract.reads &&
    (contract.method !== 'POST' || access?.kind !== 'lab' || contract.idempotent)
  ) {
    fail('reads is for lab POST routes without an Idempotency-Key');
  }
  if (contract.recordsView && (contract.method !== 'GET' || access?.kind !== 'lab')) {
    fail('recordsView is for lab GET routes');
  }
  if (
    contract.recordsItself &&
    (!(contract.reads || contract.method === 'GET') ||
      access?.kind !== 'lab' ||
      contract.recordsView)
  ) {
    fail('recordsItself is for lab routes that only read');
  }
  if (contract.stepUp && access?.kind !== 'lab') fail('stepUp is for lab routes only');
  if (objectsIn(contract.response).some((o) => !isStrict(o))) {
    fail('response objects must be strict at every depth (z.strictObject)');
  }
  if (contract.status === 204 && !(contract.response instanceof z.ZodNull)) {
    fail('a 204 route must use z.null() as its response');
  }
}

/** Declares a route. Throws ContractError if it breaks a rule above. */
export function defineRoute<const C extends RouteContract>(contract: C): C {
  check(contract);
  return Object.freeze(contract);
}
