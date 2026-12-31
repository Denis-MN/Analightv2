// How a lab approves results, and its designated Doctor (P1-10). REQ-SET-09, REQ-LAB-09,
// REQ-ACC-16, D-33, SEC-B-09. The queue itself is in approvals.ts.
import type { FastifyInstance } from 'fastify';
import {
  chooseDesignatedDoctor,
  getApprovalPolicy,
  getMyResponsibility,
  optInAsDoctor,
  updateApprovalPolicy,
  withdrawAsDoctor,
  type ResponseOf,
  type RoleKey,
} from '@labflow/contracts';
import {
  designatedDoctor,
  files,
  labSettings,
  tenancy,
  type IdentityEmail,
  type Member,
  type TenantDb,
} from '@labflow/db';
import { AppError } from '../http/errors.js';
import type { addRoute, LabContext, RouteDeps } from '../http/routes.js';
import type { EmailQueue } from '../identity/email.js';
import type { IdentityDeps } from './auth.js';
import { saved } from './lab-settings.js';
import { tellAdmins } from './tell-admins.js';

type Change = Extract<IdentityEmail, { kind: 'designated_doctor_changed' }>['change'];

/** Every Lab Admin hears when an opt-in starts or ends. */
const tellOf = (
  db: TenantDb,
  email: EmailQueue,
  me: LabContext,
  doctorName: string,
  change: Change,
  fellBack = false,
): Promise<void> =>
  tellAdmins(db, email, me, ({ to, at, labName }) => ({
    kind: 'designated_doctor_changed',
    to,
    at,
    labName,
    doctorName,
    change,
    fellBack,
  }));

/**
 * Taking the Doctor role or the membership away ends an opt-in: the database does it
 * (migration 0034), this says so. Call it before the change, while the list still has
 * everyone. `after` is what the member will hold.
 */
export async function tellIfDoctorLost(
  db: TenantDb,
  email: EmailQueue,
  me: LabContext,
  target: Member,
  after: readonly RoleKey[],
): Promise<void> {
  if (target.status !== 'active' || after.includes('pathologist')) return;
  const doctor = await designatedDoctor.getDoctor(db);
  if (doctor?.membershipId !== target.id || doctor.status !== 'opted_in') return;
  const { mode } = await labSettings.getApproval(db);
  await tellOf(db, email, me, doctor.name, 'lost', mode === 'none');
}

