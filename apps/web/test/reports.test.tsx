// @vitest-environment jsdom
// The report on the visit page and the public check page (P-10) against a fake API.
// REQ-REP-04, REQ-REP-06, REQ-REP-07, D-40, D-119. Made-up people only.
import {
  checkReport,
  downloadReport,
  getReportCheckLink,
  getVisit,
  getVisitReport,
  labContext,
  permissionsOf,
  searchReports,
  USUAL_NAMES,
  type AnswerOf,
  type RoleKey,
  type TENANT_STATUSES,
} from '@labflow/contracts';
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeClient } from '../src/app/client.js';
import { makeRouter } from '../src/app/router.js';
import { pdfState } from '../src/shared/data/reports.js';
import { setCsrfToken } from '../src/shared/lib/api.js';
import { locked } from '../src/shared/lib/session.js';
import { clearToast } from '../src/shared/ui/toast.js';
import { FakeApi, LAB_A, labA, meAs, problem, withLabs } from './fake-api.js';

const LAB = `/labs/${LAB_A}`;
const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const VISIT = id(801);
const REPORT = `${LAB}/visits/${VISIT}/report`;
const [ONE, TWO] = [id(1), id(2)];
type Report = NonNullable<AnswerOf<typeof getVisitReport>['report']>;
type Version = Report['versions'][number];

const visit: AnswerOf<typeof getVisit> = {
  id: VISIT,
  visitNumber: 'VIS-2030-0001',
  patient: { id: id(9), patientNumber: 'TST-0001', fullName: 'Test Patient 1' },
  bookingId: null,
  openedAt: '2030-01-09T05:00:00.000Z',
  openedBy: 'Test User',
  collected: { date: '2030-01-09', time: '08:00' },
  requester: null,
  billTo: null,
  requestForm: null,
  orders: [],
  invoice: {
    id: id(921),
    invoiceNumber: 'INV-2030-0001',
    status: 'pending',
    issueDate: '2030-01-09',
    dueDate: '2030-01-16',
    total: '0.00',
    paid: '0.00',
  },
};
const version = (over: Partial<Version> = {}): Version => ({
  id: ONE,
  version: 1,
  issuedAt: new Date().toISOString(),
  interim: false,
  amended: false,
  ready: true,
  approvedBy: ['Test User 1'],
  changes: [],
  ...over,
});

let api: FakeApi;
let user: ReturnType<typeof userEvent.setup>;
const went = vi.fn();
const copied = vi.fn(() => Promise.resolve());

const has = (...versions: Version[]) =>
  api.answer(getVisitReport, { report: { number: 'RPT-2030-0001', versions } }, REPORT);
