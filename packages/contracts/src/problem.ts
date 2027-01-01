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
  PASSWORD_REJECTED: {
    status: 400,
    title: 'Bad Request',
    detail: 'Choose a different password. The errors list says why.',
  },
  TOKEN_INVALID: {
    status: 400,
    title: 'Bad Request',
    detail: 'This link has expired or was already used. Ask for a new one.',
  },
  CAPTCHA_REQUIRED: {
    status: 400,
    title: 'Bad Request',
    detail: 'Complete the check that you are not a robot, then try again.',
  },
  UNAUTHENTICATED: { status: 401, title: 'Unauthorized', detail: 'Sign in to continue.' },
  LOGIN_FAILED: {
    status: 401,
    title: 'Unauthorized',
    detail: 'That email and password do not match an account.',
  },
  SESSION_LOCKED: {
    status: 401,
    title: 'Unauthorized',
    detail: 'This screen is locked. Enter your password to continue.',
  },
  MFA_REQUIRED: {
    status: 401,
    title: 'Unauthorized',
    detail: 'This action needs a fresh code from your authenticator app.',
  },
  MFA_CODE_INVALID: {
    status: 401,
    title: 'Unauthorized',
    detail: "That code didn't work. Codes change every 30 seconds.",
  },
  EMAIL_NOT_VERIFIED: {
    status: 403,
    title: 'Forbidden',
    detail: 'Confirm your email address first. We have sent you a new link.',
  },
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
  /** D-30, SEC-B-03. */
  LAB_NOT_VERIFIED: {
    status: 403,
    title: 'Forbidden',
    detail:
      "This lab's licence is still being checked. Real patients can be registered once it is verified.",
  },
  PREFIX_MISSING: {
    status: 409,
    title: 'Conflict',
    detail: 'A Lab Admin has to choose the patient ID prefix first, in Lab settings, Numbering.',
  },
  PRIVACY_NOTICE_MISSING: {
    status: 409,
    title: 'Conflict',
    detail: 'A Lab Admin has to publish the privacy notice first, in Lab settings, Privacy notice.',
  },
  PRIVACY_NOTICE_CHANGED: {
    status: 409,
    title: 'Conflict',
    detail: 'The privacy notice was just updated. Give the patient the new one, then save again.',
  },
  CATALOG_CODE_TAKEN: {
    status: 409,
    title: 'Conflict',
    detail: 'Another test in your lab has this code. Choose a different one.',
  },
  CATALOG_NAME_TAKEN: {
    status: 409,
    title: 'Conflict',
    detail: 'Your lab already uses this name. Choose a different one.',
  },
  EXPORT_TOO_LARGE: {
    status: 422,
    title: 'Too many rows',
    detail: 'Too many rows. Choose fewer days.',
  },
  EXPORT_LIMIT: {
    status: 429,
    title: 'Too many requests',
    detail: "You've exported 10 files this hour. Try again later.",
  },
  CATALOG_IMPORT_CHANGED: {
    status: 409,
    title: 'Conflict',
    detail: 'The catalogue changed since you checked this file. Nothing was saved. Check it again.',
  },
  CATALOG_STATE_CONFLICT: {
    status: 409,
    title: 'Conflict',
    detail: 'This test was made active or inactive in the meantime. Reload and try again.',
  },
  TEST_IN_PACKAGE: {
    status: 409,
    title: 'Conflict',
    detail: 'This test is in an active package. Take it out of the package first.',
  },
  PACKAGE_TEST_INACTIVE: {
    status: 409,
    title: 'Conflict',
    detail: 'A test in this package is inactive. Make it active, or take it out, first.',
  },
  CATALOG_FULL: {
    status: 409,
    title: 'Conflict',
    detail: 'Your catalogue has as many entries as it can hold. Contact support.',
  },
  PROVIDER_NAME_TAKEN: {
    status: 409,
    title: 'Conflict',
    detail:
      'Your lab already has a provider of this type with this name. If you can\'t see it, tick "Show inactive".',
  },
  PROVIDERS_FULL: {
    status: 409,
    title: 'Conflict',
    detail: 'Your lab has as many providers as it can hold. Contact support.',
  },
  PATIENT_DEACTIVATED: {
    status: 409,
    title: 'Conflict',
    detail: 'This patient is deactivated. A Lab Admin can bring them back.',
  },
  BOOKING_STATE_CONFLICT: {
    status: 409,
    title: 'Conflict',
    detail: 'This booking has already arrived or been cancelled. Reload to see it as it is now.',
  },
  VISIT_BOOKING_CONFLICT: {
    status: 409,
    title: 'Conflict',
    detail:
      'A visit can only be opened once, from a booking marked as arrived. Reload to see the booking as it is now.',
  },
  ORDER_CHANGED: {
    status: 409,
    title: 'Conflict',
    detail:
      'Prices or tests changed since you filled the cart. Nothing was saved. Check the cart and confirm again.',
  },
  ORDER_STATE_CONFLICT: {
    status: 409,
    title: 'Conflict',
    detail: 'This order is already cancelled. Reload to see it as it is now.',
  },
  ORDER_HAS_RESULTS: {
    status: 409,
    title: 'Conflict',
    detail: "This order already has results, so it can't be cancelled.",
  },
  RESULT_RELEASED: {
    status: 409,
    title: 'Conflict',
    detail: "This result is released, so it can't be changed here.",
  },
  /** REQ-SET-09. */
  RESULT_NOT_RELEASED: {
    status: 409,
    title: 'Conflict',
    detail: "This result isn't released yet, so you can still change it on the workbench.",
  },
  /** The lab's time to amend is over (REQ-LAB-11). */
  AMENDMENTS_CLOSED: {
    status: 409,
    title: 'Conflict',
    detail:
      'The time to amend this result is over. Only a Lab Admin who is also a Doctor can amend it now.',
  },
  RESULT_STEP_CONFLICT: {
    status: 409,
    title: 'Conflict',
    detail: 'Someone else already dealt with one of these results. Reload and try again.',
  },
  /** REQ-LAB-08. */
  TWO_PEOPLE_RULE: {
    status: 409,
    title: 'Conflict',
    detail: 'You entered or checked one of these results. Another person must do this step.',
  },
  SIGNATURE_NEEDED: {
    status: 409,
    title: 'Conflict',
    detail: 'Add your signature, title and registration number first.',
  },
  ORDER_PAID: {
    status: 409,
    title: 'Conflict',
    detail:
      "Something is already paid on this invoice, so the order can't be cancelled. Ask Finance to void the payment first.",
  },
  INVOICE_PAID: {
    status: 409,
    title: 'Conflict',
    detail:
      "Something is already paid on this invoice, so it can't change. Void the payment first.",
  },
  INVOICE_BILLED: {
    status: 409,
    title: 'Conflict',
    detail:
      "This visit is on a provider invoice, so it can't change. Cancel the provider invoice first.",
  },
  PROVIDER_NO_ADDRESS: {
    status: 409,
    title: 'Conflict',
    detail:
      'This provider has no billing email, or is switched off. Add the email on the provider first.',
  },
  BILLABLE_CHANGED: {
    status: 409,
    title: 'Conflict',
    detail: 'One of these visits was billed or changed since you opened the list. Check it again.',
  },
  INVOICE_STATE_CONFLICT: {
    status: 409,
    title: 'Conflict',
    detail: 'This invoice or this test is cancelled. Reload to see it as it is now.',
  },
  INVOICE_ON_CREDIT: {
    status: 409,
    title: 'Conflict',
    detail: 'A provider pays for this visit, so the patient pays nothing.',
  },
  PAYMENT_VOIDED: {
    status: 409,
    title: 'Conflict',
    detail: 'This payment is already voided. Reload to see it as it is now.',
  },
  PATIENT_STATE_CONFLICT: {
    status: 409,
    title: 'Conflict',
    detail: 'This patient was deactivated or brought back in the meantime. Reload and try again.',
  },
  MFA_ALREADY_ENABLED: {
    status: 409,
    title: 'Conflict',
    detail: 'Two-step sign in is already on. To use another phone, move it from Your account.',
  },
  MFA_NOT_STARTED: {
    status: 409,
    title: 'Conflict',
    detail: 'Start two-step sign in setup first.',
  },
  MFA_NEEDED_BY_ROLE: {
    status: 409,
    title: 'Conflict',
    detail: "Your role or your lab needs two-step sign in, so you can't turn it off.",
  },
  // P0-08: tenancy core.
  LAB_SESSION_ENDED: {
    status: 401,
    title: 'Unauthorized',
    detail: 'You were signed out of this lab. Sign in again to open it.',
  },
  MFA_ENROLMENT_REQUIRED: {
    status: 403,
    title: 'Forbidden',
    detail: 'Turn on two-step sign in to keep using this lab. The lab or your role needs it.',
  },
  ROLE_NOT_GRANTABLE: {
    status: 403,
    title: 'Forbidden',
    detail: 'You can only give roles and permissions you may grant, and never to yourself.',
  },
  /** The same words for everyone. They never say what the person already holds (SEC-B-37). */
  ROLES_CONFLICT: {
    status: 409,
    title: 'Conflict',
    detail:
      "Finance Officer can't go together with Doctor, Lab Technician or Lab Manager. People who handle results can't also handle money.",
  },
  ADDON_HELD: {
    status: 409,
    title: 'Conflict',
    detail: 'Their roles already allow this, so it needs no extra permission.',
  },
  ADDON_NOT_ALLOWED: {
    status: 409,
    title: 'Conflict',
    detail:
      "This extra permission can't go with these roles. People who handle results can't also handle money.",
  },
  ADDON_CONFLICT: {
    status: 409,
    title: 'Conflict',
    detail: "An extra permission can't go with these roles. A Lab Admin has to take it away first.",
  },
  ROLE_OFF: {
    status: 409,
    title: 'Conflict',
    detail: "This lab doesn't use the Lab Manager role. Turn it on in Lab settings, Roles.",
  },
  ROLE_IN_USE: {
    status: 409,
    title: 'Conflict',
    detail: 'People still hold Lab Manager. Change their roles first.',
  },
  /** REQ-ACC-22, REQ-SET-09. */
  LAB_MANAGER_CHECKS: {
    status: 409,
    title: 'Conflict',
    detail:
      'Results need the Lab Manager to check them. Leave Two-step approval and finish the waiting checks first.',
  },
  LAB_MANAGER_OFF: {
    status: 409,
    title: 'Conflict',
    detail: 'Two-step approval needs the Lab Manager role. Turn it on in Lab settings, Roles.',
  },
  /** REQ-LAB-09. */
  DOCTOR_NEEDED: {
    status: 409,
    title: 'Conflict',
    detail: 'A designated Doctor has to opt in first.',
  },
  DOCTOR_IN_USE: {
    status: 409,
    title: 'Conflict',
    detail:
      'Your lab releases results under this Doctor. Choose another way to approve results first.',
  },
  DOCTOR_REMINDED: {
    status: 409,
    title: 'Conflict',
    detail: 'This Doctor got an email less than 24 hours ago. Try again later.',
  },
  DOCTOR_NOT_ASKED: {
    status: 409,
    title: 'Conflict',
    detail: 'This lab is not asking you to be its designated Doctor. Reload the page.',
  },
  DOCTOR_NOT_READY: {
    status: 409,
    title: 'Conflict',
    detail:
      "The designated Doctor's signature, title or registration number is missing, so nothing can be released. Ask them to add it.",
  },
  INVITATION_WRONG_EMAIL: {
    status: 403,
    title: 'Forbidden',
    detail: 'This invite is for a different email address.',
  },
  LAST_LAB_ADMIN: {
    status: 409,
    title: 'Conflict',
    detail: 'Add another Lab Admin first. A lab always needs one.',
  },
  LAST_APPROVER: {
    status: 409,
    title: 'Conflict',
    detail: 'This is the last member who can approve results. Confirm to continue.',
  },
  VERSION_CONFLICT: {
    status: 409,
    title: 'Conflict',
    detail: 'Someone else changed this. Reload and try again.',
  },
  PREFIX_TAKEN: {
    status: 409,
    title: 'Conflict',
    detail: 'Another lab uses this prefix. Choose a different one.',
  },
  PREFIX_LOCKED: {
    status: 409,
    title: 'Conflict',
    detail: "The prefix can't change once a patient has a number.",
  },
  MEMBER_STATE_CONFLICT: {
    status: 409,
    title: 'Conflict',
    detail: 'The member is not in a state that allows this.',
  },
  INVITATION_INACTIVE: {
    status: 410,
    title: 'Gone',
    detail: 'This invite is no longer active. It was already used or cancelled by the lab.',
  },
  INVITATION_EXPIRED: {
    status: 410,
    title: 'Gone',
    detail: 'This invite has expired. Ask the person who invited you to send a new one.',
  },
  INVITE_LIMIT_REACHED: {
    status: 429,
    title: 'Too Many Requests',
    detail: "You've sent the most invites allowed today. Try again tomorrow.",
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
  /** SEC-C-71, SEC-C-74. */
  PATIENT_SEARCH_LIMIT: {
    status: 429,
    title: 'Too Many Requests',
    detail:
      'You have looked through a lot of patients in the last hour. To protect their details, searching patients and opening past bookings is paused for you. It opens again within the hour.',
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
  SERVICE_UNAVAILABLE: {
    status: 503,
    title: 'Service Unavailable',
    detail: 'Sign in is not available at the moment. Try again in a few minutes.',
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
  /** On LOGIN_FAILED and RATE_LIMITED from sign in: show the captcha next time (P-06). */
  captchaRequired: z.boolean().optional(),
});

export type Problem = z.infer<typeof ProblemSchema>;

export const PROBLEM_CONTENT_TYPE = 'application/problem+json';
