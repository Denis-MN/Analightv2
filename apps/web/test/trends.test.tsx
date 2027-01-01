// @vitest-environment jsdom
// One test over time on a patient's page (W-04) against a fake API. REQ-LAB-13,
// REQ-ACC-23, SEC-C-51. Made-up people only (D-73).
import {
  exportTrend,
  getPatient,
  getTrend,
  labContext,
  listPatientTests,
  permissionsOf,
  TREND_WIDTH,
  trendLayout,
  USUAL_NAMES,
  type RoleKey,
} from '@labflow/contracts';
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeClient } from '../src/app/client.js';
import { makeRouter } from '../src/app/router.js';
import { savePicture } from '../src/features/trends/picture.js';
import { saveFile } from '../src/features/trends/save-file.js';
import { yearsAgo } from '../src/features/trends/trends-card.js';
import type { Trend, TrendPoint } from '../src/shared/data/trends.js';
import { setCsrfToken } from '../src/shared/lib/api.js';
import { locked } from '../src/shared/lib/session.js';
import { FakeApi, LAB_A, labA, meAs, problem, withLabs } from './fake-api.js';

const LAB = `/labs/${LAB_A}`;
const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [PATIENT, NUM, BIN] = [id(1), id(501), id(502)];
const PAGE = `${LAB}/patients/${PATIENT}`;
const range = (low: string | null, high: string | null): NonNullable<TrendPoint['range']> => ({
  sex: null,
  fromMonths: 0,
  toMonths: null,
  low,
  high,
  veryLow: null,
  veryHigh: null,
});
const point = (n: number, date: string, value: string, over: Partial<TrendPoint> = {}) =>
  ({
    visitId: id(800 + n),
    visitNumber: `VIS-2030-000${String(n)}`,
    collected: { date, time: '08:00' },
    kind: 'number',
    value,
    unit: 'g/L',
    flag: 'normal',
    range: range('4.0', '11.5'),
    changed: [],
    ...over,
  }) satisfies TrendPoint;
const number = { id: NUM, code: 'TST-1', name: 'Synthetic test 1', kind: 'number', unit: 'g/L' } as const; // prettier-ignore
const binary = { id: BIN, code: 'TST-2', name: 'Synthetic test 2', kind: 'binary', unit: null } as const; // prettier-ignore
const three = [
  point(1, '2028-01-01', '3.5', { flag: 'low' }),
  point(2, '2029-01-01', '5'),
  point(3, '2030-01-01', '12', { flag: 'high' }),
];

