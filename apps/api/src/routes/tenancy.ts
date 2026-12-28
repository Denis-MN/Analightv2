// Tenancy core handlers (P0-08). REQ-ACC-01, 02, 05, 06, 08 to 11, SET-01, SET-06.
// Contracts in @labflow/contracts (tenancy.ts). Design: architecture/04 §2.5 to
// §2.7 and §4, 05, 21 §7.
//
// Lab routes run inside the request's withTenant() transaction (the route
// runner opens it). Two routes work across labs and open their own:
//   * myLabs reads the person's lab pointers from identity, then opens each lab
//     with withTenant() and checks the membership there.
//   * acceptInvitation finds the lab from the invitation token, then opens that
//     lab with withTenant() for the signed-in person, who isn't a member yet.
//     It reads one invitation row by its token hash and nothing else.
import type { FastifyInstance } from 'fastify';
import {
  acceptInvitation,
  ADDON_PERMISSIONS,
  canGrant,
  createInvitations,
  getLabSettings,
  grantableRoles,
  labContext,
  leaveLab,
  listInvitations,
  listMembers,
  myAddons,
  myLabs,
  permissionsOf,
  previewInvitation,
  reactivateMember,
  refusedAddon,
  refusedMix,
  removeMember,
  resendInvitation,
  revokeInvitation,
  ROLE_KEYS,
  sendMemberPasswordReset,
  setMemberRoles,
  signOutMember,
  suspendMember,
  TENANT_STATUSES,
  updateLabSettings,
  updateMember,
  type AddonPermission,
  type ApprovalMode,
  type Permission,
  type RoleKey,
  type TenantStatus,
  PRODUCT_NAME,
} from '@labflow/contracts';
import {
  brokenConstraint,
  designatedDoctor,
  labSettings,
  tenancy,
  type Invitation,
  type Lab,
  type Member,
  type TenantDb,
} from '@labflow/db';
import { AppError } from '../http/errors.js';
import { isMfaFresh, labAccess, type Session } from '../http/guards.js';
import { type addRoute, type LabContext, type RouteDeps } from '../http/routes.js';
import { EMAIL_TTL_SECONDS } from '../identity/email.js';
import { newToken, tokenDigest } from '../identity/secrets.js';
import type { IdentityDeps } from './auth.js';
import { tellIfDoctorLost } from './approval-policy.js';

/** D-38: invitation links last 72 hours. */
export const INVITE_TTL_SECONDS = EMAIL_TTL_SECONDS.invitation;
/** SEC-B-35: per lab and per inviting admin, per UTC day. */
export const INVITES_PER_LAB_PER_DAY = 50;
export const INVITES_PER_ADMIN_PER_DAY = 20;
/** SEC-B-03: a lab waiting for licence review can send this many invitations in all. */
export const INVITES_WHILE_PENDING = 5;
/** REQ-ACC-13: reset links sent by an admin last as long as self-service ones. */
const RESET_TTL_SECONDS = EMAIL_TTL_SECONDS.reset_password;
/** What a pending lab is called to people outside it (SEC-B-03). */
export const UNVERIFIED_LAB_NAME = `an unverified laboratory on ${PRODUCT_NAME}`;

const isRole = (r: string): r is RoleKey => (ROLE_KEYS as readonly string[]).includes(r);
const isStatus = (s: string): s is TenantStatus =>
  (TENANT_STATUSES as readonly string[]).includes(s);
const roles = (list: readonly string[]): RoleKey[] => list.filter(isRole);
const isAddon = (p: string): p is AddonPermission =>
  (ADDON_PERMISSIONS as readonly string[]).includes(p);
/** The ones on today's list. One that left the list no longer works and isn't shown. */
const listed = <A extends { readonly permission: string }>(all: readonly A[]) =>
  all.flatMap((a) => (isAddon(a.permission) ? [{ ...a, permission: a.permission }] : []));
const status = (s: string): TenantStatus => {
  if (!isStatus(s)) throw new Error('unknown lab status');
  return s;
};