const none = () => api.answer(getVisitReport, { report: null }, REPORT);
function open(path: string) {
  const client = makeClient();
  render(
    <QueryClientProvider client={client}>
      <RouterProvider
        router={makeRouter(client, createMemoryHistory({ initialEntries: [path] }))}
      />
    </QueryClientProvider>,
  );
}
const openVisit = () => {
  open(`/l/test-lab-a/visits/${VISIT}`);
};
function inLabAs(role: RoleKey, status: (typeof TENANT_STATUSES)[number] = 'active'): void {
  api.on('GET /me', { body: meAs() });
  withLabs(api, labA);
  api.answer(getVisit, visit, `${LAB}/visits/${VISIT}`);
  api.answer(
    labContext,
    {
      lab: { id: LAB_A, slug: labA.slug, name: labA.name, status },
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

beforeAll(async () => {
  await import('../src/features/orders/visit-page.js');
  await import('../src/features/reports/visit-report.js');
  await import('../src/features/reports/check-page.js');
  await import('../src/features/reports/reports-page.js');
});
beforeEach(() => {
  vi.stubGlobal('scrollTo', vi.fn());
  vi.stubGlobal('location', { assign: went });
  localStorage.clear();
  setCsrfToken(null);
  locked.set(false);
  api = new FakeApi();
  user = userEvent.setup();
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: copied },
    configurable: true,
  });
});
afterEach(() => {
  act(() => {
    clearToast();
    locked.set(false);
  });
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('the report of a visit', () => {
  it('shows every version, and what an amended one changed', async () => {
    inLabAs('lab_technician');
    has(
      version({
        id: TWO,
        version: 2,
        amended: true,
        changes: [{ test: 'Synthetic TST-1', reason: 'Synthetic reason' }],
      }),
      version(),
    );
    openVisit();
    expect(await screen.findByText('RPT-2030-0001')).toBeTruthy();
    expect(screen.getAllByText('Current')).toHaveLength(1);
    expect(screen.getAllByText('Replaced')).toHaveLength(1);
    expect(screen.getByText('Synthetic TST-1 was amended. Reason: Synthetic reason')).toBeTruthy();
  });

  it('downloads the file, and copies the check link', async () => {
    inLabAs('lab_technician');
    has(version());
    const FILE = 'https://files.example.test/one.pdf';
    api.answer(
      downloadReport,
      { state: 'ready', url: FILE, expiresAt: '2030-01-09T08:01:00.000Z' },
      `${LAB}/report-versions/${ONE}/download`,
    );
    const CHECK = 'https://app.example.test/r/abc';
    api.answer(getReportCheckLink, { url: CHECK }, `${LAB}/report-versions/${ONE}/check-link`);
    openVisit();
    await user.click(await screen.findByRole('button', { name: 'Download PDF of version 1' }));
    await waitFor(() => {
      expect(went).toHaveBeenCalledWith(FILE);
    });
    await user.click(screen.getByRole('button', { name: 'Copy check link' }));
    expect(await screen.findByText('Check link copied.')).toBeTruthy();
    expect(copied).toHaveBeenCalledWith(CHECK);
  });

  it('is not on the page of someone who may not see results (REQ-ACC-23)', async () => {
    inLabAs('receptionist');
    openVisit();
    expect(await screen.findByText('What was ordered')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Report' })).toBeNull();
    expect(api.calls(`GET ${REPORT}`)).toEqual([]);
  });

  it('waits for the PDF, and says so when it is late', async () => {
    inLabAs('lab_technician');
    has(version({ ready: false }));
    openVisit();
    expect(await screen.findByLabelText('Preparing the PDF')).toBeTruthy();
    const button = screen.getByRole<HTMLButtonElement>('button', { name: /^Download PDF/ });
    expect(button.disabled).toBe(true);
    expect(button.title).toBe('The PDF will be ready in a few seconds.');
    has(version());
    await waitFor(
      () => {
        expect(button.disabled).toBe(false);
      },
      { timeout: 5000 },
    );
    const at = Date.parse('2030-01-09T08:00:00.000Z');
    const waiting = { ready: false, issuedAt: '2030-01-09T08:00:00.000Z' };
    expect(pdfState(waiting, at + 89_000)).toBe('preparing');
    expect(pdfState(waiting, at + 91_000)).toBe('late');
    expect(pdfState({ ...waiting, ready: true }, at + 91_000)).toBe('ready');
  }, 10_000);

  it('a late PDF can be asked for again', async () => {
    inLabAs('lab_technician');
    has(version({ ready: false, issuedAt: '2026-01-01T08:00:00.000Z' }));
    api.answer(downloadReport, { state: 'preparing' }, `${LAB}/report-versions/${ONE}/download`);
    openVisit();
    expect(await screen.findByText('PDF not ready')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /^Download PDF/ }));
    expect(await screen.findByText('The PDF will be ready in a few seconds.')).toBeTruthy();
    expect(went).not.toHaveBeenCalled();
  });

  it('says when there is none, and why a lab that is not verified has none', async () => {
    inLabAs('lab_technician');
    none();
    openVisit();
    expect(await screen.findByText(/^No report yet/)).toBeTruthy();
    cleanup();
    inLabAs('lab_technician', 'pending_review');
    openVisit();
    expect(await screen.findByText("Reports can't be issued until your lab is verified.")).toBeTruthy(); // prettier-ignore
  });
});

describe('the reports archive (W-11)', () => {
  type Row = AnswerOf<typeof searchReports>['data'][number];
  const SEARCH = `${LAB}/reports/search`;
  const row = (n: number, over: Partial<Row> = {}): Row => ({
    visitId: id(800 + n),
    visitNumber: `VIS-2030-000${String(n)}`,
    patient: {
      id: id(10 + n),
      patientNumber: `TST-000${String(n)}`,
      fullName: `Test Patient ${String(n)}`,
    },
    tests: ['Synthetic TST-1'],
    status: 'released',
    report: { number: `RPT-2030-000${String(n)}`, versions: [version({ id: id(n) })] },
    ...over,
  });
  const found = (data: Row[], total = data.length) => {
    api.on(`POST ${SEARCH}`, ({ body }) => ({
      body: searchReports.response.parse({ data, total, page: (body as { page: number }).page }),
    }));
  };
  const asked = () => api.calls(`POST ${SEARCH}`).map((c) => c.body);
  const NOTHING = { term: '', status: null, released: null, payment: null, page: 1 };

  it('lists one row for each visit, and opens every version of it', async () => {
    inLabAs('lab_technician');
    found([
      row(1, {
        status: 'amended',
        report: {
          number: 'RPT-2030-0001',
          versions: [
            version({
              id: TWO,
              version: 2,
              amended: true,
              changes: [{ test: 'Synthetic TST-1', reason: 'Synthetic reason' }],
            }),
            version(),
          ],
        },
      }),
      row(2, { status: 'waiting', report: null }),
    ]);
    open('/l/test-lab-a/reports');
    expect(await screen.findByText('Showing 1 to 2 of 2 visits')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Reports' })).toBeTruthy();
    expect(screen.getByText('No report yet')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'VIS-2030-0002' })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /^Download PDF/ })).toHaveLength(1);
    expect(screen.queryByText('Replaced')).toBeNull();
    const versions = screen.getByRole('button', { name: 'Versions of RPT-2030-0001' });
    await user.click(versions);
    expect(versions.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Replaced')).toBeTruthy();
    expect(screen.getByText('Synthetic TST-1 was amended. Reason: Synthetic reason')).toBeTruthy();
  });

  it('asks with the words in the body, once typing stops, from the first page', async () => {
    inLabAs('lab_technician');
    found([row(1)], 60);
    open('/l/test-lab-a/reports');
    await user.click(await screen.findByRole('button', { name: 'Next' }));
    await waitFor(() => {
      expect(asked()).toEqual([NOTHING, { ...NOTHING, page: 2 }]);
    });
    await user.selectOptions(screen.getByLabelText('Status'), 'Amended');
    await user.type(screen.getByLabelText('Search reports'), 'Test');
    await waitFor(() => {
      expect(asked().at(-1)).toEqual({ ...NOTHING, term: 'Test', status: 'amended' });
    });
    // Not one for each letter.
    expect(asked()).toHaveLength(4);
    await user.selectOptions(screen.getByLabelText('Released'), '7 days');
    await user.selectOptions(screen.getByLabelText('Payment'), 'Credit');
    await waitFor(() => {
      expect(asked().at(-1)).toMatchObject({
        released: { kind: 'last', days: 7 },
        payment: 'credit',
      });
    });
  });

  it('waits for both dates', async () => {
    inLabAs('lab_technician');
    found([row(1)]);
    open('/l/test-lab-a/reports');
    await screen.findByText('Showing 1 to 1 of 1 visit');
    await user.selectOptions(screen.getByLabelText('Released'), 'Pick dates');
    expect(screen.getByText('Choose both dates.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2030-01-05' } });
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2030-01-04' } });
    expect(screen.getByText('Choose a day after From.')).toBeTruthy();
    expect(asked()).toHaveLength(1);
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2030-01-06' } });
    await waitFor(() => {
      expect(asked().at(-1)).toMatchObject({
        released: { kind: 'between', from: '2030-01-05', to: '2030-01-06' },
      });
    });
  });

  it('asks about one visit, not the whole list, while its PDF is made', async () => {
    inLabAs('lab_technician');
    found([row(1, { report: { number: 'RPT-2030-0001', versions: [version({ ready: false })] } })]);
    const ONE_VISIT = `${LAB}/visits/${id(801)}/report`;
    const say = (ready: boolean) =>
      api.answer(getVisitReport, { report: { number: 'RPT-2030-0001', versions: [version({ ready })] } }, ONE_VISIT); // prettier-ignore
    say(false);
    open('/l/test-lab-a/reports');
    expect(await screen.findByText('Preparing PDF')).toBeTruthy();
    say(true);
    await waitFor(
      () => {
        expect(screen.queryByText('Preparing PDF')).toBeNull();
      },
      { timeout: 5000 },
    );
    expect(asked()).toHaveLength(1);
  }, 10_000);

  it('leaves the screen while a shared computer is locked (SEC-C-51)', async () => {
    inLabAs('lab_technician');
    api.on('GET /me', { body: meAs('active', true) });
    found([row(1)]);
    open('/l/test-lab-a/reports');
    expect(await screen.findByText('Test Patient 1')).toBeTruthy();
    act(() => {
      locked.set(true);
    });
    await waitFor(() => {
      expect(document.body.innerHTML).not.toContain('Test Patient 1');
    });
  });

  it('is not for the front desk or Finance (D-122)', async () => {
    for (const role of ['receptionist', 'finance_officer'] as const) {
      inLabAs(role);
      open('/l/test-lab-a/reports');
      expect(await screen.findByText("You don't have access to this page")).toBeTruthy();
      expect(screen.queryByRole('link', { name: 'Reports' })).toBeNull();
      cleanup();
    }
    expect(asked()).toEqual([]);
  });
});