export function registerApprovalPolicyRoutes(
  app: FastifyInstance,
  deps: RouteDeps,
  { email, webUrl }: IdentityDeps,
  add: typeof addRoute,
): void {
  const link = `${webUrl}/account/responsibilities`;

  const policy = async (db: TenantDb): Promise<ResponseOf<typeof getApprovalPolicy>> => {
    const { mode, twoPeople, amendmentDays, modeBefore, ...page } =
      await labSettings.getApproval(db);
    const { labManagerOn } = await labSettings.getRoles(db);
    const doctor = await designatedDoctor.getDoctor(db);
    return {
      mode,
      twoPeople,
      amendmentDays,
      modeBefore,
      labManagerOn,
      doctor: doctor && {
        membershipId: doctor.membershipId,
        name: doctor.name,
        status: doctor.status,
        since: doctor.since.toISOString(),
        reason: doctor.reason,
        ready: doctor.ready,
        canRemind: doctor.canRemind,
      },
      fellBack: doctor?.fellBack === true,
      ...saved(page),
    };
  };

  /** Who did it, for an email to the Doctor. */
  const names = async (db: TenantDb, me: LabContext) => {
    const lab = await tenancy.getLab(db);
    const by = await tenancy.getMember(db, me.membershipId);
    if (!lab || !by) throw new AppError('LAB_NOT_FOUND');
    return { labName: lab.name, by: by.fullName };
  };

  add(app, deps, getApprovalPolicy, ({ db }) => policy(db));
  add(app, deps, updateApprovalPolicy, async ({ db, lab: me, body }) => {
    const { version, ...values } = body;
    const before = await labSettings.getApproval(db);
    const { mode } = before;
    const modeBefore = mode === values.mode ? null : mode;
    switch (await labSettings.saveApproval(db, { ...values, modeBefore }, version)) {
      case 'conflict':
        throw new AppError('VERSION_CONFLICT');
      case 'no_lab_manager':
        throw new AppError('LAB_MANAGER_OFF');
      case 'no_doctor':
        throw new AppError('DOCTOR_NEEDED');
      case 'saved':
        break;
    }
    if (values.mode === 'none' && mode !== 'none') {
      const doctor = await designatedDoctor.getDoctor(db);
      if (!doctor) throw new AppError('DOCTOR_NEEDED');
      const { labName, by } = await names(db, me);
      await email.identityFromLab(db, {
        kind: 'designated_doctor_in_use',
        to: doctor.email,
        at: new Date().toISOString(),
        labName,
        changedBy: by,
        link,
      });
    }
    // The mode, the rule and the time decide how carefully results are checked (SEC-C-80).
    const changed = {
      ...(mode === values.mode ? {} : { mode: [mode, values.mode] as const }),
      ...(before.twoPeople === values.twoPeople
        ? {}
        : { twoPeople: [before.twoPeople, values.twoPeople] as const }),
      ...(before.amendmentDays === values.amendmentDays
        ? {}
        : { amendmentDays: [before.amendmentDays, values.amendmentDays] as const }),
    };
    if (Object.keys(changed).length > 0) {
      // Results went out under this Doctor's name, or still do.
      const doctor = mode === 'none' ? await designatedDoctor.getDoctor(db) : null;
      await tellAdmins(
        db,
        email,
        me,
        ({ by, ...rest }) => ({
          kind: 'approval_settings_changed',
          ...rest,
          changedBy: by,
          ...changed,
        }),
        [],
        doctor?.membershipId ?? null,
      );
    }
    return policy(db);
  });

  add(app, deps, chooseDesignatedDoctor, async ({ db, lab: me, body: { membershipId } }) => {
    const chosen = await tenancy.getMember(db, membershipId);
    if (!chosen || chosen.status === 'removed') throw new AppError('NOT_FOUND');
    const now = await designatedDoctor.getDoctor(db);
    const same = now?.membershipId === membershipId && now.status !== 'ended';
    if (same && now.status === 'opted_in') return policy(db);
    if (same) {
      if (!(await designatedDoctor.remindDoctor(db, now.id))) throw new AppError('DOCTOR_REMINDED');
    } else {
      switch (await designatedDoctor.askDoctor(db, membershipId)) {
        case 'in_use':
          throw new AppError('DOCTOR_IN_USE');
        case 'not_a_doctor':
          throw new AppError('VALIDATION_FAILED', [
            {
              pointer: '/body/membershipId',
              code: 'not_a_doctor',
              message: 'Choose someone who has the Doctor role.',
            },
          ]);
        case 'quiet':
          return policy(db);
        case 'asked':
          break;
      }
    }
    const { labName, by } = await names(db, me);
    await email.identityFromLab(db, {
      kind: 'designated_doctor_asked',
      to: chosen.email,
      labName,
      askedBy: by,
      reminder: same,
      link,
    });
    return policy(db);
  });

  // The Doctor's own side (Account, Responsibilities) ---------------------------------------
  const mine = async (
    db: TenantDb,
    me: LabContext,
  ): Promise<ResponseOf<typeof getMyResponsibility>> => {
    const doctor = await designatedDoctor.getDoctor(db);
    const own = await tenancy.getMember(db, me.membershipId);
    const ready =
      typeof own?.title === 'string' &&
      own.registrationNumber !== null &&
      (await files.ownSignature(db)) !== null;
    if (!doctor?.mine) return { status: 'none', since: null, askedBy: null, ready, inUse: false };
    const { mode } = await labSettings.getApproval(db);
    return {
      status: doctor.status,
      since: doctor.since.toISOString(),
      askedBy: doctor.askedBy,
      ready,
      inUse: mode === 'none' && doctor.status === 'opted_in',
    };
  };
  add(app, deps, getMyResponsibility, ({ db, lab: me }) => mine(db, me));

  add(app, deps, optInAsDoctor, async ({ db, lab: me }) => {
    switch (await designatedDoctor.optIn(db)) {
      case 'none':
        throw new AppError('DOCTOR_NOT_ASKED');
      case 'unsigned':
        throw new AppError('SIGNATURE_NEEDED');
      case 'done':
        break;
    }
    const doctor = await designatedDoctor.getDoctor(db);
    await tellOf(db, email, me, doctor?.name ?? '', 'opted_in');
    return mine(db, me);
  });

  add(app, deps, withdrawAsDoctor, async ({ db, lab: me }) => {
    const before = await designatedDoctor.getDoctor(db);
    if (!before || !(await designatedDoctor.withdraw(db))) throw new AppError('DOCTOR_NOT_ASKED');
    // What it came to, as the database did it: they may have opted in just before.
    const after = await designatedDoctor.getDoctor(db);
    await tellOf(
      db,
      email,
      me,
      before.name,
      before.status === 'asked' ? 'declined' : 'withdrew',
      after?.fellBack === true,
    );
    return mine(db, me);
  });
}
