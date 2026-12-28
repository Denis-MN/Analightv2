// Approving results (P1-10a). REQ-SET-05, REQ-SET-09, REQ-LAB-07, REQ-LAB-08,
// REQ-LAB-15, REQ-ACC-03, REQ-ACC-16. Screens: W-09 Approvals, W-36 Settings.
//
// A result waits for the steps it was entered under, whatever the lab chose since.
// Every route of the queue needs results.return, which exactly the roles hold that
// check or approve. Which of the two steps someone may do depends on the result, so
// the handler decides that.
import { z } from 'zod';
import { flag, visitFields } from './results.js';
import { defineRoute } from './routes.js';
import { lines } from './text.js';

/** "No separate approval" comes with the designated Doctor's own opt-in (REQ-LAB-09). */
export const APPROVAL_MODES = ['single', 'two_step'] as const;
export type ApprovalMode = (typeof APPROVAL_MODES)[number];
export const APPROVAL_STEPS = ['check', 'approve'] as const;
export type ApprovalStep = (typeof APPROVAL_STEPS)[number];
export const AMENDMENT_DAYS = 30;
export const AMENDMENT_DAYS_MOST = 365;

const ApprovalPolicy = z.strictObject({
  mode: z.enum(APPROVAL_MODES),
  /** Whoever entered a result can't approve it. Always so in two_step. */
  twoPeople: z.boolean(),
  /** How long after its release a result can be amended the usual way (REQ-LAB-11). */
  amendmentDays: z.number().int(),
  /** two_step needs it. */
  labManagerOn: z.boolean(),
  /** What the last save changed the mode from. null: it left the mode alone. */
  modeBefore: z.enum(APPROVAL_MODES).nullable(),
  /** 0 until the page is saved for the first time. Send it back when saving. */
  version: z.number().int().min(0),
  changedAt: z.iso.datetime().nullable(),
  changedBy: z.string().nullable(),
});

export const getApprovalPolicy = defineRoute({
  id: 'getApprovalPolicy',
  method: 'GET',
  path: '/labs/:labId/settings/approval-policy',
  summary: 'How the lab checks results before a report is released (REQ-SET-09).',
  access: { kind: 'lab', permission: 'settings.read' },
  response: ApprovalPolicy,
});

export const updateApprovalPolicy = defineRoute({
  id: 'updateApprovalPolicy',
  method: 'PUT',
  path: '/labs/:labId/settings/approval-policy',
  summary:
    'Changes it, for results entered from now on. Those already entered keep their steps. LAB_MANAGER_OFF when two_step has nobody to check. Fresh MFA.',
  access: { kind: 'lab', permission: 'settings.approval_policy' },
  stepUp: true,
  body: z.strictObject({
    version: z.number().int().min(0),
    mode: z.enum(APPROVAL_MODES),
    twoPeople: z.boolean(),
    amendmentDays: z.number().int().min(1).max(AMENDMENT_DAYS_MOST),
  }),
  response: ApprovalPolicy,
});

const approver = { kind: 'lab', permission: 'results.return' } as const;

/** Visits in one answer of the queue. */
export const APPROVALS_MOST = 200;

export const listApprovals = defineRoute({
  id: 'listApprovals',
  method: 'GET',
  path: '/labs/:labId/approvals',
  summary:
    'The approval queue, by visit (REQ-LAB-07). check, approve: what waits for that step and for this person, oldest first. returned: what was sent back and not entered again. approved: today, newest first. Flags but no values: those are in the results of the visit, where every look is recorded. Every list is recorded with how many visits it showed.',
  access: approver,
  recordsItself: true,
  query: z.strictObject({ status: z.enum([...APPROVAL_STEPS, 'returned', 'approved']) }),
  response: z.strictObject({
    /** The lab's steps now. A result keeps the ones it was entered under. */
    mode: z.enum(APPROVAL_MODES),
    /** This person has the signature, title and registration number approving needs. */
    canSign: z.boolean(),
    /** Visits in each list, for this person. */
    counts: z.strictObject({
      check: z.number().int(),
      approve: z.number().int(),
      returned: z.number().int(),
      approved: z.number().int(),
    }),
    /** There are more than fit in one answer. */
    more: z.boolean(),
    data: z.array(
      z.strictObject({
        ...visitFields,
        /** Since when the first of these waits, or when the last was approved. */
        since: z.iso.datetime(),
        /** Tests of the visit without a result, or with one that was sent back. */
        unfinished: z.number().int(),
        /** The ones in this list only. */
        tests: z.array(
          z.strictObject({
            id: z.uuid(),
            name: z.string(),
            version: z.number().int(),
            flag,
            /** This person entered or checked it, so someone else does this step (REQ-LAB-08). */
            needsOther: z.boolean(),
          }),
        ),
      }),
    ),
  }),
});

/** The versions on the screen, so nobody approves a value they have not seen. */
const tests = z
  .array(z.strictObject({ id: z.uuid(), version: z.number().int().min(1) }))
  .min(1)
  .max(200)
  .refine((all) => new Set(all.map((t) => t.id)).size === all.length, 'twice');

export const approveResults = defineRoute({
  id: 'approveResults',
  method: 'POST',
  path: '/labs/:labId/visits/:visitId/approvals',
  summary:
    'Checks or approves results of one visit: all of them, or none when one can not be (REQ-LAB-07). step: the one on the screen. VERSION_CONFLICT when a value changed since, RESULT_STEP_CONFLICT when one no longer waits for this step, TWO_PEOPLE_RULE when this person did an earlier step, SIGNATURE_NEEDED to approve without a signature, title and registration number. Approving releases them. Fresh MFA (REQ-ACC-16).',
  access: approver,
  stepUp: true,
  body: z.strictObject({ step: z.enum(APPROVAL_STEPS), tests }),
  response: z.null(),
  status: 204,
});

export const returnResults = defineRoute({
  id: 'returnResults',
  method: 'POST',
  path: '/labs/:labId/visits/:visitId/returns',
  summary:
    'Sends results of one visit back to the Technician with a comment: all of them, or none (REQ-LAB-15). Only what waits for a step this person may do. Each needs a new version after that.',
  access: approver,
  body: z.strictObject({ tests, comment: lines(20, 1000) }),
  response: z.null(),
  status: 204,
});

export const APPROVAL_ROUTES = [
  getApprovalPolicy,
  updateApprovalPolicy,
  listApprovals,
  approveResults,
  returnResults,
] as const;