describe('the public report check (P-10)', () => {
  const CODE = 'a'.repeat(22);
  const ASK = `POST ${checkReport.path}`;
  const answer: AnswerOf<typeof checkReport> = {
    laboratory: 'Test Lab A',
    verified: true,
    licenceNumber: 'TST-LIC-1',
    reportNumber: 'RPT-2030-0001',
    reportDate: '2030-01-09',
    status: 'valid',
    interim: false,
  };

  it('opens without signing in, and sends the code in the body only', async () => {
    api.answer(checkReport, answer);
    open(`/r/${CODE}`);
    expect(await screen.findByText('Valid')).toBeTruthy();
    expect(screen.getByText('RPT-2030-0001')).toBeTruthy();
    expect(screen.getByText('9 Jan 2030')).toBeTruthy();
    expect(screen.getByText(/never shows patient details/)).toBeTruthy();
    expect(api.calls(ASK).map((c) => c.body)).toEqual([{ code: CODE }]);
    // It never asks who is looking.
    expect(api.calls('GET /me')).toEqual([]);
  });

  it('says when it is interim, replaced, amended or not found', async () => {
    api.answer(checkReport, { ...answer, interim: true });
    open(`/r/${CODE}`);
    expect(await screen.findByText(/The lab will issue a final report\.$/)).toBeTruthy();
    cleanup();
    api.answer(checkReport, { ...answer, interim: true, status: 'amended' });
    open(`/r/${CODE}`);
    expect(await screen.findByText(/^A newer version of this/)).toBeTruthy();
    expect(screen.getByText('Amended')).toBeTruthy();
    expect(screen.queryByText('Interim')).toBeNull();
    cleanup();
    api.answer(checkReport, { ...answer, interim: true, status: 'replaced' });
    open(`/r/${CODE}`);
    expect(await screen.findByText('Replaced')).toBeTruthy();
    expect(screen.getByText(/^A newer version of this/)).toBeTruthy();
    cleanup();
    api.on(ASK, problem('NOT_FOUND'));
    open(`/r/${CODE}`);
    expect(await screen.findByText('Not found')).toBeTruthy();
  });

  it('can be tried again after too many tries', async () => {
    api.on(ASK, { ...problem('RATE_LIMITED'), headers: { 'retry-after': '30' } });
    open(`/r/${CODE}`);
    const again = await screen.findByRole('button', { name: 'Try again' });
    api.answer(checkReport, answer);
    await user.click(again);
    expect(await screen.findByText('Valid')).toBeTruthy();
  });
});
