// problem+json errors (REQ-NFR-07, CTL-81, doc 06 section 2).
// Clients get a fixed code and text. Internal messages and stack traces go to
// the log, through redact(), and never into a response.
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  ERRORS,
  PROBLEM_CONTENT_TYPE,
  type ErrorCode,
  type FieldError,
  type Problem,
} from '@labflow/contracts';
import { StorageError } from '../files/storage.js';
import { PictureServiceError } from '../pictures/client.js';

/** Extra parts of a problem: a Retry-After header and the captcha hint (P0-07). */
export interface ProblemExtra {
  readonly retryAfter?: number;
  readonly captchaRequired?: boolean;
}

export class AppError extends Error {
  override readonly name = 'AppError';
  constructor(
    readonly code: ErrorCode,
    readonly errors?: readonly FieldError[],
    readonly extra?: ProblemExtra,
  ) {
    super(code);
  }
}

export function problem(
  code: ErrorCode,
  requestId: string,
  errors?: readonly FieldError[],
  extra?: ProblemExtra,
): Problem {
  const e = ERRORS[code];
  return {
    type: 'about:blank',
    title: e.title,
    status: e.status,
    code,
    detail: e.detail,
    requestId,
    ...(errors && errors.length > 0 ? { errors: [...errors] } : {}),
    ...(extra?.captchaRequired ? { captchaRequired: true } : {}),
  };
}

export function sendProblem(
  request: FastifyRequest,
  reply: FastifyReply,
  code: ErrorCode,
  errors?: readonly FieldError[],
  extra?: ProblemExtra,
): FastifyReply {
  if (extra?.retryAfter && extra.retryAfter > 0) {
    reply.header('retry-after', String(Math.ceil(extra.retryAfter)));
  }
  return reply
    .code(ERRORS[code].status)
    .type(PROBLEM_CONTENT_TYPE)
    .send(problem(code, request.id, errors, extra));
}

/** Maps errors Fastify raises itself (body parsing and limits) to our codes. */
function frameworkCode(error: FastifyError): ErrorCode | undefined {
  const status = error.statusCode;
  if (status === undefined || status < 400 || status >= 500) return undefined;
  if (status === 413) return 'PAYLOAD_TOO_LARGE';
  if (status === 415) return 'UNSUPPORTED_MEDIA_TYPE';
  if (status === 404) return 'NOT_FOUND';
  if (
    error.code === 'FST_ERR_CTP_INVALID_JSON_BODY' ||
    error.code === 'FST_ERR_CTP_EMPTY_JSON_BODY'
  ) {
    return 'INVALID_JSON';
  }
  return 'BAD_REQUEST';
}

/**
 * Rules the database enforces at COMMIT, after the handler has returned, that
 * have their own answer. The handler checks them first; this catches a race.
 */
function databaseRuleCode(error: unknown): ErrorCode | undefined {
  for (let e: unknown = error, depth = 0; e && depth < 5; depth++) {
    const { message, cause, code } = e as { message?: unknown; cause?: unknown; code?: unknown };
    if (code === '23514' && message === 'LAST_LAB_ADMIN') return 'LAST_LAB_ADMIN';
    e = cause;
  }
  return undefined;
}

export function installErrorHandlers(app: FastifyInstance): void {
  app.setErrorHandler((error: FastifyError, request, reply) => {
    if (error instanceof AppError) {
      return sendProblem(request, reply, error.code, error.errors, error.extra);
    }
    const code = frameworkCode(error) ?? databaseRuleCode(error);
    if (code) return sendProblem(request, reply, code);
    request.log.error({ err: error }, 'request.failed');
    // File storage or the picture service being down is not a fault in the request. Trying later helps.
    const down = error instanceof StorageError || error instanceof PictureServiceError;
    return sendProblem(request, reply, down ? 'SERVICE_UNAVAILABLE' : 'INTERNAL_ERROR');
  });
  app.setNotFoundHandler((request, reply) => sendProblem(request, reply, 'NOT_FOUND'));
}