/** Roles that can approve or check results. Losing the last holder needs confirmation (W-19). */
const APPROVERS: Readonly<Record<ApprovalMode, readonly (readonly Permission[])[]>> = {
  // Without the designated Doctor the lab is back on One approval (REQ-LAB-09).
  none: [['results.approve', 'results.check']],
  single: [['results.approve', 'results.check']],
  // Each step needs somebody (REQ-SET-09).
  two_step: [['results.check'], ['results.approve']],
};
const holdsOneOf = (held: readonly string[], keys: readonly Permission[]): boolean => {
  const p = permissionsOf(roles(held));
  return keys.some((k) => p.has(k));
};

function labSummary(lab: Lab) {
  return { id: lab.id, slug: lab.slug, name: lab.name, status: status(lab.status) };
}

function labProfile(lab: Lab) {
  return {
    ...labSummary(lab),
    licenceNumber: lab.licenceNumber,
    licenceReviewRequired: lab.licenceReviewRequired,
    phone: lab.phone,
    email: lab.email,
    address: lab.address,
    city: lab.city,
    poBox: lab.poBox,
    countryCode: lab.countryCode,
    currency: lab.currency,
    timezone: lab.timezone,
    version: lab.version,
  };
}

function memberView(m: Member, me: LabContext) {
  return {
    id: m.id,
    fullName: m.fullName,
    email: m.email,
    mfaEnabled: m.mfaEnabled,
    status: m.status,
    roles: roles(m.roles),
    addons: listed(m.addons),
    displayName: m.displayName,
    title: m.title,
    registrationNumber: m.registrationNumber,
    joinedAt: m.joinedAt.toISOString(),
    version: m.version,
    isYou: m.id === me.membershipId,
  };
}

function invitationView(i: Invitation, now = new Date()) {
  const expired = i.status === 'pending' && i.expiresAt.getTime() <= now.getTime();
  return {
    id: i.id,
    email: i.email,
    roles: roles(i.roles),
    status: expired ? ('expired' as const) : i.status,
    invitedAt: i.createdAt.toISOString(),
    expiresAt: i.expiresAt.toISOString(),
  };
}

async function lab(db: TenantDb): Promise<Lab> {
  const found = await tenancy.getLab(db);
  if (!found) throw new AppError('LAB_NOT_FOUND');
  return found;
}

/** A member of this lab who isn't removed, or 404. */
async function member(db: TenantDb, id: string): Promise<Member> {
  const found = await tenancy.getMember(db, id);
  if (!found || found.status === 'removed') throw new AppError('NOT_FOUND');
  return found;
}

/**
 * The rules for taking a role or a membership away (D-09, REQ-ACC-10, W-19).
 * `after` is what the member will hold, or null if they lose access entirely.
 */
async function checkLoss(
  db: TenantDb,
  target: Member,
  after: readonly string[] | null,
  confirmLastApprover: boolean | undefined,
): Promise<void> {
  if (target.status !== 'active') return;
  const others = (await tenancy.listMembers(db)).filter(
    (m) => m.id !== target.id && m.status === 'active',
  );
  const losesAdmin = target.roles.includes('lab_admin') && !(after ?? []).includes('lab_admin');
  if (losesAdmin && !others.some((m) => m.roles.includes('lab_admin'))) {
    throw new AppError('LAST_LAB_ADMIN');
  }
  if (confirmLastApprover === true) return;
  const { mode } = await labSettings.getApproval(db);
  const leavesNobody = APPROVERS[mode].some(
    (keys) =>
      holdsOneOf(target.roles, keys) &&
      !holdsOneOf(after ?? [], keys) &&
      !others.some((m) => holdsOneOf(m.roles, keys)),
  );
  if (leavesNobody) throw new AppError('LAST_APPROVER');
}

/**
 * An invitation grants roles, so in an active lab every one needs fresh MFA,
 * and so does a resend (REQ-ACC-16, SEC-C-31). The admin of a pending lab may
 * not have MFA yet, so there only a Lab Admin invitation needs it.
 */
function stepUpForInvite(session: Session, labStatus: TenantStatus, granted: readonly RoleKey[]) {
  if (labStatus !== 'pending_review' && !isMfaFresh(session)) throw new AppError('MFA_REQUIRED');
  stepUpForAdmin(session, granted);
}

