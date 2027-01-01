// @vitest-environment jsdom
// Patients (W-02 to W-04) and the privacy notice (W-32) against a fake API.
// REQ-PAT-01 to 06, SEC-B-06, SEC-C-51, D-30, D-47, D-87, D-105.
// Synthetic people only (D-45, D-73).
import {
  getPrivacyNotice,
  labContext,
  listUsualProviders,
  patientFormInfo,
  permissionsOf,
  USUAL_NAMES,
  type AnswerOf,
  type getPatient,
  type NoticeSections,
  type RoleKey,
  type searchPatients,
  type TENANT_STATUSES,
} from '@labflow/contracts';
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeClient } from '../src/app/client.js';
import { makeRouter } from '../src/app/router.js';
import { ageOn, changesBetween, check, dayFrom, EMPTY } from '../src/features/patients/form.js';
import { qrOf } from '../src/shared/lib/label.js';
import { setCsrfToken } from '../src/shared/lib/api.js';
import { locked } from '../src/shared/lib/session.js';
import { clearToast } from '../src/shared/ui/toast.js';
import { FakeApi, LAB_A, labA, meAs, problem, withLabs } from './fake-api.js';

type Patient = AnswerOf<typeof getPatient>;
type Row = AnswerOf<typeof searchPatients>['data'][number];

const LAB = `/labs/${LAB_A}`;
const SEARCH = `POST ${LAB}/patients/search`;
const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const row = (n: number, over: Partial<Row> = {}): Row => ({
  id: id(n),
  patientNumber: `TST-${String(n).padStart(4, '0')}`,
  fullName: `Test Patient ${String(n)}`,
  age: { value: 34, unit: 'years', estimated: false },
  sex: 'female',
  phone: '+254700000001',
  active: true,
  registeredAt: '2026-12-01T08:00:00.000Z',
  ...over,
});
const patient = (over: Partial<Patient> = {}): Patient => ({
  id: id(1),
  patientNumber: 'TST-0001',
  fullName: 'Test Patient 1',
  sex: 'female',
  dateOfBirth: '1990-05-17',
  age: { value: 36, unit: 'years', estimated: false },
  phone: '+254700000001',
  email: null,
  residence: 'Test Estate, Test Town',
  nextOfKin: { name: 'Test Kin', relation: 'sibling', phone: '+254700000002' },
  identity: { type: 'passport', number: 'TEST-1' },
  usualPayer: null,
  privacyNotice: { number: 3, givenAt: '2026-12-01T08:00:00.000Z' },
  registeredAt: '2026-12-01T08:00:00.000Z',
  registeredBy: 'Test User 2',
  deactivated: null,
  version: 4,
  ...over,
});
const sections: NoticeSections = {
  whoWeAre: 'Synthetic one',
  whatWeCollect: 'Synthetic two',
  whoSees: 'Synthetic three',
  providerLine: 'Synthetic line about results',
  howLong: 'Synthetic four',
  yourRights: 'Synthetic five',
};
const live = (number: number) => ({
  number,
  sections,
  publishedAt: '2026-12-01T08:00:00.000Z',
  publishedBy: 'Test User 2',
});

let api: FakeApi;
let user: ReturnType<typeof userEvent.setup>;

