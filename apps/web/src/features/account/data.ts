// What the pages of Your account share (A-01).
import {
  getMyResponsibility,
  getMySignature,
  myAddons,
  mySessions,
  type AnswerOf,
} from '@labflow/contracts';
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { call } from '../../shared/lib/api.js';
import { meQuery, myLabsQuery, type MyLab } from '../../shared/lib/session.js';
import { askForCode } from '../../shared/lib/step-up.js';

/** The person and their labs. The route loads both before a page is drawn. */
export function useAccount() {
  const client = useQueryClient();
  const me = useQuery(meQuery).data ?? null;
  const labs: readonly MyLab[] = useQuery(myLabsQuery).data ?? [];
  return {
    me,
    labs,
    refreshMe: () => client.invalidateQueries({ queryKey: meQuery.queryKey, exact: true }),
    /**
     * Asks for the code before a form opens, so nobody types it all first. The
     * API decides: every action still handles a code that has gone stale.
     */
    codeFirst: async (reason: string): Promise<void> => {
      const now = await client.query({ ...meQuery, staleTime: 0 });
      if (now?.user.mfaEnabled && !now.session.mfaFresh) await askForCode(reason);
    },
  };
}

// Under ['lab', …], so it leaves memory with everything else of that lab.
export const signatureQuery = (labId: string) =>
  queryOptions({
    queryKey: ['lab', labId, 'my-signature'],
    queryFn: () => call(getMySignature, { params: { labId } }),
  });

export const responsibilityQuery = (labId: string) =>
  queryOptions({
    queryKey: ['lab', labId, 'my-responsibility'],
    queryFn: () => call(getMyResponsibility, { params: { labId } }),
  });

export const addonsQuery = (labId: string) =>
  queryOptions({
    queryKey: ['lab', labId, 'my-addons'],
    queryFn: async () => (await call(myAddons, { params: { labId } })).data,
  });

export type Session = AnswerOf<typeof mySessions>['sessions'][number];
export const sessionsQuery = queryOptions({
  queryKey: ['me', 'sessions'],
  queryFn: async () => (await call(mySessions)).sessions,
});

const ZONE = 'Africa/Nairobi';
const day = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: ZONE,
});
const time = new Intl.DateTimeFormat('en-GB', { timeStyle: 'short', timeZone: ZONE });
export const dayText = (iso: string): string => day.format(Date.parse(iso));
export const timeText = (iso: string): string => `${dayText(iso)}, ${time.format(Date.parse(iso))}`;

// Order matters: Edge and Opera also say Chrome, and Chrome also says Safari.
const BROWSERS = [
  [/Edg(e|A|iOS)?\//, 'Edge'],
  [/OPR\//, 'Opera'],
  [/SamsungBrowser\//, 'Samsung Internet'],
  [/(Firefox|FxiOS)\//, 'Firefox'],
  [/(Chrome|CriOS)\//, 'Chrome'],
  [/Safari\//, 'Safari'],
] as const;
const SYSTEMS = [
  [/iPhone/, 'iPhone'],
  [/iPad/, 'iPad'],
  [/Android/, 'Android'],
  [/Windows/, 'Windows'],
  [/Mac OS X|Macintosh/, 'Mac'],
  [/CrOS/, 'Chromebook'],
  [/Linux/, 'Linux'],
] as const;

/** Words for a browser, from what it says about itself. Never the raw text. */
export function deviceName(userAgent: string | null): string {
  const find = (list: readonly (readonly [RegExp, string])[]) =>
    list.find(([pattern]) => pattern.test(userAgent ?? ''))?.[1];
  const browser = find(BROWSERS);
  const system = find(SYSTEMS);
  if (browser && system) return `${browser} on ${system}`;
  return browser ?? system ?? 'Unknown device';
}
export const isPhone = (userAgent: string | null): boolean =>
  /iPhone|iPad|Android/.test(userAgent ?? '');
