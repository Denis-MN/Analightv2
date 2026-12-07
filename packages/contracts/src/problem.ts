// RFC 9457 problem+json errors (doc 01 section "Errors", doc 06 section 2).
// detail is fixed text written by us. It never carries user input, data from
// the database or an internal message (REQ-NFR-07).
import { z } from 'zod';

export const ERRORS = {
  VALIDATION_FAILED: { status: 400, title: 'Bad Request', detail: 'The request is not valid.' },
  INVALID_JSON: {
    status: 400,
    title: 'Bad Request',
    detail: 'The request body is not valid JSON.',
  },
  BAD_REQUEST: { status: 400, title: 'Bad Request', detail: 'The request could not be read.' },
  TENANT_IN_BODY: {
    status: 400,
    title: 'Bad Request',
    detail: 'The lab comes from the URL path only. Remove the lab or tenant field.',
  },
  IDEMPOTENCY_KEY_REQUIRED: {
    status: 400,
    title: 'Bad Request',
    detail: 'This request needs an Idempotency-Key header.',
  },
  IDEMPOTENCY_KEY_INVALID: {
    status: 400,
    title: 'Bad Request',
    detail: 'The Idempotency-Key must be 16 to 128 letters, digits, dashes or underscores.',
  },
  UNAUTHENTICATED: { status: 401, title: 'Unauthorized', detail: 'Sign in to continue.' },
  FORBIDDEN: { status: 403, title: 'Forbidden', detail: 'You do not have permission for this.' },
  CSRF_FAILED: {
    status: 403,
    title: 'Forbidden',
    detail: 'The CSRF token is missing or does not match. Reload the page and try again.',
  },
  ORIGIN_NOT_ALLOWED: { status: 403, title: 'Forbidden', detail: 'This origin is not allowed.' },
  LAB_READ_ONLY: {
    status: 403,
    title: 'Forbidden',
    detail: 'This lab is read only at the moment.',
  },
  NOT_FOUND: { status: 404, title: 'Not Found', detail: 'Nothing was found at this address.' },
  LAB_NOT_FOUND: { status: 404, title: 'Not Found', detail: 'This lab was not found.' },
  PAYLOAD_TOO_LARGE: {
    status: 413,
    title: 'Content Too Large',
    detail: 'The request is too large.',
  },
  UNSUPPORTED_MEDIA_TYPE: {
    status: 415,
    title: 'Unsupported Media Type',
    detail: 'Send the request body as application/json.',
  },
  IDEMPOTENCY_KEY_REUSED: {
    status: 422,
    title: 'Unprocessable Content',
    detail: 'This Idempotency-Key was already used for a different request.',
  },
  RATE_LIMITED: {
    status: 429,
    title: 'Too Many Requests',
    detail: 'Too many requests. Wait a moment and try again.',
  },
  INTERNAL_ERROR: {
    status: 500,
    title: 'Internal Server Error',
    detail: 'Something went wrong. Quote the request id if you report it.',
  },
} as const satisfies Record<string, { status: number; title: string; detail: string }>;

export type ErrorCode = keyof typeof ERRORS;

export const FieldErrorSchema = z.strictObject({
  /** JSON pointer into the request, for example /body/items/0/qty. */
  pointer: z.string(),
  code: z.string(),
  message: z.string(),
});

export type FieldError = z.infer<typeof FieldErrorSchema>;

export const ProblemSchema = z.strictObject({
  type: z.literal('about:blank'),
  title: z.string(),
  status: z.number().int(),
  code: z.string(),
  detail: z.string(),
  requestId: z.string(),
  errors: z.array(FieldErrorSchema).optional(),
});

export type Problem = z.infer<typeof ProblemSchema>;

export const PROBLEM_CONTENT_TYPE = 'application/problem+json';
