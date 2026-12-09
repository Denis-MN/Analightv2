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

export class AppError extends Error {
  override readonly name = 'AppError';
  constructor(
    readonly code: ErrorCode,
    readonly errors?: readonly FieldError[],
  ) {
    super(code);
  }
}

export function problem(
  code: ErrorCode,
  requestId: string,
  errors?: readonly FieldError[],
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
  };
}

export function sendProblem(
  request: FastifyRequest,
  reply: FastifyReply,
  code: ErrorCode,
  errors?: readonly FieldError[],
): FastifyReply {
  return reply
    .code(ERRORS[code].status)
    .type(PROBLEM_CONTENT_TYPE)
    .send(problem(code, request.id, errors));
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

export function installErrorHandlers(app: FastifyInstance): void {
  app.setErrorHandler((error: FastifyError, request, reply) => {
    if (error instanceof AppError) return sendProblem(request, reply, error.code, error.errors);
    const code = frameworkCode(error);
    if (code) return sendProblem(request, reply, code);
    request.log.error({ err: error }, 'request.failed');
    return sendProblem(request, reply, 'INTERNAL_ERROR');
  });
  app.setNotFoundHandler((request, reply) => sendProblem(request, reply, 'NOT_FOUND'));
}
