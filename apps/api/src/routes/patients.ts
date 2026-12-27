// Patients and the lab's privacy notice (P1-05a). REQ-PAT-01 to 04 and 06.
import type { FastifyInstance } from 'fastify';
import {
  ageFrom,
  deactivatePatient,
  findSimilarPatients,
  getPatient,
  getPrivacyNotice,
  patientFormInfo,
  PATIENTS_PER_PAGE,
  phoneNumber,
  publishPrivacyNotice,
  reactivatePatient,
  registerPatient,
  savePrivacyNoticeDraft,
  searchPatients,
  updatePatient,
  type ErrorCode,
  type ResponseOf,
} from '@labflow/contracts';
import { labSettings, patients, providers, tenancy, type TenantDb } from '@labflow/db';
import { AppError } from '../http/errors.js';
import type { addRoute, RouteDeps } from '../http/routes.js';
import type { EmailQueue } from '../identity/email.js';
import { withinPatientLimit } from './patient-limit.js';
import { noticeTemplate } from './privacy-notice.js';

const SIMILAR_MOST = 3;

type PatientView = ResponseOf<typeof getPatient>;

function toView(p: patients.Patient): PatientView {
  return {
    id: p.id,
    patientNumber: p.patientNumber,
    fullName: p.fullName,
    sex: p.sex as PatientView['sex'],
    dateOfBirth: p.dateOfBirth,
    age: ageFrom(p.ageMonths, p.dateOfBirth === null),
    phone: p.phone,
    email: p.email,
    residence: p.residence,
    nextOfKin: p.nextOfKin as PatientView['nextOfKin'],
    identity: p.identity as PatientView['identity'],
    usualPayer: p.usualPayer as PatientView['usualPayer'],
    privacyNotice: { number: p.noticeNumber, givenAt: p.noticeGivenAt.toISOString() },
    registeredAt: p.registeredAt.toISOString(),
    registeredBy: p.registeredBy,
    deactivated: p.deactivatedAt && {
      at: p.deactivatedAt.toISOString(),
      reason: p.deactivationReason as NonNullable<PatientView['deactivated']>['reason'],
      note: p.deactivationNote,
    },
    version: p.version,
  };
}

/** "T. U." for a warning that may be read by the wrong person (W-03). */
export const initialsOf = (name: string): string =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 3)
    .map((word) => `${(Array.from(word)[0] ?? '').toUpperCase()}.`)
    .join(' ');

const live = (n: patients.LiveNotice | null) =>
  n && {
    number: n.number,
    sections: n.sections,
    publishedAt: n.publishedAt.toISOString(),
    publishedBy: n.publishedBy,
  };

const NOT_A_PROVIDER = {
  pointer: '/body/usualPayer/providerId',
  code: 'not_active',
  message: 'Pick a provider that is active.',
};
async function checkPayer(
  db: TenantDb,
  payer: patients.PatientDetails['usualPayer'] | undefined,
  patientId: string | null,
): Promise<void> {
  if (payer && !(await providers.canBeUsual(db, payer.providerId, patientId))) {
    throw new AppError('VALIDATION_FAILED', [NOT_A_PROVIDER]);
  }
}

/** Turns what the database refused into an answer the person can act on. */
async function saving<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    const why = patients.patientRefusal(error);
    if (why === null) throw error;
    const codes: Partial<Record<typeof why, ErrorCode>> = {
      lab_not_active: 'LAB_NOT_VERIFIED',
      no_prefix: 'PREFIX_MISSING',
    };
    const code = codes[why];
    if (code) throw new AppError(code);
    if (why === 'provider_inactive') throw new AppError('VALIDATION_FAILED', [NOT_A_PROVIDER]);
    const message =
      why === 'born_in_future'
        ? "Date of birth can't be in the future."
        : 'Check the date of birth.';
    throw new AppError('VALIDATION_FAILED', [{ pointer: '/body/birth', code: why, message }]);
  }
}

