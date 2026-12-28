// Tenancy core routes (P0-08, architecture/06 "Tenancy and staff"). REQ-ACC-01,
// 02, 05, 06, 08 to 11, SET-01, SET-06. Screens: S-02, S-03 (lab picker),
// P-08 (accept invite), W-19 (staff and invites).
import { z } from 'zod';
import { PERMISSIONS, TENANT_STATUSES } from './permissions.js';
import { ADDON_PERMISSIONS, ROLE_KEYS } from './roles.js';
import { defineRoute } from './routes.js';
import { line } from './text.js';

const role = z.enum(ROLE_KEYS);
const permission = z.enum(PERMISSIONS);
/** What the lab calls these two roles. null: the usual name (REQ-ACC-22). */
const roleNames = z.strictObject({
  lab_manager: z.string().nullable(),
  pathologist: z.string().nullable(),
});
const email = z.string().trim().toLowerCase().max(254).pipe(z.email());
const token = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const version = z.number().int().min(1);

const labSummary = z.strictObject({
  id: z.uuid(),
  slug: z.string(),
  name: z.string(),
  status: z.enum(TENANT_STATUSES),
});

export const labProfileSchema = z.strictObject({
  id: z.uuid(),
  slug: z.string(),
  name: z.string(),
  status: z.enum(TENANT_STATUSES),
  licenceNumber: z.string().nullable(),
  licenceReviewRequired: z.boolean(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  address: z.string().nullable(),
  city: z.string().nullable(),
  poBox: z.string().nullable(),
  countryCode: z.string(),
  currency: z.string(),
  timezone: z.string(),
  version: z.number().int(),
});

/** A permission on top of the member's roles (REQ-ACC-24). */
const addon = z.strictObject({
  permission: z.enum(ADDON_PERMISSIONS),
  /** The last day it works, in the lab's time zone. null: no end. */
  endsOn: z.iso.date().nullable(),
});

export const memberSchema = z.strictObject({
  id: z.uuid(),
  fullName: z.string(),
  email: z.string(),
  mfaEnabled: z.boolean(),
  status: z.enum(['active', 'suspended', 'removed']),
  roles: z.array(role),
  /** The ones that work now. */
  addons: z.array(addon.extend({ reason: z.string() }).strict()),
  displayName: z.string().nullable(),
  title: z.string().nullable(),
  registrationNumber: z.string().nullable(),
  joinedAt: z.iso.datetime(),
  version: z.number().int(),
  isYou: z.boolean(),
});

export const invitationSchema = z.strictObject({
  id: z.uuid(),
  email: z.string(),
  roles: z.array(role),
  status: z.enum(['pending', 'expired', 'accepted', 'revoked']),
  invitedAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
});

// The signed-in person's labs ---------------------------------------------------------------

export const myLabs = defineRoute({
  id: 'myLabs',
  method: 'GET',
  path: '/me/labs',
  summary:
    'The labs the signed-in person can open, for the lab picker and switcher (S-02, S-03). One lab: go straight in.',
  access: { kind: 'user' },
  response: z.strictObject({
    data: z.array(
      labSummary
        .extend({
          roles: z.array(role),
          roleNames,
          joinedAt: z.iso.datetime(),
          /** They can't leave until someone else is Lab Admin (REQ-ACC-10, A-01). */
          onlyLabAdmin: z.boolean(),
        })
        .strict(),
    ),
  }),
});

export const labContext = defineRoute({
  id: 'labContext',
  method: 'GET',
  path: '/labs/:labId/context',
  summary:
    "The lab, the caller's membership, roles and permissions there, and the roles they may grant (doc 04 §2.5).",
  access: { kind: 'lab', permission: 'profile.self' },
  response: z.strictObject({
    lab: labSummary,
    membershipId: z.uuid(),
    roles: z.array(role),
    roleNames,
    permissions: z.array(permission),
    grantableRoles: z.array(role),
    /** What now applies to this session. Opening a lab can make it shorter (REQ-SET-08). */
    idleMinutes: z.number().int(),
    /** Technicians release here, and nothing waits for an approval any more (REQ-LAB-09). */
    approvalsOff: z.boolean(),
    /**
     * Whoever may change the approval policy only: the designated Doctor whose opt-in
     * ended, so the lab went back to One approval. null once somebody dealt with it.
     */
    lostDoctor: z.string().nullable(),
  }),
});

// Lab profile and region (REQ-SET-01, SET-06) -------------------------------------------------

export const leaveLab = defineRoute({
  id: 'leaveLab',
  method: 'POST',
  path: '/labs/:labId/me/leave',
  summary:
    'The signed-in person leaves this lab. Their name stays on past records. Coming back needs a new invitation (REQ-ACC-19). A Lab Admin needs a fresh code, and every Lab Admin gets an email (SEC-C-68).',
  access: { kind: 'lab', permission: 'profile.self' },
  body: z.strictObject({ confirmLastApprover: z.boolean().optional() }),
  status: 204,
  response: z.null(),
});

export const myAddons = defineRoute({
  id: 'myAddons',
  method: 'GET',
  path: '/labs/:labId/me/addons',
  summary:
    "The signed-in person's own extra permissions in this lab: who gave them, why, and when each ends or ended. The latest 50.",
  access: { kind: 'lab', permission: 'profile.self' },
  response: z.strictObject({
    data: z.array(
      addon
        .extend({
          id: z.uuid(),
          reason: z.string(),
          state: z.enum(['active', 'ended', 'taken_away']),
          grantedAt: z.iso.datetime(),
          grantedBy: z.string().nullable(),
          endedAt: z.iso.datetime().nullable(),
        })
        .strict(),
    ),
  }),
});

export const getLabSettings = defineRoute({
  id: 'getLabSettings',
  method: 'GET',
  path: '/labs/:labId/settings',
  summary: 'Lab profile and region settings.',
  access: { kind: 'lab', permission: 'settings.read' },
  response: labProfileSchema,
});

export const updateLabSettings = defineRoute({
  id: 'updateLabSettings',
  method: 'PATCH',
  path: '/labs/:labId/settings',
  summary:
    'Changes the lab profile and region. Changing the licence number or name of a verified lab sends it back for review (REQ-SET-01, SEC-C-32).',
  access: { kind: 'lab', permission: 'settings.manage' },
  body: z.strictObject({
    version,
    name: line(120).optional(),
    licenceNumber: line(60).nullable().optional(),
    phone: z
      .string()
      .trim()
      .regex(/^\+?[0-9 ]{7,20}$/)
      .nullable()
      .optional(),
    email: email.nullable().optional(),
    address: line(300).nullable().optional(),
    city: line(80).nullable().optional(),
    poBox: line(40).nullable().optional(),
    countryCode: z
      .string()
      .regex(/^[A-Z]{2}$/)
      .optional(),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .optional(),
    timezone: z
      .string()
      .refine((tz) => Intl.supportedValuesOf('timeZone').includes(tz))
      .optional(),
  }),
  response: labProfileSchema,
});

// Members (REQ-ACC-08 to 11, SEC-B-01) --------------------------------------------------------

export const listMembers = defineRoute({
  id: 'listMembers',
  method: 'GET',
  path: '/labs/:labId/members',
  summary: 'Members of the lab, removed ones left out.',
  access: { kind: 'lab', permission: 'members.read' },
  response: z.strictObject({ data: z.array(memberSchema) }),
});

export const updateMember = defineRoute({
  id: 'updateMember',
  method: 'PATCH',
  path: '/labs/:labId/members/:membershipId',
  summary:
    'Changes what a Lab Admin may change: display name on reports, title, registration number. Never name, email, password or MFA (SEC-B-01).',
  access: { kind: 'lab', permission: 'members.manage' },
  body: z.strictObject({
    version,
    displayName: line(120).nullable().optional(),
    title: line(120).nullable().optional(),
    registrationNumber: line(60).nullable().optional(),
  }),
  response: memberSchema,
});

const lastApprover = z.strictObject({
  /** The member is the last who can approve or check results. The admin confirmed (W-19). */
  confirmLastApprover: z.boolean().optional(),
});

export const setMemberRoles = defineRoute({
  id: 'setMemberRoles',
  method: 'PUT',
  path: '/labs/:labId/members/:membershipId/roles',
  summary:
    'Sets the roles a member holds, and their extra permissions if sent. Only what the caller may grant, never to themselves (REQ-ACC-09), and no refused mix (D-80, D-84, D-85). A new extra permission needs a reason (REQ-ACC-24). Fresh MFA. Taking Lab Admin away emails every Lab Admin (SEC-C-66).',
  access: { kind: 'lab', permission: 'roles.manage' },
  stepUp: true,
  body: lastApprover
    .extend({
      roles: z.array(role).min(1).max(7),
      /** All they should have from now on. Left out: no change. */
      addons: z
        .array(addon)
        .max(ADDON_PERMISSIONS.length)
        .refine((all) => new Set(all.map((a) => a.permission)).size === all.length, 'twice')
        .optional(),
      /** Kept with every extra permission this gives. Shown to the member. */
      reason: line(200).min(3).optional(),
    })
    .strict(),
  response: memberSchema,
});

const memberAction = (id: string, action: string, summary: string) =>
  ({
    id,
    method: 'POST',
    path: `/labs/:labId/members/:membershipId/${action}`,
    summary,
    access: { kind: 'lab', permission: 'members.manage' },
  }) as const;

export const suspendMember = defineRoute({
  ...memberAction(
    'suspendMember',
    'suspend',
    'Suspends a member in this lab only. Takes effect on their next request (REQ-ACC-11). For a Lab Admin: fresh MFA, and every Lab Admin gets an email (SEC-C-66).',
  ),
  body: lastApprover,
  response: memberSchema,
});

export const reactivateMember = defineRoute({
  ...memberAction('reactivateMember', 'reactivate', 'Lets a suspended member back in.'),
  response: memberSchema,
});

export const removeMember = defineRoute({
  ...memberAction(
    'removeMember',
    'remove',
    'Removes a member from this lab. Their name stays on past records (REQ-ACC-11). For a Lab Admin: fresh MFA, and every Lab Admin gets an email (SEC-C-66).',
  ),
  body: lastApprover,
  status: 204,
  response: z.null(),
});

export const signOutMember = defineRoute({
  ...memberAction(
    'signOutMember',
    'lab-signout',
    "Ends the member's access to this lab from their current sessions. Other labs are untouched (SEC-B-12).",
  ),
  status: 204,
  response: z.null(),
});

export const sendMemberPasswordReset = defineRoute({
  ...memberAction(
    'sendMemberPasswordReset',
    'send-password-reset',
    'Emails the member a password reset link. The admin never sees a password (REQ-ACC-08).',
  ),
  status: 202,
  response: z.strictObject({ status: z.literal('sent') }),
});

// Invitations (REQ-ACC-06, D-38, SEC-B-32, SEC-B-35) -------------------------------------------

export const listInvitations = defineRoute({
  id: 'listInvitations',
  method: 'GET',
  path: '/labs/:labId/invitations',
  summary: 'The latest 100 invitations of the lab.',
  access: { kind: 'lab', permission: 'members.read' },
  response: z.strictObject({ data: z.array(invitationSchema) }),
});

export const createInvitations = defineRoute({
  id: 'createInvitations',
  method: 'POST',
  path: '/labs/:labId/invitations',
  summary:
    'Invites people by email. Each link works once, for 72 hours, for that address only. An address that already has an account looks the same (SEC-B-32). Needs fresh MFA in an active lab (SEC-C-31).',
  access: { kind: 'lab', permission: 'members.invite' },
  idempotent: true,
  status: 201,
  body: z.strictObject({
    invitations: z
      .array(z.strictObject({ email, roles: z.array(role).min(1).max(7) }))
      .min(1)
      .max(10),
  }),
  response: z.strictObject({ data: z.array(invitationSchema) }),
});

export const revokeInvitation = defineRoute({
  id: 'revokeInvitation',
  method: 'POST',
  path: '/labs/:labId/invitations/:invitationId/revoke',
  summary: 'Cancels a pending invitation. Its link stops working at once.',
  access: { kind: 'lab', permission: 'members.invite' },
  response: invitationSchema,
});

export const resendInvitation = defineRoute({
  id: 'resendInvitation',
  method: 'POST',
  path: '/labs/:labId/invitations/:invitationId/resend',
  summary:
    'Sends a new link for a pending or expired invitation and kills the old one. Counts toward the daily limit.',
  access: { kind: 'lab', permission: 'members.invite' },
  status: 201,
  response: invitationSchema,
});

// Opening an invitation (P-08) -----------------------------------------------------------------

export const previewInvitation = defineRoute({
  id: 'previewInvitation',
  method: 'POST',
  path: '/invitations/preview',
  summary:
    'What the invite page shows before sign in. The token comes from the link fragment, never the URL path (SEC-B-06).',
  access: { kind: 'public' },
  body: z.strictObject({ token }),
  response: z.strictObject({
    state: z.enum(['live', 'expired', 'used']),
    labName: z.string(),
    inviterName: z.string(),
    roles: z.array(role),
    email: z.string(),
    expiresAt: z.iso.datetime(),
  }),
});

export const acceptInvitation = defineRoute({
  id: 'acceptInvitation',
  method: 'POST',
  path: '/invitations/accept',
  summary:
    'Joins the lab. The signed-in person must own the invited, verified email address (REQ-ACC-06).',
  access: { kind: 'user' },
  body: z.strictObject({ token }),
  response: z.strictObject({ lab: labSummary }),
});

export const TENANCY_ROUTES = [
  myLabs,
  labContext,
  leaveLab,
  myAddons,
  getLabSettings,
  updateLabSettings,
  listMembers,
  updateMember,
  setMemberRoles,
  suspendMember,
  reactivateMember,
  removeMember,
  signOutMember,
  sendMemberPasswordReset,
  listInvitations,
  createInvitations,
  revokeInvitation,
  resendInvitation,
  previewInvitation,
  acceptInvitation,
] as const;
