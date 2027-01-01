// The only place the web app talks to the network (architecture/07 section 2).
// Every call goes through a route contract, so paths, bodies and answers are
// the same types the API uses.
//
//   * The session is an HttpOnly cookie. No token is ever stored by script.
//   * The CSRF token lives in memory. A stale one is fetched again, once.
//   * Answers are parsed by the contract. Errors become ApiError with a code.
import {
  API_PREFIX,
  csrfToken as csrfRoute,
  HEADERS,
  pathParams,
  ProblemSchema,
  type AnswerOf,
  type ErrorCode,
  type FieldError,
  type ParamsOf,
  type RouteContract,
  type SentBodyOf,
  PRODUCT_NAME,
} from '@labflow/contracts';

export class ApiError extends Error {
  override readonly name = 'ApiError';
  constructor(
    readonly code: ErrorCode | 'NETWORK' | 'BAD_ANSWER',
    readonly status: number,
    message: string,
    /** Seconds to wait, from Retry-After. */
    readonly retryAfter: number | null = null,
    readonly captchaRequired = false,
    readonly requestId: string | null = null,
    /** Which fields were wrong, and why. */
    readonly fields: readonly FieldError[] = [],
  ) {
    super(message);
  }
}

export const isApiError = (error: unknown, ...codes: ApiError['code'][]): error is ApiError =>
  error instanceof ApiError && (codes.length === 0 || codes.includes(error.code));

interface CallOptions {
  readonly params?: Readonly<Record<string, string>>;
  readonly body?: unknown;
  /** Days and pages only, never anything about a person (SEC-B-06). */
  readonly query?: Readonly<Record<string, string>>;
  /** Polling. The API doesn't count it as activity, so it can't keep a screen unlocked. */
  readonly background?: boolean;
  readonly signal?: AbortSignal;
  /** For routes that must not run twice. Use the same key when trying the same thing again. */
  readonly idempotencyKey?: string;
  /** The caller deals with a missing session itself. */
  readonly quiet?: boolean;
}

type Options<C extends RouteContract> = Omit<CallOptions, 'params' | 'body'> &
  (keyof ParamsOf<C> extends never ? { params?: never } : { params: ParamsOf<C> }) &
  (SentBodyOf<C> extends undefined ? { body?: never } : { body: SentBodyOf<C> });

type Args<C extends RouteContract> =
  Partial<Options<C>> extends Options<C> ? [options?: Options<C>] : [options: Options<C>];

let changedAt = 0;
/** When this tab last changed something in the lab. What was loaded before may be old. */
export const lastChange = (): number => changedAt;

let csrf: string | null = null;

/** Sign-in steps answer with a new token bound to the new session. */
export function setCsrfToken(token: string | null): void {
  csrf = token;
}

type SessionProblem = 'SESSION_LOCKED' | 'UNAUTHENTICATED' | 'LAB_SESSION_ENDED';
let onSessionProblem: (code: SessionProblem) => void = () => undefined;

/** The app shows the lock screen or the sign in page from one place. */
export function handleSessionProblems(handler: (code: SessionProblem) => void): void {
  onSessionProblem = handler;
}

function urlFor(contract: RouteContract, params: Readonly<Record<string, string>> = {}): string {
  let path: string = contract.path;
  for (const name of pathParams(contract.path)) {
    path = path.replace(`:${name}`, encodeURIComponent(params[name] ?? ''));
  }
  return `${API_PREFIX}${path}`;
}

async function problemFrom(response: Response): Promise<ApiError> {
  const parsed = ProblemSchema.safeParse(await response.json().catch(() => null));
  const seconds = Number(response.headers.get(HEADERS.retryAfter));
  const retryAfter = Number.isFinite(seconds) && seconds > 0 ? seconds : null;
  if (!parsed.success) {
    return new ApiError(
      response.status >= 500 ? 'NETWORK' : 'BAD_ANSWER',
      response.status,
      `${PRODUCT_NAME} could not be reached. Check your connection and try again.`,
      retryAfter,
    );
  }
  const p = parsed.data;
  return new ApiError(
    p.code as ErrorCode,
    p.status,
    p.detail,
    retryAfter,
    p.captchaRequired ?? false,
    p.requestId,
    p.errors ?? [],
  );
}

async function send(contract: RouteContract, options: CallOptions): Promise<unknown> {
  const mutating = contract.method !== 'GET';
  if (mutating && csrf === null) {
    csrf = ((await send(csrfRoute, {})) as { token: string }).token;
  }
  const headers: Record<string, string> = { accept: 'application/json' };
  if (mutating && csrf !== null) headers[HEADERS.csrf] = csrf;
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (options.idempotencyKey) headers[HEADERS.idempotencyKey] = options.idempotencyKey;
  if (options.background) headers[HEADERS.background] = '1';

  let response: Response;
  try {
    const search = options.query ? `?${new URLSearchParams(options.query).toString()}` : '';
    response = await fetch(`${urlFor(contract, options.params)}${search}`, {
      method: contract.method,
      headers,
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      ...(options.signal ? { signal: options.signal } : {}),
    });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw new ApiError(
      'NETWORK',
      0,
      `${PRODUCT_NAME} could not be reached. Check your connection and try again.`,
    );
  }
  if (!response.ok) throw await problemFrom(response);
  if (mutating && !contract.reads) changedAt = Date.now();
  const answer: unknown = response.status === 204 ? null : await response.json();
  const parsed = contract.response.safeParse(answer);
  if (!parsed.success) {
    throw new ApiError(
      'BAD_ANSWER',
      response.status,
      `${PRODUCT_NAME} sent an answer we did not expect.`,
    );
  }
  return parsed.data;
}

export async function call<C extends RouteContract>(
  contract: C,
  ...args: Args<C>
): Promise<AnswerOf<C>> {
  const options = (args[0] ?? {}) as CallOptions;
  try {
    try {
      return (await send(contract, options)) as AnswerOf<C>;
    } catch (error) {
      // The token belongs to one session. After a sign in or sign out in
      // another tab ours is stale, so take a new one and try again, once.
      if (!isApiError(error, 'CSRF_FAILED')) throw error;
      csrf = null;
      return (await send(contract, options)) as AnswerOf<C>;
    }
  } catch (error) {
    if (
      !options.quiet &&
      error instanceof ApiError &&
      (error.code === 'SESSION_LOCKED' ||
        error.code === 'UNAUTHENTICATED' ||
        error.code === 'LAB_SESSION_ENDED')
    ) {
      onSessionProblem(error.code);
    }
    throw error;
  }
}