export function registerPatientRoutes(
  app: FastifyInstance,
  deps: RouteDeps,
  email: EmailQueue,
  add: typeof addRoute,
): void {
  // The privacy notice (W-32) -------------------------------------------------------------
  const notice = async (db: TenantDb): Promise<ResponseOf<typeof getPrivacyNotice>> => {
    const lab = await tenancy.getLab(db);
    if (!lab) throw new AppError('LAB_NOT_FOUND');
    return {
      live: live(await patients.liveNotice(db)),
      draft: await patients.noticeDraft(db),
      template: noticeTemplate(lab),
    };
  };
  add(app, deps, getPrivacyNotice, ({ db }) => notice(db));
  add(app, deps, savePrivacyNoticeDraft, async ({ db, body }) => {
    if (!(await patients.saveNoticeDraft(db, body.sections, body.version))) {
      throw new AppError('VERSION_CONFLICT');
    }
    return notice(db);
  });
  add(app, deps, publishPrivacyNotice, async ({ db, body }) => {
    if (!(await patients.publishNotice(db, body.version))) throw new AppError('VERSION_CONFLICT');
    return notice(db);
  });

  // Patients (W-02, W-03, W-04) -------------------------------------------------------------
  const patient = async (db: TenantDb, id: string): Promise<PatientView> => {
    const found = await patients.getPatient(db, id);
    if (!found) throw new AppError('NOT_FOUND');
    return toView(found);
  };

  add(app, deps, patientFormInfo, async ({ db }) => ({
    nextNumber: (await labSettings.getNumbering(db)).next.patient,
    notice: live(await patients.liveNotice(db)),
  }));

  add(app, deps, searchPatients, async ({ db, body, lab }) => {
    const { found, total } = await withinPatientLimit(db, email, lab, async () => {
      const answer = await patients.searchPatients(db, body, PATIENTS_PER_PAGE);
      await patients.recordSearch(db, lab.labId, answer.found.length, answer.total);
      return { shown: answer.found.length, answer };
    });
    return {
      data: found.map(({ ageMonths, ageEstimated, registeredAt, ...p }) => ({
        ...p,
        sex: p.sex as PatientView['sex'],
        age: ageFrom(ageMonths, ageEstimated),
        registeredAt: registeredAt.toISOString(),
      })),
      total,
      page: body.page,
    };
  });

  add(app, deps, findSimilarPatients, async ({ db, body }) => {
    const found = await patients.similarPatients(
      db,
      {
        phone: body.phone === undefined ? null : phoneNumber(body.phone),
        fullName: body.fullName ?? null,
        birthDate: body.birthDate ?? null,
        exceptId: body.exceptId ?? null,
      },
      SIMILAR_MOST,
    );
    return {
      data: found.map((p) => ({
        id: p.id,
        initials: initialsOf(p.fullName),
        patientNumber: p.patientNumber,
        age: ageFrom(p.ageMonths, p.ageEstimated),
        sex: p.sex as PatientView['sex'],
        match: p.samePhone ? ('phone' as const) : ('name' as const),
      })),
    };
  });

  add(app, deps, registerPatient, async ({ db, body }) => {
    const { privacyNotice, ...details } = body;
    const lab = await tenancy.getLab(db);
    if (lab?.status !== 'active') throw new AppError('LAB_NOT_VERIFIED');
    const now = await patients.liveNotice(db);
    if (!now) throw new AppError('PRIVACY_NOTICE_MISSING');
    // A newer one was published while the form was open.
    if (now.number !== privacyNotice) throw new AppError('PRIVACY_NOTICE_CHANGED');
    await checkPayer(db, details.usualPayer, null);
    return saving(() => patients.registerPatient(db, details, now.id));
  });

  add(app, deps, getPatient, ({ db, params }) => patient(db, params.patientId));

  add(app, deps, updatePatient, async ({ db, params, body }) => {
    const { version, ...changes } = body;
    await checkPayer(db, changes.usualPayer, params.patientId);
    const saved = await saving(() =>
      patients.updatePatient(db, params.patientId, changes, version),
    );
    if (!saved) {
      const now = await patient(db, params.patientId);
      throw new AppError(now.deactivated ? 'PATIENT_STATE_CONFLICT' : 'VERSION_CONFLICT');
    }
    return patient(db, params.patientId);
  });

  add(app, deps, deactivatePatient, async ({ db, params, body }) => {
    if (body.reason === 'other' && body.note === undefined) {
      throw new AppError('VALIDATION_FAILED', [
        { pointer: '/body/note', code: 'required', message: 'Say why.' },
      ]);
    }
    const { reason, note = null } = body;
    if (!(await patients.deactivatePatient(db, params.patientId, reason, note))) {
      await patient(db, params.patientId);
      throw new AppError('PATIENT_STATE_CONFLICT');
    }
    return patient(db, params.patientId);
  });

  add(app, deps, reactivatePatient, async ({ db, params }) => {
    if (!(await patients.reactivatePatient(db, params.patientId))) {
      await patient(db, params.patientId);
      throw new AppError('PATIENT_STATE_CONFLICT');
    }
    return patient(db, params.patientId);
  });
}