/** Fresh MFA before anyone is given Lab Admin (S-07, REQ-ACC-16) or loses it (SEC-C-66). */
function stepUpForAdmin(session: Session, held: readonly RoleKey[]): void {
  if (held.includes('lab_admin') && !isMfaFresh(session)) throw new AppError('MFA_REQUIRED');
}

function checkGrantable(me: LabContext, wanted: readonly RoleKey[]): void {
  if (!wanted.every((r) => canGrant(me.permissions, r))) throw new AppError('ROLE_NOT_GRANTABLE');
}

/** Roles that can't go together, wherever roles are given (D-85, SEC-B-37, SEC-C-61). */
function checkMix(held: readonly RoleKey[]): void {
  if (refusedMix(held)) throw new AppError('ROLES_CONFLICT');
}

/** What the lab calls two of its roles, and whether it uses Lab Manager (REQ-ACC-22). */
async function roleUse(db: TenantDb) {
  const now = await labSettings.getRoles(db);
  return {
    names: { lab_manager: now.labManagerName, pathologist: now.doctorName },
    isOn: (role: RoleKey) => role !== 'lab_manager' || now.labManagerOn,
  };
}

/** A lab that has Lab Manager off can't give it to anyone (REQ-ACC-22). */
async function checkOn(db: TenantDb, wanted: readonly RoleKey[]): Promise<void> {
  if (!wanted.every((await roleUse(db)).isOn)) throw new AppError('ROLE_OFF');
}

/** Extra permissions they keep must go with the roles they will hold (doc 04 §4.6). */
function checkAddons(held: readonly RoleKey[], kept: readonly string[]): void {
  if (kept.some((p) => isAddon(p) && refusedAddon(held, p))) throw new AppError('ADDON_CONFLICT');
}

/** The database has the last word when two changes meet (migrations 0018 to 0020). */
async function givingRoles<T>(db: TenantDb, work: () => Promise<T>): Promise<T> {
  try {
    const done = await work();
    await tenancy.checkAddons(db);
    return done;
  } catch (error) {
    const rule = brokenConstraint(error);
    if (rule === 'membership_roles_mix') throw new AppError('ROLES_CONFLICT');
    if (rule === 'membership_permission_grants_mix') throw new AppError('ADDON_CONFLICT');
    if (rule === 'membership_permission_grants_held') throw new AppError('VERSION_CONFLICT');
    if (rule === 'membership_roles_off') throw new AppError('ROLE_OFF');
    throw error;
  }
}