function open(path: string) {
  const client = makeClient();
  const router = makeRouter(client, createMemoryHistory({ initialEntries: [`/l/test-lab-a${path}`] })); // prettier-ignore
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { router, client };
}
function inLabAs(role: RoleKey, status: (typeof TENANT_STATUSES)[number] = 'active'): void {
  withLabs(api, labA);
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
const finds = (data: Row[], total = data.length) =>
  api.on(SEARCH, (sent) => ({
    body: { data, total, page: (sent.body as { page: number }).page },
  }));
const formInfo = (number = 3) =>
  api.answer(patientFormInfo, { nextNumber: 'TST-0002', notice: live(number) }, `${LAB}/patient-form`); // prettier-ignore
const click = (name: string | RegExp, role = 'button') =>
  user.click(screen.getByRole(role, { name }));
const type = (label: string, text: string) => user.type(screen.getByLabelText(label), text);

beforeAll(async () => {
  await Promise.all([
    import('../src/features/patients/patients-page.js'),
    import('../src/features/patients/patient-page.js'),
    import('../src/features/settings/settings-page.js'),
  ]);
});
beforeEach(() => {
  vi.stubGlobal('scrollTo', vi.fn());
  localStorage.clear();
  setCsrfToken(null);
  locked.set(false);
  api = new FakeApi();
  api.on('GET /me', { body: meAs() });
  user = userEvent.setup();
});
afterEach(() => {
  act(() => {
    clearToast();
    locked.set(false);
  });
  cleanup();
  vi.unstubAllGlobals();
});

describe('the patient form', () => {
  const good = { ...EMPTY, fullName: 'Test One', sex: 'male', born: '17/05/1990', phone: '0700 000 001', residence: 'Test Town' }; // prettier-ignore

  it('reads a day the way people type it', () => {
    expect(['17/05/1990', '17-5-1990', '17051990', '31/02/2000', '1990-05-17', ''].map(dayFrom)).toEqual(['1990-05-17', '1990-05-17', '1990-05-17', null, null, null]); // prettier-ignore
  });

  it('works out the age, in months under two years', () => {
    const today = new Date(2026, 11, 26);
    expect(ageOn('1990-12-27', today)).toMatchObject({ value: 35, unit: 'years' });
    expect(ageOn('2026-04-26', today)).toMatchObject({ value: 8, unit: 'months' });
    expect(ageOn('2027-01-01', today)).toBeNull();
  });

  it.each([
    ['fullName', { fullName: ' ' }, "Enter the patient's full name"],
    ['sex', { sex: '' }, 'Pick a sex'],
    ['born', { born: '' }, 'Enter a date of birth or tick unknown'],
    ['born', { born: '01/01/2999' }, "Date of birth can't be in the future"],
    ['age', { bornUnknown: true, age: '' }, 'Enter the age, 130 years at most'],
    ['phone', { phone: '123' }, 'Enter a phone number we can text, like 0712 345 678'],
    ['residence', { residence: '' }, 'Enter where the patient lives'],
    ['kinRelation', { kinName: 'Test Kin' }, 'Pick how they are related.'],
    ['kinName', { kinPhone: '0700 000 002', kinRelation: 'child' }, "Enter the next of kin's name"],
    ['idNumber', { idType: 'passport' }, 'Enter the ID number, or set ID type to None shown'],
  ])('says what is wrong with %s', (field, change, words) => {
    expect(check({ ...good, ...change })).toEqual({ ok: false, errors: { [field]: words } });
  });

  it('sends only what changed', () => {
    const before = check(good);
    const after = check({ ...good, phone: '+254700000001', residence: 'Another Town' });
    if (!before.ok || !after.ok) throw new Error('both are fine');
    expect(changesBetween(before.details, after.details)).toEqual({ residence: 'Another Town' });
  });
});

describe('finding patients (W-02)', () => {
  it('lists the newest, and searches once typing stops, never in the address', async () => {
    inLabAs('receptionist');
    finds([row(1), row(2, { active: false, age: { value: 8, unit: 'months', estimated: true } })], 30); // prettier-ignore
    const { router } = open('/patients');
    expect(await screen.findByRole('link', { name: 'Test Patient 1' })).toBeTruthy();
    expect(screen.getByText('~8 mo · Female')).toBeTruthy();
    expect(screen.getByText('Deactivated')).toBeTruthy();
    expect(screen.getByText('Showing 1 to 2 of 30 patients')).toBeTruthy();
    await click('Next');
    await waitFor(() => {
      expect(api.calls(SEARCH).at(-1)?.body).toMatchObject({ page: 2 });
    });
    const before = api.calls(SEARCH).length;
    await type('Search patients', 'synthetic');
    await waitFor(() => {
      expect(api.calls(SEARCH).at(-1)?.body).toEqual({ term: 'synthetic', includeDeactivated: false, page: 1 }); // prettier-ignore
    });
    // The page went back to 1 at once, then one search for the whole word.
    expect(api.calls(SEARCH).length - before).toBeLessThanOrEqual(2);
    await click('Show deactivated', 'checkbox');
    await waitFor(() => {
      expect(api.calls(SEARCH).at(-1)?.body).toMatchObject({ includeDeactivated: true });
    });
    expect(router.state.location.href).toBe('/l/test-lab-a/patients');
    expect(document.title).not.toContain('Test Patient');
  });

  it('says when there is nobody, and when nobody matches', async () => {
    inLabAs('receptionist');
    finds([]);
    open('/patients');
    expect(await screen.findByText(/^No patients yet\. Register your first/)).toBeTruthy();
    await type('Search patients', 'zz');
    expect(await screen.findByText(/^No patient matches "zz"\./)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Register a new patient' })).toBeTruthy();
  });

  it('offers registering only where it can work (D-30, D-36)', async () => {
    inLabAs('finance_officer');
    finds([row(1)]);
    open('/patients');
    await screen.findByRole('link', { name: 'Test Patient 1' });
    expect(screen.queryByRole('button', { name: 'Register patient' })).toBeNull();
    cleanup();
    inLabAs('lab_admin', 'pending_review');
    open('/patients');
    api.answer(patientFormInfo, { nextNumber: null, notice: null }, `${LAB}/patient-form`);
    await user.click(await screen.findByRole('button', { name: 'Register patient' }));
    expect(await screen.findByText(/licence is still being checked/)).toBeTruthy();
    expect(screen.queryByLabelText('Full name')).toBeNull();
  });
});

describe('registering a patient (W-03)', () => {
  const fill = async (): Promise<void> => {
    await user.type(await screen.findByLabelText('Full name'), 'Test Patient Two');
    await click('Male', 'radio');
    await type('Date of birth', '17/05/1990');
    await type('Phone', '0700 000 001');
    await type('Residence', 'Test Town');
  };
  const openForm = async () => {
    inLabAs('receptionist');
    finds([]);
    formInfo();
    api.on(`POST ${LAB}/patients/similar`, { body: { data: [] } });
    const opened = open('/patients');
    await screen.findByText(/^No patients yet/);
    const [register] = screen.getAllByRole('button', { name: 'Register patient' });
    if (register) await user.click(register);
    return opened;
  };

  it('needs the notice, then sends clean details once, under one key', async () => {
    await openForm();
    await fill();
    expect(screen.getByText('TST-0002')).toBeTruthy();
    await click('Register');
    expect(screen.getByText('Confirm the patient was given the privacy notice')).toBeTruthy();
    await click('View notice');
    expect(await screen.findByText('Synthetic line about results')).toBeTruthy();
    await user.keyboard('{Escape}');
    await user.click(screen.getByLabelText("Patient was given the lab's privacy notice"));

    api.on(`POST ${LAB}/patients`, problem('SERVICE_UNAVAILABLE'));
    await click('Register');
    await screen.findByRole('alert');
    api.on(`POST ${LAB}/patients`, { status: 201, body: { id: id(2), patientNumber: 'TST-0002' } });
    await click('Register');
    expect(await screen.findByText('Registered. The patient ID is TST-0002')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    const [a, b] = api.calls(`POST ${LAB}/patients`);
    expect(b?.body).toEqual({
      fullName: 'Test Patient Two',
      sex: 'male',
      birth: { kind: 'date', date: '1990-05-17' },
      phone: '+254700000001',
      email: null,
      residence: 'Test Town',
      nextOfKin: null,
      identity: null,
      usualPayer: null,
      privacyNotice: 3,
    });
    expect(a?.headers['idempotency-key']).toBeTruthy();
    expect(b?.headers['idempotency-key']).toBe(a?.headers['idempotency-key']);
  });

  it('asks for the notice again when a new version came out', async () => {
    await openForm();
    await fill();
    const box = () => screen.getByLabelText<HTMLInputElement>("Patient was given the lab's privacy notice"); // prettier-ignore
    await user.click(box());
    api.on(`POST ${LAB}/patients`, () => {
      formInfo(4);
      return problem('PRIVACY_NOTICE_CHANGED');
    });
    await click('Register');
    expect(await screen.findByText(/^The privacy notice was just updated/)).toBeTruthy();
    expect(await screen.findByText(/^Version 4,/)).toBeTruthy();
    expect(box().checked).toBe(false);
    expect(screen.getByLabelText<HTMLInputElement>('Full name').value).toBe('Test Patient Two');
  });

  it('warns about a patient with the same phone, and never blocks', async () => {
    const { router } = await openForm();
    api.on(`POST ${LAB}/patients/similar`, {
      body: {
        data: [
          {
            id: id(1),
            initials: 'T. P.',
            patientNumber: 'TST-0001',
            age: { value: 34, unit: 'years', estimated: true },
            sex: 'female',
            match: 'phone',
          },
        ],
      },
    });
    await user.type(await screen.findByLabelText('Phone'), '0700000001');
    expect(await screen.findByText('This phone number is already on a patient.')).toBeTruthy();
    await click('No, keep registering');
    expect(screen.queryByText('This phone number is already on a patient.')).toBeNull();
    await user.clear(screen.getByLabelText('Phone'));
    await type('Phone', '0700000009');
    api.on(`GET ${LAB}/patients/${id(1)}`, { body: patient() });
    await user.click(await screen.findByRole('button', { name: 'Open that patient, TST-0001' }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe(`/l/test-lab-a/patients/${id(1)}`);
    });
  });

  it('takes a provider who usually pays, and asks for one (REQ-PRV-02)', async () => {
    await openForm();
    await fill();
    api.answer(
      listUsualProviders,
      { data: [{ id: id(50), name: 'Test Provider 1', kind: 'insurance' }] },
      `${LAB}/patient-form/providers`,
    );
    await click('Credit', 'radio');
    await screen.findByRole('option', { name: 'Test Provider 1 · Insurance' });
    await user.click(screen.getByLabelText("Patient was given the lab's privacy notice"));
    await click('Register');
    expect(screen.getByText('Pick the provider who usually pays')).toBeTruthy();
    expect(api.calls(`POST ${LAB}/patients`)).toHaveLength(0);
    await user.selectOptions(screen.getByLabelText('Usual provider'), id(50));
    expect(screen.queryByText('Pick the provider who usually pays')).toBeNull();
    await type('Member number (optional)', 'TEST-0009');
    api.on(`POST ${LAB}/patients`, { status: 201, body: { id: id(2), patientNumber: 'TST-0002' } });
    await click('Register');
    await screen.findByText('Registered. The patient ID is TST-0002');
    expect(api.calls(`POST ${LAB}/patients`)[0]?.body).toMatchObject({
      usualPayer: { providerId: id(50), memberNumber: 'TEST-0009' },
    });
  });

  it('keeps a provider that became inactive, until another is picked', async () => {
    inLabAs('receptionist');
    const now = patient({
      usualPayer: {
        providerId: id(51),
        name: 'Test Provider 2',
        kind: 'clinic',
        active: false,
        memberNumber: 'TEST-1',
      },
    });
    api.on(`GET ${LAB}/patients/${id(1)}`, { body: now });
    api.on(`POST ${LAB}/patients/similar`, { body: { data: [] } });
    api.answer(listUsualProviders, { data: [] }, `${LAB}/patient-form/providers`);
    open(`/patients/${id(1)}`);
    expect(await screen.findByText('Credit: Test Provider 2')).toBeTruthy();
    await click(/^More/);
    await click('Edit details', 'menuitem');
    const select = await screen.findByLabelText<HTMLSelectElement>('Usual provider');
    await screen.findByRole('option', { name: 'Test Provider 2 (inactive)' });
    expect(select.value).toBe(id(51));
    await click('Cash', 'radio');
    api.on(`PATCH ${LAB}/patients/${id(1)}`, { body: patient({ version: 5 }) });
    await click('Save');
    expect(await screen.findByText('Cash patient')).toBeTruthy();
    expect(api.calls(`PATCH ${LAB}/patients/${id(1)}`)[0]?.body).toEqual({
      usualPayer: null,
      version: 4,
    });
  });

  it('asks before typed work is lost', async () => {
    await openForm();
    await user.type(await screen.findByLabelText('Full name'), 'Test');
    await user.keyboard('{Escape}');
    expect(await screen.findByText('Leave without saving?')).toBeTruthy();
    await click('Keep typing');
    expect(screen.getByLabelText<HTMLInputElement>('Full name').value).toBe('Test');
    await click('Cancel');
    await click('Leave');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('says who has to set the lab up first', async () => {
    inLabAs('receptionist');
    finds([row(1)]);
    api.answer(patientFormInfo, { nextNumber: 'TST-0001', notice: null }, `${LAB}/patient-form`);
    open('/patients');
    await user.click(await screen.findByRole('button', { name: 'Register patient' }));
    expect(await screen.findByText(/has to publish the privacy notice first/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Open Privacy notice' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Register' })).toBeNull();
    cleanup();
    inLabAs('lab_admin');
    api.answer(patientFormInfo, { nextNumber: null, notice: null }, `${LAB}/patient-form`);
    open('/patients');
    await user.click(await screen.findByRole('button', { name: 'Register patient' }));
    expect(await screen.findByRole('link', { name: 'Open Numbering' })).toBeTruthy();
  });
});

describe('one patient (W-04)', () => {
  const PATH = `${LAB}/patients/${id(1)}`;
  const openPatient = async (role: RoleKey, p = patient()) => {
    inLabAs(role);
    api.on(`GET ${PATH}`, { body: p });
    api.on(`POST ${LAB}/patients/similar`, { body: { data: [] } });
    const opened = open(`/patients/${id(1)}`);
    await screen.findByRole('heading', { level: 1, name: 'Test Patient 1' });
    return opened;
  };
  const menu = async (item: string) => {
    await click('More');
    await user.click(await screen.findByRole('menuitem', { name: item }));
  };

  it('shows the details, and a code that holds only the random id', async () => {
    await openPatient('finance_officer');
    expect(screen.getByText('17 May 1990')).toBeTruthy();
    expect(screen.getByText(/Test Kin, brother or sister/)).toBeTruthy();
    expect(screen.getByText('TEST-1')).toBeTruthy();
    expect(screen.getByRole('img', { name: 'QR code of this patient' }).innerHTML).toContain(
      qrOf(id(1)).path,
    );
    expect(document.title).toBe('Patient · Laki Health');
    await click('More');
    expect((await screen.findAllByRole('menuitem')).map((m) => m.textContent)).toEqual([
      'Download QR label',
    ]);
    // Every look is recorded, so the page asks once.
    expect(api.calls(`GET ${PATH}`)).toHaveLength(1);
  });

  it('sends only what was edited, and warns about reference ranges', async () => {
    await openPatient('receptionist');
    await menu('Edit details');
    expect(await screen.findByText(/^Privacy notice given, version 3,/)).toBeTruthy();
    await user.clear(screen.getByLabelText('Residence'));
    await type('Residence', 'Another Town');
    expect(screen.queryByText(/^Reference ranges/)).toBeNull();
    await click('Date of birth unknown', 'checkbox');
    await type('Age', '30');
    expect(screen.getByText(/^Reference ranges on new results/)).toBeTruthy();
    api.on(`PATCH ${PATH}`, { body: patient({ residence: 'Another Town', version: 5 }) });
    await click('Save');
    expect(await screen.findByText('Patient details saved')).toBeTruthy();
    expect(api.calls(`PATCH ${PATH}`)[0]?.body).toEqual({
      residence: 'Another Town',
      birth: { kind: 'age', value: 30, unit: 'years' },
      version: 4,
    });
    expect(screen.getByText('Another Town')).toBeTruthy();
  });

  it('deactivates with a reason, and only a Lab Admin brings back', async () => {
    await openPatient('receptionist');
    await menu('Deactivate patient');
    await click('Deactivate');
    expect(screen.getByText('Pick a reason', { selector: 'p' })).toBeTruthy();
    await user.selectOptions(screen.getByLabelText('Reason'), 'Other');
    await click('Deactivate');
    expect(screen.getByText('Say why, in a few words')).toBeTruthy();
    await type('Say why', 'Synthetic note');
    const gone = patient({
      deactivated: { at: '2026-12-20T08:00:00.000Z', reason: 'other', note: 'Synthetic note' },
      version: 5,
    });
    api.on(`POST ${PATH}/deactivate`, { body: gone });
    await click('Deactivate');
    expect(await screen.findByText(/^Deactivated on 20 Dec 2026: Other, Synthetic note/)).toBeTruthy(); // prettier-ignore
    expect(screen.queryByRole('button', { name: 'Bring back' })).toBeNull();
    cleanup();
    await openPatient('lab_admin', gone);
    await click('Bring back');
    api.on(`POST ${PATH}/reactivate`, { body: patient({ version: 6 }) });
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Bring back' })); // prettier-ignore
    await waitFor(() => {
      expect(screen.queryByText(/^Deactivated on/)).toBeNull();
    });
  });

  it('says so when there is no such patient', async () => {
    inLabAs('receptionist');
    api.on(`GET ${PATH}`, problem('NOT_FOUND'));
    open(`/patients/${id(1)}`);
    expect(await screen.findByText("We can't find that patient")).toBeTruthy();
  });

  it('lets go of the record when a shared computer locks, and keeps what was typed (SEC-C-51)', async () => {
    api.on('GET /me', { body: meAs('active', true) });
    const { client } = await openPatient('receptionist');
    await menu('Edit details');
    await user.clear(await screen.findByLabelText('Residence'));
    await type('Residence', 'Typed Town');
    act(() => {
      locked.set(true);
    });
    await waitFor(() => {
      expect(client.getQueryCache().findAll({ queryKey: ['lab', LAB_A, 'patients'] })).toEqual([]);
    });
    // Not hidden: gone from the page, form fields included.
    const values = [...document.querySelectorAll('input')].map((i) => i.value).join(' ');
    expect(`${document.body.innerHTML} ${values}`).not.toMatch(/Test Patient|TST-0001|70000000|TEST-1/); // prettier-ignore
    act(() => {
      locked.set(false);
    });
    expect((await screen.findByLabelText<HTMLInputElement>('Residence')).value).toBe('Typed Town');
    expect(screen.getByLabelText<HTMLInputElement>('Full name').value).toBe('Test Patient 1');
    expect(api.calls(`GET ${PATH}`)).toHaveLength(2);
  });

  it('empties the list too, and keeps the words searched for (SEC-C-51)', async () => {
    api.on('GET /me', { body: meAs('active', true) });
    inLabAs('receptionist');
    finds([row(1)]);
    open('/patients');
    await screen.findByRole('link', { name: 'Test Patient 1' });
    await type('Search patients', 'synthetic');
    act(() => {
      locked.set(true);
    });
    expect(document.body.innerHTML).not.toContain('Test Patient');
    await act(async () => {
      await Promise.resolve();
      locked.set(false);
    });
    expect(await screen.findByRole('link', { name: 'Test Patient 1' })).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>('Search patients').value).toBe('synthetic');
  });
});

describe('the privacy notice (W-32)', () => {
  const PATH = `${LAB}/settings/privacy-notice`;
  type Notice = AnswerOf<typeof getPrivacyNotice>;
  const openNotice = async (role: RoleKey, now: Notice) => {
    inLabAs(role);
    api.answer(getPrivacyNotice, now, PATH);
    open('/settings/privacy');
    await screen.findByRole('heading', { name: 'Who we are' });
  };

  it('publishes our words only after the lab says so', async () => {
    await openNotice('lab_admin', { live: null, draft: null, template: sections });
    expect(screen.getByText('Not published yet')).toBeTruthy();
    api.on(`PUT ${PATH}/draft`, { body: { live: null, draft: { sections, version: 1 }, template: sections } }); // prettier-ignore
    api.on(`POST ${PATH}/publish`, { body: { live: live(1), draft: null, template: sections } });
    await click('Publish version 1');
    expect(api.calls(`PUT ${PATH}/draft`)).toHaveLength(0);
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Publish version 1' })); // prettier-ignore
    expect(await screen.findByText('Version 1, live')).toBeTruthy();
    expect(api.calls(`POST ${PATH}/publish`)[0]?.body).toEqual({ version: 1 });
  });

  it('keeps the line about results, and makes a draft (D-87)', async () => {
    await openNotice('lab_admin', { live: live(3), draft: null, template: sections });
    expect(screen.queryByRole('button', { name: /^Publish/ })).toBeNull();
    await click('Edit Who sees your results');
    const box = screen.getByLabelText('Results go back to the provider');
    await user.clear(box);
    await click('Save draft');
    expect(screen.getByText('This line has to stay. You can use other words.')).toBeTruthy();
    expect(api.calls(`PUT ${PATH}/draft`)).toHaveLength(0);
    await user.type(box, 'Synthetic other words about results');
    // A failed save keeps the text.
    api.on(`PUT ${PATH}/draft`, problem('VERSION_CONFLICT'));
    await click('Save draft');
    await screen.findByRole('alert');
    expect((box as HTMLTextAreaElement).value).toBe('Synthetic other words about results');
    const changed = { ...sections, providerLine: 'Synthetic other words about results' };
    api.on(`PUT ${PATH}/draft`, { body: { live: live(3), draft: { sections: changed, version: 1 }, template: sections } }); // prettier-ignore
    await click('Save draft');
    expect(await screen.findByText('Draft of version 4')).toBeTruthy();
    expect(api.calls(`PUT ${PATH}/draft`)[1]?.body).toEqual({ version: 0, sections: changed });
    expect(screen.getByRole('button', { name: 'Publish version 4' })).toBeTruthy();
  });

  it('is read only for an Auditor', async () => {
    await openNotice('auditor', { live: live(3), draft: null, template: sections });
    expect(screen.queryByRole('button', { name: /^Edit/ })).toBeNull();
    await click('Preview as patient');
    expect(await screen.findByRole('dialog', { name: 'Privacy notice' })).toBeTruthy();
  });
});
