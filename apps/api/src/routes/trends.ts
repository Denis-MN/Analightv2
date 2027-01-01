// One test of one patient over time (P1-14). REQ-LAB-13, REQ-ACC-23.
import type { FastifyInstance } from 'fastify';
import {
  exportTrend,
  getTrend,
  listPatientTests,
  TREND_EXPORTS_MOST,
  TREND_POINTS_MOST,
  type ResponseOf,
} from '@labflow/contracts';
import {
  exportWait,
  files,
  labSettings,
  recordExport,
  tenancy,
  trends,
  type TenantDb,
} from '@labflow/db';
import { drawPdf, layOutTrend, pictureSize, type TrendSheet } from '@labflow/pdf';
import type { FileStorage } from '../files/storage.js';
import { AppError } from '../http/errors.js';
import type { addRoute, LabContext, RouteDeps } from '../http/routes.js';

type Point = ResponseOf<typeof getTrend>['points'][number];

/** What the chart draws. An age group that gives the same limits is no change, nor is 4 for 4.0. */
const limits = ({ range }: trends.TrendPoint): string =>
  JSON.stringify([range?.low, range?.high].map((l) => (l ? Number(l) : null)));

/** Oldest first, each with what is not as in the one before. */
function pointsOf(found: readonly trends.TrendPoint[]): { points: Point[]; more: boolean } {
  const oldestFirst = found.slice(0, TREND_POINTS_MOST).reverse();
  const points = oldestFirst.map((p, i): Point => {
    const before = oldestFirst[i - 1];
    return {
      ...p,
      flag: p.flag as Point['flag'],
      changed: [
        ...(before && before.unit !== p.unit ? (['unit'] as const) : []),
        ...(before && limits(before) !== limits(p) ? (['range'] as const) : []),
      ],
    };
  });
  return { points, more: found.length > TREND_POINTS_MOST };
}

export function registerTrendRoutes(
  app: FastifyInstance,
  deps: RouteDeps,
  storage: FileStorage,
  add: typeof addRoute,
): void {
  add(app, deps, listPatientTests, async ({ db, params: { patientId } }) => {
    const data = await trends.patientTests(db, patientId);
    if (data === null) throw new AppError('NOT_FOUND');
    return { data };
  });

  add(app, deps, getTrend, async ({ db, params: { patientId, testId }, query }) => {
    const tests = await trends.patientTests(db, patientId);
    const known = tests?.find((t) => t.id === testId);
    if (!known) throw new AppError('NOT_FOUND');
    const { id, code, name, kind, unit } = known;
    const found = await trends.trend(db, patientId, testId, query.from ?? null, TREND_POINTS_MOST);
    return { test: { id, code, name, kind, unit }, ...pointsOf(found) };
  });

  /** Drawn when asked for and never stored: an export is no document of record (security/65). */
  const pdfOf = async (
    db: TenantDb,
    lab: LabContext,
    { found, ...sheet }: { found: trends.TrendPoint[] } & Pick<TrendSheet, 'test' | 'exported' | 'patientNumber'>, // prettier-ignore
  ): Promise<Buffer> => {
    const [own, brand, by] = [
      await tenancy.getLab(db),
      await labSettings.getBranding(db),
      await tenancy.getMember(db, lab.membershipId),
    ];
    if (!own || !by) throw new AppError('NOT_FOUND');
    const logo = brand.logoFileId === null ? null : await files.getFile(db, brand.logoFileId);
    const pictures = new Map<string, Uint8Array>();
    if (logo) pictures.set(logo.id, await storage.get({ tenantId: lab.labId, key: logo.storageKey })); // prettier-ignore
    const { name, address, city, poBox, phone, email } = own;
    const pages = layOutTrend(
      {
        ...sheet,
        ...pointsOf(found),
        lab: { name, address, city, poBox, phone, email, logoFileId: logo?.id ?? null, header: brand.reportHeader, footer: null }, // prettier-ignore
        exportedBy: by.displayName ?? by.fullName,
      },
      new Map([...pictures].map(([id, bytes]) => [id, pictureSize(bytes)])),
    );
    // A reader shows the title: the test's code, and nobody's name or number.
    return drawPdf(pages, { title: `Test trend ${sheet.test.code}`, author: name, made: new Date(), pictures }); // prettier-ignore
  };

  add(
    app,
    deps,
    exportTrend,
    async ({ db, lab: where, params: { patientId, testId }, body, reply }) => {
      const facts = await trends.exportFacts(db, patientId);
      if (!facts) throw new AppError('NOT_FOUND');
      // Nothing with the lab's name on it leaves before it is verified (D-02).
      if (!facts.active) throw new AppError('LAB_NOT_VERIFIED');
      const wait = await exportWait(db, TREND_EXPORTS_MOST);
      if (wait > 0) throw new AppError('RATE_LIMITED', undefined, { retryAfter: wait });
      const found = await trends.trend(db, patientId, testId, body.from, TREND_POINTS_MOST);
      const test = (await trends.patientTests(db, patientId))?.find((t) => t.id === testId);
      if (found.length === 0 || !test) throw new AppError('NOT_FOUND');
      await recordExport(db, {
        action: 'export.trend',
        entityType: 'patients',
        entityId: patientId,
        counts: {
          testId,
          format: body.format,
          from: body.from,
          results: Math.min(found.length, TREND_POINTS_MOST),
        },
      });
      const { lab, patientNumber, exported } = facts;
      if (body.format === 'png') return { lab, patientNumber, exported, pdf: null };
      const pdf = await pdfOf(db, where, { found, test, patientNumber, exported });
      // Never shown in place of the app, whoever asks for it.
      reply.header('content-disposition', 'attachment; filename="trend.pdf"');
      return { lab, patientNumber, exported, pdf: pdf.toString('base64') };
    },
  );
}