describe('where everything goes', () => {
  it('spreads the points by time, and keeps the range behind them', () => {
    const { spots, lines, bands, changes } = trendLayout([
      point(1, '2030-01-01', '5'),
      point(2, '2030-01-11', '12'),
      point(3, '2030-02-10', '3'),
    ]);
    const [a, b, c] = spots;
    // Ten days, then thirty.
    expect(((c?.x ?? 0) - (b?.x ?? 0)) / ((b?.x ?? 0) - (a?.x ?? 0))).toBeCloseTo(3);
    expect(lines).toHaveLength(1);
    expect(changes).toEqual([]);
    const [band] = bands;
    expect(bands).toHaveLength(1);
    expect([band?.x, band?.width]).toEqual([0, TREND_WIDTH]);
    const [top, bottom] = [band?.y ?? 0, (band?.y ?? 0) + (band?.height ?? 0)];
    expect(b?.y).toBeLessThan(top);
    expect(a?.y).toBeGreaterThan(top);
    expect(a?.y).toBeLessThan(bottom);
    expect(c?.y).toBeGreaterThan(bottom);
    // The line comes down to the last one, so its value goes under it.
    expect(spots.map((s) => s.below)).toEqual([true, false, true]);
  });

  it('never joins two units, and gives each its own scale', () => {
    const mgdl = { unit: 'mg/dL', range: range('70', '200') };
    const { spots, lines, bands, changes } = trendLayout([
      point(1, '2030-01-01', '5'),
      point(2, '2030-01-11', '6'),
      point(3, '2030-01-21', '90', { ...mgdl, changed: ['unit', 'range'] }),
      point(4, '2030-01-31', '100', mgdl),
    ]);
    expect(lines.map((d) => d.split('L').length)).toEqual([2, 2]);
    expect(changes.map((x) => x.point.visitNumber)).toEqual(['VIS-2030-0003']);
    expect(changes[0]?.x).toBeCloseTo(((spots[1]?.x ?? 0) + (spots[2]?.x ?? 0)) / 2);
    expect(bands).toHaveLength(2);
    // Not squeezed flat against the bottom by the bigger numbers.
    expect((spots[0]?.y ?? 0) - (spots[1]?.y ?? 0)).toBeGreaterThan(10);
  });

  it('steps the range where it changed, and leaves out values that would sit on another', () => {
    const many = Array.from(
      { length: 100 },
      (_, i) =>
      point(1, new Date(Date.UTC(2030, 0, 1 + i)).toISOString().slice(0, 10), i === 50 ? '20' : '5', i === 50 ? { flag: 'high' } : {}), // prettier-ignore
    );
    const { spots } = trendLayout(many);
    expect(spots).toHaveLength(100);
    expect(spots.filter((s) => s.label).length).toBeLessThan(13);
    // The newest and the high one are always there.
    expect(spots[99]?.label).toBe(true);
    expect(spots[50]?.label).toBe(true);
    const stepped = trendLayout([
      point(1, '2030-01-01', '5'),
      point(2, '2030-01-11', '5', { changed: ['range'], range: range('4.0', null) }),
      point(3, '2030-01-21', '5', { changed: ['range'], range: null, flag: null }),
    ]);
    expect(stepped.lines).toHaveLength(1);
    expect(stepped.bands).toHaveLength(2);
  });

  it('puts one result in the middle, and two at the same minute next to nothing', () => {
    expect(trendLayout([point(1, '2030-01-01', '0', { range: null, flag: null })]).spots[0]?.x).toBe(TREND_WIDTH / 2); // prettier-ignore
    const same = trendLayout([point(1, '2030-01-01', '5'), point(2, '2030-01-01', '5')]);
    for (const s of same.spots) expect(Number.isFinite(s.x) && Number.isFinite(s.y)).toBe(true);
    expect(trendLayout([]).spots).toEqual([]);
  });

  it('counts years back by the calendar', () => {
    expect(yearsAgo(1, '2030-01-09')).toBe('2029-01-09');
    expect(yearsAgo(1, '2028-02-29')).toBe('2027-03-01');
  });
});

vi.mock('../src/features/trends/save-file.js', () => ({ saveFile: vi.fn() }));
vi.mock('../src/features/trends/picture.js', () => ({
  savePicture: vi.fn(() => Promise.resolve()),
}));

let api: FakeApi;
let user: ReturnType<typeof userEvent.setup>;
function inLabAs(role: RoleKey): void {
  withLabs(api, labA);
  api.answer(
    labContext,
    {
      lab: { id: LAB_A, slug: labA.slug, name: labA.name, status: 'active' },
      membershipId: id(99),
      roles: [role],
      roleNames: USUAL_NAMES,
      permissions: [...permissionsOf([role])],
      grantableRoles: [],
      idleMinutes: 15,
      approvalsOff: false,
      lostDoctor: null,
    },
    `${LAB}/context`,
  );
}
function open(): void {
  const client = makeClient();
  const history = createMemoryHistory({ initialEntries: [`/l/test-lab-a/patients/${PATIENT}`] });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={makeRouter(client, history)} />
    </QueryClientProvider>,
  );
}
const has = (tests: readonly ((typeof number | typeof binary) & { results: number })[]) => {
  api.answer(listPatientTests, { data: [...tests] }, `${PAGE}/tests`);
};
const trend = (of: typeof number | typeof binary, points: TrendPoint[], more = false) =>
  ({ test: of, more, points }) satisfies Trend;
const looks = () => api.sent.filter((s) => /\/(tests|trends)/.test(s.path)).map((s) => s.path);