export function registerTenancyRoutes(
  app: FastifyInstance,
  deps: RouteDeps,
  identity: IdentityDeps,
  add: typeof addRoute,
): void {
  const { database } = deps;
  const link = (token: string): string => `${identity.webUrl}/invite#t=${token}`;

  /**
   * Pushing out the other Lab Admins is the first step to redirecting a lab's
   * money. So every Lab Admin hears of it, and so does the one it happened to
   * (SEC-C-66). In the same transaction: the email goes with the change or not
   * at all. Call it before the change, while the list still has everyone.
   */
  const tellAdmins = async (
    db: TenantDb,
    me: LabContext,
    target: Member,
    change: 'suspended' | 'removed' | 'demoted' | 'left',
  ): Promise<void> => {
    if (!target.roles.includes('lab_admin')) return;
    const members = await tenancy.listMembers(db);
    const by = members.find((m) => m.id === me.membershipId);
    if (!by) throw new AppError('LAB_NOT_FOUND');
    const labName = (await lab(db)).name;
    const at = new Date().toISOString();
    for (const m of members) {
      const admin = m.status === 'active' && m.roles.includes('lab_admin');
      if (!admin && m.id !== target.id) continue;
      await identity.email.identityFromLab(db, {
        kind: 'lab_admin_lost',
        to: m.email,
        at,
        labName,
        adminName: target.fullName,
        changedBy: by.fullName,
        change,
      });
    }
  };

  // The person's labs (S-02, S-03) ---------------------------------------------------------
  add(app, deps, myLabs, async ({ session, request }) => {
    const ids = await database.withIdentity(request.id, (s) => s.labsOfUser(session.userId));
    const data = [];
    for (const tenantId of ids) {
      const found = await database.withTenant(
        { tenantId, userId: session.userId, requestId: request.id },
        async (db) => ({
          own: await tenancy.findOwnMembership(db),
          lab: await tenancy.getLab(db),
          onlyLabAdmin: await tenancy.isOnlyLabAdmin(db),
          roleNames: (await roleUse(db)).names,
        }),
      );
      if (found.own?.status !== 'active' || !found.lab) continue;
      const labStatus = status(found.lab.status);
      const held = roles(found.own.roles);
      if (labAccess(labStatus, 'GET') === 'hidden') continue;
      if (labStatus === 'suspended' && !held.includes('lab_admin')) continue;
      data.push({
        ...labSummary(found.lab),
        roles: held,
        roleNames: found.roleNames,
        joinedAt: found.own.joinedAt.toISOString(),
        onlyLabAdmin: found.onlyLabAdmin,
      });
    }
    data.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    return { data };
  });

  add(app, deps, labContext, async ({ db, lab: me, session }) => {
    const current = labSummary(await lab(db));
    const idleMinutes = await tenancy.rememberOpened(db, session.sessionId);
    const use = await roleUse(db);
    const news = await designatedDoctor.approvalNews(db);
    return {
      lab: current,
      membershipId: me.membershipId,
      roles: [...me.roles].sort(),
      roleNames: use.names,
      permissions: [...me.permissions].sort(),
      grantableRoles: grantableRoles(me.permissions).filter(use.isOn),
      idleMinutes,
      approvalsOff: news.queueOff,
      lostDoctor: me.permissions.has('settings.approval_policy') ? news.lostDoctor : null,
    };
  });

  // Leaving is removing yourself: same rules, same record (REQ-ACC-10, 11, 19).
  add(app, deps, leaveLab, async ({ db, lab: me, session, body }) => {
    const own = await member(db, me.membershipId);
    // A stolen open session must not take a Lab Admin out quietly (SEC-C-68).
    stepUpForAdmin(session, roles(own.roles));
    await checkLoss(db, own, null, body.confirmLastApprover);
    await tellAdmins(db, me, own, 'left');
    await tellIfDoctorLost(db, identity.email, me, own, []);
    if (!(await tenancy.setMemberStatus(db, own.id, 'removed'))) {
      throw new AppError('MEMBER_STATE_CONFLICT');
    }
    return null;
  });

  add(app, deps, myAddons, async ({ db }) => ({
    data: listed(await tenancy.ownAddons(db)).map((a) => ({
      ...a,
      grantedAt: a.grantedAt.toISOString(),
      endedAt: a.endedAt?.toISOString() ?? null,
    })),
  }));

  // Lab profile and region ----------------------------------------------------------------
  add(app, deps, getLabSettings, async ({ db }) => labProfile(await lab(db)));

  add(app, deps, updateLabSettings, async ({ db, body }) => {
    const { version, ...changes } = body;
    const updated = await tenancy.updateLab(db, changes, version);
    if (!updated) {
      await lab(db);
      throw new AppError('VERSION_CONFLICT');
    }
    return labProfile(updated);
  });

  // Members --------------------------------------------------------------------------------
  add(app, deps, listMembers, async ({ db, lab: me }) => ({
    data: (await tenancy.listMembers(db)).map((m) => memberView(m, me)),
  }));

  add(app, deps, updateMember, async ({ db, lab: me, params, body }) => {
    await member(db, params.membershipId);
    const { version, ...changes } = body;
    if (!(await tenancy.updateMember(db, params.membershipId, changes, version))) {
      throw new AppError('VERSION_CONFLICT');
    }
    return memberView(await member(db, params.membershipId), me);
  });

  add(app, deps, setMemberRoles, async ({ db, lab: me, session, params, body }) => {
    const target = await member(db, params.membershipId);
    // Nobody changes their own roles (REQ-ACC-09).
    if (target.id === me.membershipId) throw new AppError('ROLE_NOT_GRANTABLE');
    const wanted = [...new Set(body.roles)];
    const held = roles(target.roles);
    const added = wanted.filter((r) => !held.includes(r));
    const removed = held.filter((r) => !wanted.includes(r));
    // You can only add or take away roles you could grant.
    checkGrantable(me, [...added, ...removed]);
    stepUpForAdmin(session, added);
    checkMix(wanted);
    await checkOn(db, added);
    // Extra permissions: what is new needs a reason, what is gone ends now.
    if (body.addons && !me.permissions.has('members.addons.grant')) throw new AppError('FORBIDDEN');
    const before = listed(target.addons);
    const next: readonly { permission: AddonPermission; endsOn: string | null }[] =
      body.addons ?? before;
    const among = (list: readonly { permission: string; endsOn: string | null }[]) => {
      const keys = new Set(list.map((a) => `${a.permission} ${a.endsOn ?? ''}`));
      return (a: { permission: string; endsOn: string | null }) =>
        keys.has(`${a.permission} ${a.endsOn ?? ''}`);
    };
    const kept = before.filter(among(next));
    const ended = before.filter((a) => !among(next)(a));
    const given = next.filter((a) => !among(before)(a));
    checkAddons(
      wanted,
      kept.map((a) => a.permission),
    );
    for (const a of given) {
      if (!me.permissions.has(a.permission)) throw new AppError('ROLE_NOT_GRANTABLE');
      if (permissionsOf(wanted).has(a.permission)) throw new AppError('ADDON_HELD');
      if (refusedAddon(wanted, a.permission)) throw new AppError('ADDON_NOT_ALLOWED');
    }
    const { reason } = body;
    if (given.length > 0 && reason === undefined) {
      throw new AppError('VALIDATION_FAILED', [
        { pointer: '/body/reason', code: 'required', message: 'Say why they need it.' },
      ]);
    }
    await checkLoss(db, target, wanted, body.confirmLastApprover);
    if (removed.includes('lab_admin')) await tellAdmins(db, me, target, 'demoted');
    await tellIfDoctorLost(db, identity.email, me, target, wanted);
    await givingRoles(db, async () => {
      await tenancy.endAddons(
        db,
        target.id,
        ended.map((a) => a.permission),
      );
      await tenancy.setMemberRoles(db, target.id, wanted);
      for (const a of given) {
        if (await tenancy.giveAddon(db, target.id, a, reason ?? '')) continue;
        throw new AppError('VALIDATION_FAILED', [
          {
            pointer: `/body/addons/${String(next.indexOf(a))}/endsOn`,
            code: 'too_early',
            message: 'Choose today or a later day.',
          },
        ]);
      }
    });
    if (!permissionsOf(wanted).has('members.invite')) {
      await tenancy.revokeInvitationsFrom(db, target.id);
    }
    return memberView(await member(db, target.id), me);
  });

  add(app, deps, suspendMember, async ({ db, lab: me, session, params, body }) => {
    const target = await member(db, params.membershipId);
    stepUpForAdmin(session, roles(target.roles));
    await checkLoss(db, target, null, body.confirmLastApprover);
    await tellAdmins(db, me, target, 'suspended');
    await tellIfDoctorLost(db, identity.email, me, target, []);
    if (!(await tenancy.setMemberStatus(db, target.id, 'suspended'))) {
      throw new AppError('MEMBER_STATE_CONFLICT');
    }
    return memberView(await member(db, target.id), me);
  });

  add(app, deps, reactivateMember, async ({ db, lab: me, params }) => {
    const target = await member(db, params.membershipId);
    if (!(await tenancy.setMemberStatus(db, target.id, 'active'))) {
      throw new AppError('MEMBER_STATE_CONFLICT');
    }
    return memberView(await member(db, target.id), me);
  });

  add(app, deps, removeMember, async ({ db, lab: me, session, params, body }) => {
    const target = await member(db, params.membershipId);
    stepUpForAdmin(session, roles(target.roles));
    await checkLoss(db, target, null, body.confirmLastApprover);
    await tellAdmins(db, me, target, 'removed');
    await tellIfDoctorLost(db, identity.email, me, target, []);
    if (!(await tenancy.setMemberStatus(db, target.id, 'removed'))) {
      throw new AppError('MEMBER_STATE_CONFLICT');
    }
    return null;
  });

  add(app, deps, signOutMember, async ({ db, params }) => {
    await member(db, params.membershipId);
    await tenancy.signOutOfLab(db, params.membershipId);
    return null;
  });

  add(app, deps, sendMemberPasswordReset, async ({ db, params, request }) => {
    const target = await member(db, params.membershipId);
    const token = newToken();
    await database.withIdentity(request.id, async (s) => {
      const profile = await s.userProfile(target.userId);
      if (profile?.status !== 'active') return;
      await s.issueToken({
        purpose: 'reset_password',
        tokenHash: tokenDigest(token),
        userId: target.userId,
        email: null,
        ttlSeconds: RESET_TTL_SECONDS,
      });
      await identity.email.identity(s, {
        kind: 'reset_password',
        to: profile.email,
        link: `${identity.webUrl}/reset-password#t=${token}`,
      });
    });
    // The same answer for a disabled account: the admin learns nothing more.
    return { status: 'sent' as const };
  });

  // Invitations ------------------------------------------------------------------------------
  /** Daily and pending-lab limits (SEC-B-03, SEC-B-35). */
  async function checkInviteLimits(db: TenantDb, labStatus: TenantStatus, count: number) {
    const sent = await tenancy.invitesSentToday(db);
    const over =
      labStatus === 'pending_review'
        ? sent.ever + count > INVITES_WHILE_PENDING
        : sent.lab + count > INVITES_PER_LAB_PER_DAY ||
          sent.mine + count > INVITES_PER_ADMIN_PER_DAY;
    if (over) throw new AppError('INVITE_LIMIT_REACHED');
  }

  async function invite(
    db: TenantDb,
    me: LabContext,
    current: Lab,
    to: { email: string; roles: readonly RoleKey[] },
  ): Promise<Invitation> {
    const inviter = await member(db, me.membershipId);
    const labName = current.status === 'pending_review' ? UNVERIFIED_LAB_NAME : current.name;
    const inviterName = inviter.displayName ?? inviter.fullName;
    const token = newToken();
    const created = await tenancy.createInvitation(db, {
      email: to.email,
      roles: to.roles,
      tokenHash: tokenDigest(token),
      ttlSeconds: INVITE_TTL_SECONDS,
      details: { labName, inviterName, roles: to.roles },
    });
    // Written in this transaction. The worker sends it after COMMIT (P0-10a).
    await identity.email.invitation(db, created.id, {
      kind: 'invitation',
      to: to.email,
      link: link(token),
      labName,
      inviterName,
      roles: to.roles,
    });
    return created;
  }

  add(app, deps, listInvitations, async ({ db }) => ({
    data: (await tenancy.listInvitations(db)).map((i) => invitationView(i)),
  }));

  add(app, deps, createInvitations, async ({ db, lab: me, session, body }) => {
    const wanted = body.invitations.map((i) => ({ email: i.email, roles: [...new Set(i.roles)] }));
    const all = wanted.flatMap((i) => i.roles);
    checkGrantable(me, all);
    for (const i of wanted) checkMix(i.roles);
    await checkOn(db, all);
    const current = await lab(db);
    stepUpForInvite(session, status(current.status), all);
    await checkInviteLimits(db, status(current.status), wanted.length);
    const data = [];
    for (const to of wanted) data.push(invitationView(await invite(db, me, current, to)));
    return { data };
  });

  add(app, deps, revokeInvitation, async ({ db, params }) => {
    const found = await tenancy.getInvitation(db, params.invitationId);
    if (!found) throw new AppError('NOT_FOUND');
    if (!(await tenancy.revokeInvitation(db, found.id))) throw new AppError('INVITATION_INACTIVE');
    const after = await tenancy.getInvitation(db, found.id);
    if (!after) throw new AppError('NOT_FOUND');
    return invitationView(after);
  });

  add(app, deps, resendInvitation, async ({ db, lab: me, session, params }) => {
    const found = await tenancy.getInvitation(db, params.invitationId);
    if (!found) throw new AppError('NOT_FOUND');
    const again = roles(found.roles);
    checkGrantable(me, again);
    checkMix(again);
    await checkOn(db, again);
    const current = await lab(db);
    stepUpForInvite(session, status(current.status), again);
    await checkInviteLimits(db, status(current.status), 1);
    if (!(await tenancy.revokeInvitation(db, found.id))) throw new AppError('INVITATION_INACTIVE');
    return invitationView(await invite(db, me, current, { email: found.email, roles: again }));
  });

  // Opening an invitation (P-08) -------------------------------------------------------------
  const preview = (token: string, requestId: string) =>
    database.withIdentity(requestId, (s) => s.peekInvitation(tokenDigest(token)));

  add(app, deps, previewInvitation, async ({ body, request }) => {
    const found = await preview(body.token, request.id);
    if (!found) throw new AppError('TOKEN_INVALID');
    const details = (found.details ?? {}) as {
      labName?: unknown;
      inviterName?: unknown;
      roles?: unknown;
    };
    return {
      state: found.state,
      labName: typeof details.labName === 'string' ? details.labName : UNVERIFIED_LAB_NAME,
      inviterName: typeof details.inviterName === 'string' ? details.inviterName : '',
      roles: roles(
        Array.isArray(details.roles)
          ? details.roles.filter((r): r is string => typeof r === 'string')
          : [],
      ),
      email: found.email,
      expiresAt: found.expiresAt.toISOString(),
    };
  });

  add(app, deps, acceptInvitation, async ({ body, session, request }) => {
    const hash = tokenDigest(body.token);
    const found = await preview(body.token, request.id);
    if (!found) throw new AppError('TOKEN_INVALID');
    if (found.state === 'expired') throw new AppError('INVITATION_EXPIRED');
    if (found.state === 'used') throw new AppError('INVITATION_INACTIVE');
    const profile = await database.withIdentity(request.id, (s) => s.userProfile(session.userId));
    if (!profile?.emailVerified) throw new AppError('EMAIL_NOT_VERIFIED');
    if (profile.email !== found.email) throw new AppError('INVITATION_WRONG_EMAIL');

    const joined = await database.withTenant(
      { tenantId: found.tenantId, userId: session.userId, requestId: request.id },
      async (db) => {
        const current = await tenancy.getLab(db);
        if (!current || labAccess(status(current.status), 'POST') !== 'open') {
          throw new AppError('INVITATION_INACTIVE');
        }
        const pending = await tenancy.pendingInvitationByToken(db, hash);
        if (!pending) throw new AppError('INVITATION_INACTIVE');
        if (pending.expired) throw new AppError('INVITATION_EXPIRED');
        if (pending.email !== profile.email) throw new AppError('INVITATION_WRONG_EMAIL');
        // Whoever sent it must still be able to give these roles (SEC-C-58).
        const inviter = permissionsOf(roles(await tenancy.activeRolesOf(db, pending.invitedBy)));
        if (!roles(pending.roles).every((r) => canGrant(inviter, r))) {
          throw new AppError('INVITATION_INACTIVE');
        }
        // The lab stopped using this role after it sent the invitation (REQ-ACC-22).
        if (!roles(pending.roles).every((await roleUse(db)).isOn)) {
          throw new AppError('INVITATION_INACTIVE');
        }
        // Accepting adds to what a member of this lab already holds (SEC-C-61).
        const own = await tenancy.findOwnMembership(db);
        const held = own && own.status !== 'removed' ? own.roles : [];
        const together = roles([...held, ...pending.roles]);
        checkMix(together);
        checkAddons(together, own?.addons ?? []);
        await givingRoles(db, () => tenancy.acceptInvitation(db, pending));
        return labSummary(current);
      },
    );
    // The lab's row says accepted. Spend the link too, so the page shows "used".
    await database.withIdentity(request.id, (s) => s.consumeToken('invitation', hash));
    return { lab: joined };
  });
}