beforeAll(async () => {
  await import('../src/features/patients/patient-page.js');
  await import('../src/features/orders/patient-visits.js');
});
beforeEach(() => {
  vi.stubGlobal('scrollTo', vi.fn());
  vi.useFakeTimers({ now: new Date(2030, 0, 9, 8), toFake: ['Date'] });
  localStorage.clear();
  setCsrfToken(null);
  locked.set(false);
  api = new FakeApi();
  api.on('GET /me', { body: meAs() });
  api.answer(
    getPatient,
    {
      id: PATIENT,
      patientNumber: 'TST-0001',
      fullName: 'Test Patient 1',
      sex: 'other',
      dateOfBirth: '1990-01-01',
      age: { value: 40, unit: 'years', estimated: false },
      phone: '+254700000001',
      email: null,
      residence: 'Test Town',
      nextOfKin: null,
      identity: null,
      usualPayer: null,
      privacyNotice: { number: 1, givenAt: '2026-12-01T08:00:00.000Z' },
      registeredAt: '2026-12-01T08:00:00.000Z',
      registeredBy: null,
      deactivated: null,
      version: 1,
    },
    PAGE,
  );
  user = userEvent.setup();
});
afterEach(() => {
  act(() => {
    locked.set(false);
  });
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the Trends card (W-04, REQ-LAB-13)', () => {
  it('draws the test with the most results, and lists each one in a table', async () => {
    inLabAs('pathologist');
    has([
      { ...binary, results: 1 },
      { ...number, results: 3 },
    ]);
    api.answer(getTrend, trend(number, three), `${PAGE}/trends/${NUM}`);
    open();
    const chart = await screen.findByRole('img', { name: /^Synthetic test 1, 3 results, / });
    expect(chart.getAttribute('aria-label')).toContain('1 Jan 2028 to 1 Jan 2030. 2 high or low.');
    const drawn = within(chart);
    expect(drawn.getByText('3.5 L')).toBeTruthy();
    expect(drawn.getByText('12 H')).toBeTruthy();
    expect(drawn.getByText('Reference 4.0 to 11.5')).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Synthetic test 1, g/L · 3 results' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Show as table' }));
    const rows = within(screen.getByRole('table', { name: 'Results' })).getAllByRole('row');
    // Newest first.
    expect(rows.slice(1).map((r) => r.textContent)).toEqual([
      '1 Jan 203012 g/LH · High4.0 to 11.5VIS-2030-0003',
      '1 Jan 20295 g/LN · Normal4.0 to 11.5VIS-2030-0002',
      '1 Jan 20283.5 g/LL · Low4.0 to 11.5VIS-2030-0001',
    ]);
  });

  it('shows positive and negative as dated chips, and says when one is all there is', async () => {
    inLabAs('lab_technician');
    has([
      { ...binary, results: 1 },
      { ...number, results: 3 },
    ]);
    api.answer(getTrend, trend(number, three), `${PAGE}/trends/${NUM}`);
    const yes = point(4, '2030-01-02', 'positive', { kind: 'binary', unit: null, flag: null, range: null }); // prettier-ignore
    api.answer(getTrend, trend(binary, [yes]), `${PAGE}/trends/${BIN}`);
    open();
    await user.selectOptions(await screen.findByLabelText('Test'), BIN);
    const list = within(await screen.findByRole('list', { name: 'Results' }));
    expect(list.getByRole('listitem').textContent).toBe('2 Jan 2030Positive');
    expect(screen.getByText('One result so far. A trend needs at least two.')).toBeTruthy();
    // Nothing of the other test stays.
    expect(screen.queryByText('12 H')).toBeNull();
  });

  it('opens a number when two tests have as many results', async () => {
    inLabAs('pathologist');
    has([
      { ...binary, results: 1 },
      { ...number, results: 1 },
    ]);
    api.answer(getTrend, trend(number, three.slice(2)), `${PAGE}/trends/${NUM}`);
    open();
    expect(await screen.findByText('12 H')).toBeTruthy();
  });

  it('asks for a period by its first day', async () => {
    inLabAs('pathologist');
    has([{ ...number, results: 3 }]);
    api.answer(getTrend, trend(number, three, true), `${PAGE}/trends/${NUM}`);
    api.answer(getTrend, trend(number, []), `${PAGE}/trends/${NUM}?from=2029-01-09`);
    open();
    expect(await screen.findByText('Only the newest 3 results are here.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '1 year' }));
    expect(await screen.findByText('No results for this test in this period.')).toBeTruthy();
    expect(looks().at(-1)).toContain('?from=2029-01-09');
  });

  it('says so when nothing is released, and leaves when a shared computer is locked', async () => {
    inLabAs('pathologist');
    has([]);
    open();
    expect(await screen.findByText('No released results yet.')).toBeTruthy();
    cleanup();
    api.on('GET /me', { body: meAs('active', true) });
    has([{ ...number, results: 3 }]);
    api.answer(getTrend, trend(number, three), `${PAGE}/trends/${NUM}`);
    open();
    await screen.findByText('12 H');
    act(() => {
      locked.set(true);
    });
    expect(screen.queryByText('12 H')).toBeNull();
    expect(screen.queryByRole('option')).toBeNull();
  });

  it('makes the picture only once the export is recorded (REQ-LAB-14)', async () => {
    inLabAs('pathologist');
    has([{ ...number, results: 3 }]);
    api.answer(getTrend, trend(number, three), `${PAGE}/trends/${NUM}`);
    const path = `POST ${PAGE}/trends/${NUM}/export`;
    api.on(path, problem('FORBIDDEN'));
    open();
    await screen.findByText('12 H');
    const take = async () => {
      await user.click(screen.getByRole('button', { name: 'Export' }));
      await user.click(screen.getByRole('menuitem', { name: /^PNG image/ }));
    };
    await take();
    await screen.findByRole('alert');
    expect(savePicture).not.toHaveBeenCalled();
    api.answer(exportTrend, { lab: 'Test Lab A', patientNumber: 'TST-0001', exported: { date: '2030-01-09', time: '08:00' }, pdf: null }, `${PAGE}/trends/${NUM}/export`); // prettier-ignore
    // Behind the table the chart is still there to draw.
    await user.click(screen.getByRole('button', { name: 'Show as table' }));
    await take();
    await waitFor(() => {
      expect(savePicture).toHaveBeenCalledTimes(1);
    });
    expect(api.calls(path).map((c) => c.body)).toEqual(Array(2).fill({ format: 'png', from: null })); // prettier-ignore
    const [chart, words, file] = vi.mocked(savePicture).mock.calls[0] ?? [];
    expect(chart?.textContent).toContain('12 H');
    expect(words).toEqual({
      head: ['Test Lab A', 'Synthetic test 1, g/L · 1 Jan 2028 to 1 Jan 2030'],
      foot: 'Patient ID TST-0001 · Exported 9 Jan 2030, 08:00',
    });
    expect(file).toBe('TST-0001-TST-1-trend.png');
  });

  it('saves the PDF the API made, of a test without a line too', async () => {
    inLabAs('pathologist');
    has([{ ...binary, results: 1 }]);
    const yes = point(4, '2030-01-02', 'positive', { kind: 'binary', unit: null, flag: null, range: null }); // prettier-ignore
    api.answer(getTrend, trend(binary, [yes]), `${PAGE}/trends/${BIN}`);
    api.answer(exportTrend, { lab: 'Test Lab A', patientNumber: 'TST-0001', exported: { date: '2030-01-09', time: '08:00' }, pdf: btoa('%PDF-synthetic') }, `${PAGE}/trends/${BIN}/export`); // prettier-ignore
    open();
    await user.click(await screen.findByRole('button', { name: 'Export' }));
    expect(screen.queryByRole('menuitem', { name: 'PNG image' })).toBeNull();
    await user.click(screen.getByRole('menuitem', { name: 'PDF, A4' }));
    await waitFor(() => {
      expect(saveFile).toHaveBeenCalledTimes(1);
    });
    const [file, name] = vi.mocked(saveFile).mock.calls[0] ?? [];
    expect([file?.type, file?.size, name]).toEqual(['application/pdf', 14, 'TST-0001-TST-2-trend.pdf']); // prettier-ignore
    expect(api.calls(`POST ${PAGE}/trends/${BIN}/export`).map((c) => c.body)).toEqual([{ format: 'pdf', from: null }]); // prettier-ignore
  });

  it('is never there for the front desk or Finance (REQ-ACC-23)', async () => {
    for (const role of ['receptionist', 'finance_officer'] as const) {
      inLabAs(role);
      open();
      await screen.findByRole('heading', { name: 'Visits' });
      expect(screen.queryByRole('heading', { name: 'Trends' })).toBeNull();
      cleanup();
    }
    expect(looks()).toEqual([]);
  });
});
