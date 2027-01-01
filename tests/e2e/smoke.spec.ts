// The Phase 0 app, in a real browser, against the production build (P0-13, D-76).
// REQ-ACC-04, 05, 06, 12, 15, 16, REQ-TEN-01, REQ-CMP-04, NFR-07.
//
// One story in order, so each step can use what the last one made. It never
// ticks "I'm not a robot": that box is for people, and has its own tests.
import { readFile } from 'node:fs/promises';
import {
  expect,
  test,
  type APIRequestContext,
  type BrowserContext,
  type Page,
} from '@playwright/test';
import { Secret, TOTP } from 'otpauth';
import { logs, MAIL } from '../prod/stack.js';
import { makeDoctor, makeWorld, type Person, type World } from './people.js';

test.describe.configure({ mode: 'serial' });

const ASKED = [
  '/context',
  '/members',
  '/settings',
  '/settings/branding',
  '/settings/numbering',
  '/settings/roles',
  '/settings/approval-policy',
  '/settings/payments',
  '/settings/privacy-notice',
  '/patient-form',
  '/providers',
  '/patient-form/providers',
  '/catalog',
  '/bookings?from=2030-01-01&to=2030-01-07',
  '/worklist?status=pending',
  '/settings/security',
  '/invitations',
];

/** Where files are kept in this stack (docker-compose.prod.yml). */
const STORAGE = 'https://objectstore:9000/';

let world: World;
let admin: BrowserContext;
let adminPage: Page;
/** What a browser would complain about: errors, and anything the CSP stopped. */
const complaints: string[] = [];

function watch(page: Page): Page {
  page.on('pageerror', (e) => complaints.push(`page error: ${e.name}`));
  page.on('console', (m) => {
    // A refused request (401, 404) is reported here too. Those are part of the story.
    if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) {
      complaints.push(m.text());
    }
  });
  page.on('request', (r) => {
    if (!/^(http:\/\/localhost:8080\/|data:|blob:)/.test(r.url()) && !r.url().startsWith(STORAGE)) {
      complaints.push(`asked another site: ${new URL(r.url()).host}`);
    }
  });
  return page;
}

/** Nothing is wider than the screen. Then back to a normal size. */
async function fitsPhones(): Promise<void> {
  for (const width of [375, 800]) {
    await adminPage.setViewportSize({ width, height: 760 });
    expect(await adminPage.evaluate<number>('document.documentElement.scrollWidth')).toBe(width);
  }
  await adminPage.setViewportSize({ width: 1280, height: 720 });
}

async function signIn(page: Page, who: Person): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(who.email);
  await page.getByLabel('Password', { exact: true }).fill(who.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

/** The newest email to this address whose words match, and the link in it. */
async function mailTo(
  request: APIRequestContext,
  address: string,
  words = /./,
): Promise<{ readonly link: string; readonly text: string }> {
  let text = '';
  const look = async (): Promise<boolean> => {
    const found = await request.get(`${MAIL}/api/v1/search?query=${encodeURIComponent(`to:${address}`)}`); // prettier-ignore
    for (const { ID } of ((await found.json()) as { messages: { ID: string }[] }).messages) {
      const one = await request.get(`${MAIL}/api/v1/message/${ID}`);
      const mail = (await one.json()) as { Text: string; HTML: string };
      expect(mail.HTML).toBe('');
      if (words.test(mail.Text)) {
        text = mail.Text;
        return true;
      }
    }
    return false;
  };
  await expect.poll(look, { timeout: 20_000 }).toBe(true);
  return { link: /http:\/\/localhost:8080\/\S+/.exec(text)?.[0] ?? '', text };
}

/** When the admin's browser asked the API for something, in the last minute. */
let asked: number[] = [];
const lastMinute = (): number[] => (asked = asked.filter((at) => at > Date.now() - 60_000));

test.beforeAll(async ({ browser }) => {
  world = makeWorld();
  admin = await browser.newContext();
  adminPage = watch(await admin.newPage());
  adminPage.on('request', (r) => {
    if (r.url().includes('/api/')) asked.push(Date.now());
  });
});
// A day's work in about a minute is more than one person may ask for (300 requests
// a minute, architecture/06). The story waits, as the limit is the real one.
test.beforeEach(async () => {
  test.setTimeout(110_000);
  await expect.poll(() => lastMinute().length, { timeout: 61_000 }).toBeLessThan(180);
});
test.afterAll(async () => {
  await admin.close();
});

test('the sign in page has our name, logo and icon (D-90)', async ({ page }) => {
  watch(page);
  await page.goto('/login');
  await expect(page).toHaveTitle('Sign in · Laki Health');
  const logo = page.getByRole('img', { name: 'Laki Health' });
  await expect(logo).toHaveJSProperty('complete', true);
  await expect(logo).not.toHaveJSProperty('naturalWidth', 0);
  const icon = await page.locator('link[rel=icon]').first().getAttribute('href');
  expect((await page.request.get(icon ?? '')).headers()['content-type']).toBe('image/x-icon');
});

test('a wrong password gets the same words as an unknown email', async ({ page }) => {
  watch(page);
  await signIn(page, { ...world.technician, password: 'not-the-password' });
  await expect(page.getByRole('alert')).toHaveText("That email and password don't match.");
  await signIn(page, { ...world.technician, email: `nobody-${world.run}@example.test` });
  await expect(page.getByRole('alert')).toHaveText("That email and password don't match.");
});

test('an admin picks a lab and must turn on two-step sign in first', async () => {
  await signIn(adminPage, world.admin);
  await expect(adminPage.getByRole('heading', { name: 'Choose where to work' })).toBeVisible();
  await expect(adminPage.getByRole('listitem')).toHaveCount(2);
  await adminPage.getByRole('link', { name: world.labA.name }).click();

  await expect(adminPage.getByRole('heading', { name: 'Turn on two-step sign in' })).toBeVisible();
  await expect(adminPage.getByAltText('QR code for your authenticator app')).toBeVisible();
  const key = await adminPage.getByText('Key', { exact: true }).locator('+ p').innerText();
  const totp = new TOTP({ secret: Secret.fromBase32(key.replace(/\s/g, '')) });
  await adminPage.getByLabel('Code').fill(totp.generate());
  await adminPage.getByRole('button', { name: 'Turn on' }).click();

  await expect(adminPage.getByRole('heading', { name: 'Save your backup codes' })).toBeVisible();
  await adminPage.getByLabel("I've saved them somewhere safe").check();
  await adminPage.getByRole('button', { name: 'Done' }).click();
  await expect(adminPage).toHaveURL(new RegExp(`/l/${world.labA.slug}/dashboard$`));
  await expect(
    adminPage.getByRole('heading', { name: /^Good (morning|afternoon|evening), / }),
  ).toBeVisible();
});

test('the session cookie is as designed (architecture/21 section 3)', async () => {
  const cookies = await admin.cookies();
  expect(cookies.map((c) => c.name)).toContain('__Host-labflow-session');
  for (const c of cookies) {
    expect(c.name).toMatch(/^__Host-/);
    expect(c).toMatchObject({ secure: true, httpOnly: true, path: '/', domain: 'localhost' });
    expect(c.sameSite).toBe(c.name === '__Host-labflow-session' ? 'Lax' : 'Strict');
  }
});

test('an invite is emailed by the worker, and its link opens', async ({ browser, request }) => {
  const invited = `invited-${world.run}@example.test`;
  // A new lab has the card as well as the menu.
  await expect(adminPage.getByRole('heading', { name: 'Get started' })).toBeVisible();
  await adminPage.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Staff' }).click(); // prettier-ignore
  await expect(adminPage.getByRole('heading', { name: 'Staff', level: 1 })).toBeVisible();
  await adminPage.getByRole('button', { name: /^Invite/ }).first().click(); // prettier-ignore
  const dialog = adminPage.getByRole('dialog');
  await dialog.getByLabel('Email').fill(invited);
  await dialog.getByRole('button', { name: 'Add role' }).click();
  await adminPage.getByRole('menuitem', { name: 'Receptionist' }).click();
  await dialog.getByRole('button', { name: 'Send 1 invite' }).click();
  await expect(adminPage.getByText('Invite sent')).toBeVisible();
  await expect(adminPage.getByText(invited)).toBeVisible();

  // API to outbox to worker to mail server, over TLS with a login.
  const { link } = await mailTo(request, invited);
  expect(link).toContain('#');

  const other = await browser.newContext();
  const page = watch(await other.newPage());
  await page.goto(link);
  await expect(page.getByRole('heading', { name: `Join ${world.labA.name}` })).toBeVisible();
  await expect(page.getByLabel('Email')).toHaveValue(invited);
  // The secret part leaves the address bar at once.
  expect(new URL(page.url()).hash).toBe('');
  await other.close();
});

test('the admin sets how patients pay and when screens lock', async ({ request }) => {
  await adminPage.getByRole('link', { name: 'Lab settings' }).click();
  await adminPage.getByRole('link', { name: 'Payments' }).click();
  await adminPage.getByLabel('Till number').check();
  await adminPage.getByRole('textbox', { name: 'Till number' }).fill('00000');
  await expect(adminPage.getByText('M-Pesa, Buy Goods. Till number 00000.')).toBeVisible();
  await adminPage.getByRole('button', { name: 'Save' }).click();
  await expect(adminPage.getByText(/^Last changed .* by Test Admin$/)).toBeVisible();
  await mailTo(request, world.admin.email, /Test Admin changed how patients pay Test Lab A/);
  // The bell tells every Lab Admin too (REQ-CMP-12).
  await adminPage.getByRole('button', { name: /^Notifications/ }).click();
  const bell = adminPage.getByRole('dialog', { name: 'Notifications' });
  await expect(bell.getByText('Payment details were changed by Test Admin')).toBeVisible();
  await bell.getByRole('button', { name: 'Mark all as read' }).click();
  await expect(bell.getByRole('button', { name: 'Unread (0)' })).toBeVisible();
  await adminPage.keyboard.press('Escape');
  await expect(adminPage.getByRole('button', { name: 'Notifications', exact: true })).toBeFocused();

  await adminPage.getByRole('link', { name: 'Security', exact: true }).click();
  await expect(adminPage.getByText(/^1 of 2 staff hasn't set up/)).toBeVisible();
  await adminPage.getByLabel('Lock after inactivity').selectOption('10 minutes');
  await adminPage.getByRole('button', { name: 'Save' }).click();
  await expect(adminPage.getByText(/^Last changed .* by Test Admin$/)).toBeVisible();
  const me = await adminPage.request.get('/api/v1/me');
  expect(await me.json()).toMatchObject({ session: { idleMinutes: 10 } });
  for (const width of [375, 800]) {
    await adminPage.setViewportSize({ width, height: 760 });
    expect(await adminPage.evaluate<number>('document.documentElement.scrollWidth')).toBe(width);
  }
  await adminPage.setViewportSize({ width: 1280, height: 720 });
});

test('the admin chooses the patient ID prefix', async () => {
  // Every run needs its own, because no two labs share one.
  const prefix = world.run.slice(0, 5).replace(/\d/g, (d) => 'KLMNPQRSTU'[Number(d)] ?? 'K');
  await adminPage.getByRole('link', { name: 'Numbering' }).click();
  await adminPage.getByLabel('Patient ID prefix').fill(prefix);
  await adminPage.getByRole('button', { name: 'Save' }).click();
  await expect(adminPage.getByText(/^Last changed .* by Test Admin$/)).toBeVisible();
  await expect(adminPage.getByLabel('Next patient ID')).toHaveValue(`${prefix.toUpperCase()}-0001`);
  await expect(adminPage.getByLabel('Next invoice', { exact: true })).toHaveValue(
    /^INV-\d{4}-0001$/,
  );
});

test('the admin gives a role the name their lab uses', async () => {
  await adminPage.getByRole('link', { name: 'Roles', exact: true }).click();
  await adminPage.getByLabel('Name for Doctor').fill('Test Reader');
  await adminPage.getByRole('button', { name: 'Save' }).click();
  await expect(adminPage.getByText(/^Last changed .* by Test Admin$/)).toBeVisible();
  for (const width of [375, 800]) {
    await adminPage.setViewportSize({ width, height: 760 });
    expect(await adminPage.evaluate<number>('document.documentElement.scrollWidth')).toBe(width);
  }
  await adminPage.setViewportSize({ width: 1280, height: 720 });
});

test('the admin gives a Lab Manager one extra permission, never a technician', async () => {
  await adminPage.getByRole('link', { name: 'Staff' }).click();
  await adminPage.getByRole('button', { name: `Manage ${world.technician.fullName}` }).click();
  await adminPage.getByRole('button', { name: 'Change roles' }).click();
  // D-109: prices are money, so a technician is not offered them.
  await expect(adminPage.getByText('Nothing can be added to these roles.')).toBeVisible();
  await adminPage.getByRole('checkbox', { name: 'Lab Manager' }).check();
  await adminPage.getByRole('checkbox', { name: 'Lab Technician' }).uncheck();
  await adminPage.getByRole('checkbox', { name: 'Edit catalogue prices' }).check();
  await adminPage.getByLabel(/^Last day for/).fill('2099-01-31');
  await adminPage.getByLabel('Reason for the change').fill('Synthetic reason');
  await adminPage.getByRole('button', { name: 'Save roles' }).click();
  await expect(adminPage.getByText('Edit catalogue prices until 31 Jan 2099')).toBeVisible();
  // Back to a technician, which ends it.
  await adminPage.getByRole('button', { name: 'Change roles' }).click();
  await adminPage.getByRole('checkbox', { name: 'Lab Technician' }).check();
  await adminPage.getByRole('checkbox', { name: 'Lab Manager' }).uncheck();
  await expect(adminPage.getByText(/^Edit catalogue prices ends when you save/)).toBeVisible();
  await adminPage.getByRole('button', { name: 'Save roles' }).click();
  // The lab's only approver was the Lab Manager.
  await adminPage.getByRole('button', { name: 'Continue anyway' }).click();
  await expect(adminPage.getByRole('button', { name: 'Change roles' })).toBeVisible();
  await expect(adminPage.getByText('Edit catalogue prices until 31 Jan 2099')).toHaveCount(0);
  await adminPage.keyboard.press('Escape');
  await adminPage.getByRole('link', { name: 'Lab settings' }).click();
});

test('the admin puts a logo and a footer on the papers', async () => {
  await adminPage.getByRole('link', { name: 'Branding' }).click();
  // A picture of the page itself: wide enough, and nobody's logo (D-73).
  const buffer = await adminPage.screenshot({ clip: { x: 0, y: 0, width: 900, height: 200 } });
  await adminPage
    .getByLabel('Logo file')
    .setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer });
  await adminPage.getByLabel('Report footer').fill('Synthetic footer');
  const paper = adminPage.getByRole('figure', { name: 'Report' });
  await expect(paper.getByText('Synthetic footer')).toBeVisible();
  await adminPage.getByRole('button', { name: 'Save' }).click();
  await expect(adminPage.getByText(/^Last changed .* by Test Admin$/)).toBeVisible();
  // The one from the server now, cleaned and inside the answer.
  const logo = paper.getByRole('img');
  await expect(logo).toHaveJSProperty('naturalWidth', 600);
  for (const width of [375, 800]) {
    await adminPage.setViewportSize({ width, height: 760 });
    expect(await adminPage.evaluate<number>('document.documentElement.scrollWidth')).toBe(width);
    // The whole sheet of paper fits.
    const box = await paper.boundingBox();
    expect((box?.x ?? width) + (box?.width ?? 0)).toBeLessThanOrEqual(width - 16);
  }
  await adminPage.setViewportSize({ width: 1280, height: 720 });
});

test('the admin publishes the privacy notice', async () => {
  await adminPage.getByRole('link', { name: 'Privacy notice' }).click();
  await expect(adminPage.getByText('Not published yet')).toBeVisible();
  await adminPage.getByRole('button', { name: 'Edit How long we keep it' }).click();
  await adminPage.getByLabel('Text', { exact: true }).fill('Synthetic words');
  await adminPage.getByRole('button', { name: 'Save draft' }).click();
  await expect(adminPage.getByText('Draft of version 1')).toBeVisible();
  await adminPage.getByRole('button', { name: 'Publish version 1' }).click();
  await adminPage
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Publish version 1' })
    .click();
  await expect(adminPage.getByText('Version 1, live')).toBeVisible();
  await fitsPhones();
});

test('the admin registers a patient, finds them and prints a label', async () => {
  await adminPage.getByRole('link', { name: 'Patients' }).click();
  await expect(adminPage.getByText(/^No patients yet/)).toBeVisible();
  await adminPage.getByRole('button', { name: 'Register patient' }).first().click();
  const form = adminPage.getByRole('dialog', { name: 'Register patient' });
  await form.getByLabel('Full name').fill('Test Patient');
  await form.getByLabel('Other', { exact: true }).check();
  await form.getByLabel('Date of birth unknown').check();
  await form.getByLabel('Age', { exact: true }).fill('34');
  await form.getByLabel('Phone', { exact: true }).fill('0700 000 001');
  await form.getByLabel('Residence').fill('Test Town');
  await form.getByLabel(/^Patient was given/).check();
  await form.getByRole('button', { name: 'Register' }).click();
  await expect(adminPage.getByText(/^Registered\. The patient ID is [A-Z]+-0001$/)).toBeVisible();

  await adminPage.getByLabel('Search patients').fill('0700000001');
  const found = adminPage.getByRole('link', { name: 'Test Patient', exact: true });
  await expect(found).toBeVisible();
  // SEC-B-06: what was searched for is not in the address.
  expect(adminPage.url()).toMatch(/\/patients$/);
  await fitsPhones();
  await found.click();
  await expect(adminPage.getByRole('heading', { level: 1, name: 'Test Patient' })).toBeVisible();
  await expect(adminPage.getByText('~34 y · Other')).toBeVisible();
  const saving = adminPage.waitForEvent('download');
  await adminPage.getByRole('button', { name: 'Download label' }).click();
  expect((await saving).suggestedFilename()).toMatch(/^[A-Z]+-0001-label\.png$/);
  await fitsPhones();
  await adminPage.getByRole('link', { name: 'Lab settings' }).click();
});

test('the admin adds a provider, and picks it as who usually pays for a patient', async () => {
  await adminPage.getByRole('link', { name: 'Providers' }).click();
  await adminPage.getByRole('button', { name: 'Add provider' }).click();
  const sheet = adminPage.getByRole('dialog', { name: 'Add provider' });
  await sheet.getByLabel('Name', { exact: true }).fill('Test Provider 1');
  await sheet.getByLabel('Insurance').check();
  await sheet.getByLabel(/^Billing email/).fill('billing1@example.test');
  await sheet.getByRole('button', { name: 'Add provider' }).click();
  await expect(adminPage.getByText('Showing 1 of 1 provider')).toBeVisible();
  await fitsPhones();
  await adminPage.getByRole('link', { name: 'Test Provider 1' }).click();
  await expect(adminPage.getByText('Statements to billing1@example.test')).toBeVisible();
  await fitsPhones();
  await adminPage.getByRole('button', { name: 'Edit provider' }).click();
  const edit = adminPage.getByRole('dialog', { name: 'Edit provider' });
  await edit.getByLabel(/^Billing email/).fill('billing2@example.test');
  await edit.getByRole('button', { name: 'Save' }).click();
  await expect(adminPage.getByText('Statements to billing2@example.test')).toBeVisible();

  await adminPage.getByRole('link', { name: 'Patients' }).click();
  await adminPage.getByRole('link', { name: 'Test Patient', exact: true }).click();
  await adminPage.getByRole('button', { name: 'More' }).click();
  await adminPage.getByRole('menuitem', { name: 'Edit details' }).click();
  const form = adminPage.getByRole('dialog', { name: 'Edit patient' });
  await form.getByLabel('Credit').check();
  await form.getByLabel('Usual provider').selectOption({ label: 'Test Provider 1 · Insurance' });
  await form.getByLabel(/^Member number/).fill('TEST-0001');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(adminPage.getByText('Credit: Test Provider 1')).toBeVisible();
  await fitsPhones();
});

test('a new billing address is emailed to the admin', async ({ request }) => {
  await mailTo(request, world.admin.email, /Test Admin changed where Test Lab A/);
});

test('the admin sets up the catalogue: categories, a test and a package', async () => {
  await adminPage.getByRole('link', { name: 'Catalogue' }).click();
  await adminPage.getByRole('link', { name: 'Add categories' }).click();
  const naming = adminPage.getByRole('dialog');
  for (const name of ['Synthetic A', 'Synthetic B', 'Synthetic C']) {
    await adminPage.getByRole('button', { name: 'Add category' }).click();
    await naming.getByLabel('Name').fill(name);
    await naming.getByRole('button', { name: 'Add' }).click();
    await expect(naming).toHaveCount(0);
  }
  await adminPage.getByRole('button', { name: 'Add subcategory to Synthetic A' }).click();
  await naming.getByLabel('Name').fill('Synthetic sub');
  await naming.getByRole('button', { name: 'Add' }).click();
  await expect(naming).toHaveCount(0);

  // With the keyboard, then with the mouse. Both are still there after a reload.
  const order = async () => {
    const all = await adminPage.getByText(/^Synthetic [ABC]$/).allTextContents();
    return all.map((name) => name.at(-1)).join('');
  };
  await adminPage.getByRole('button', { name: 'Move Synthetic C' }).press('Space');
  await adminPage.keyboard.press('ArrowUp');
  await adminPage.keyboard.press('Space');
  await expect(adminPage.getByText('Order saved')).toBeAttached();
  expect(await order()).toBe('ACB');
  const saved = adminPage.waitForResponse((r) => r.url().endsWith('/catalog/order'));
  await adminPage
    .getByRole('button', { name: 'Move Synthetic B' })
    .dragTo(adminPage.getByText('Synthetic A', { exact: true }));
  expect((await saved).status()).toBe(200);
  await adminPage.reload();
  await expect.poll(order).toBe('BAC');
  await fitsPhones();

  await adminPage.getByRole('link', { name: 'Back to catalogue' }).click();
  await adminPage.getByRole('button', { name: 'Add test' }).click();
  const editor = adminPage.getByRole('dialog', { name: 'Add test' });
  await editor.getByLabel('Code').fill('TST-1');
  await editor.getByLabel('Name').fill('Synthetic test');
  await editor.getByLabel('Category', { exact: true }).selectOption('Synthetic A');
  await editor.getByLabel('Price (KES)').fill('1,500');
  await editor.getByRole('button', { name: 'Add range' }).click();
  await editor.getByLabel('Low', { exact: true }).fill('4.0');
  await editor.getByLabel('High', { exact: true }).fill('11.0');
  await editor.getByRole('button', { name: 'Save test' }).click();
  await expect(adminPage.getByText('KES 1,500')).toBeVisible();

  await adminPage.getByRole('button', { name: 'Add test' }).click();
  await editor.getByLabel('Code').fill('PKG-1');
  await editor.getByLabel('Name').fill('Synthetic package');
  await editor.getByLabel('Category', { exact: true }).selectOption('Synthetic B');
  await editor.getByLabel('Result type').selectOption('Package of tests');
  await editor.getByLabel('Add a test').fill('tst');
  await editor.getByRole('button', { name: 'Add TST-1 Synthetic test' }).click();
  await editor.getByRole('button', { name: 'Save package' }).click();
  await expect(adminPage.getByText('Package of 1')).toBeVisible();
  await fitsPhones();

  // With room, the test opens beside the list.
  await adminPage.setViewportSize({ width: 1440, height: 900 });
  await adminPage.getByRole('button', { name: 'Synthetic test' }).click();
  const panel = adminPage.getByRole('region', { name: 'Synthetic test' });
  await expect(panel.getByText(/^Changed .* by Test Admin$/)).toBeVisible();
  expect(await adminPage.evaluate<number>('document.documentElement.scrollWidth')).toBe(1440);
  await panel.getByRole('button', { name: 'Close' }).click();
  await adminPage.setViewportSize({ width: 1280, height: 720 });
  await adminPage.getByRole('link', { name: 'Lab settings' }).click();
});

test('the admin imports tests from a CSV file, all or none', async () => {
  await adminPage.getByRole('link', { name: 'Catalogue' }).click();
  await adminPage.getByRole('button', { name: 'Import CSV' }).click();
  const sheet = adminPage.getByRole('dialog', { name: 'Import CSV' });
  const [download] = await Promise.all([
    adminPage.waitForEvent('download'),
    sheet.getByRole('link', { name: 'Download the template' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('tests-template.csv');
  const head = (await readFile(await download.path(), 'utf8')).split('\r\n')[0] ?? '';
  expect(head).toMatch(/^code,name,category,/);

  const choose = (...lines: string[]) =>
    sheet.getByLabel('CSV file').setInputFiles({
      name: 'synthetic.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from([head, ...lines].join('\r\n')),
    });
  const good = 'CSV-1,Synthetic import,Synthetic A,Synthetic sub,250,text,,Urine,24,"One, two"';
  await choose(good, 'CSV-2,=1+1,Synthetic A,,lots,text,,,,');
  await sheet.getByRole('button', { name: 'Check file' }).click();
  await expect(sheet.getByText(/^Fix the row with errors/)).toBeVisible();
  await expect(sheet.getByText("Cells can't start with =, +, - or @")).toBeVisible();
  // Not on phones (D-36). On a tablet it is a dialog, and the page doesn't scroll sideways.
  await adminPage.setViewportSize({ width: 800, height: 760 });
  expect(await adminPage.evaluate<number>('document.documentElement.scrollWidth')).toBe(800);
  await adminPage.setViewportSize({ width: 1280, height: 720 });
  await sheet.getByRole('button', { name: 'Choose another file' }).click();
  await choose(good);
  await sheet.getByRole('button', { name: 'Check file' }).click();
  await sheet.getByRole('button', { name: 'Import 1 test' }).click();
  await expect(sheet.getByText('1 test added, 0 updated.')).toBeVisible();
  await sheet.getByRole('button', { name: 'See them' }).click();
  await expect(adminPage.getByText('Showing 1 of 1 test')).toBeVisible();
  await expect(adminPage.getByText('KES 250')).toBeVisible();
  await adminPage.getByRole('button', { name: 'Show all tests' }).click();
});

test('the admin can ask for the pages another lab is refused below', async () => {
  for (const path of ASKED) {
    const r = await adminPage.request.get(`/api/v1/labs/${world.labA.id}${path}`);
    expect(r.status(), path).toBe(200);
  }
});

test('the admin books a visit, moves it and marks the patient as arrived', async () => {
  await adminPage.getByRole('link', { name: 'Patients' }).click();
  await adminPage.getByRole('link', { name: 'Test Patient', exact: true }).click();
  await adminPage.getByRole('link', { name: 'Book a visit' }).click();
  const form = adminPage.getByRole('form', { name: 'New booking' });
  await expect(form.getByText('Test Patient')).toBeVisible();
  expect(adminPage.url()).toMatch(/\/bookings\?patient=[0-9a-f-]{36}$/);
  await form.getByLabel('Date').fill('2000-01-03');
  await form.getByLabel('Time').fill('09:30');
  await form.getByRole('button', { name: 'Save booking' }).click();
  await expect(form.getByText('Pick a time from now on.')).toBeVisible();
  await form.getByLabel('Date').fill('2099-01-05');
  await form.getByLabel('Add a test').fill('synthetic test');
  await form.getByRole('button', { name: 'Add TST-1 Synthetic test' }).click();
  await expect(form.getByText(/^Estimated KES 1,500\./)).toBeVisible();
  await form.getByLabel('Notes').fill('Synthetic note');
  await form.getByRole('button', { name: 'Save booking' }).click();
  await expect(adminPage.getByRole('heading', { name: 'Mon 5 Jan 2099' })).toBeVisible();
  const day = adminPage.getByRole('region', { name: 'Bookings of the day' });
  await expect(day.getByText('09:30')).toBeVisible();
  await fitsPhones();

  await day.getByRole('button', { name: /^More for Test Patient/ }).click();
  await adminPage.getByRole('menuitem', { name: 'Change' }).click();
  const change = adminPage.getByRole('form', { name: 'Change booking' });
  await change.getByLabel('Time').fill('10:15');
  await change.getByRole('button', { name: 'Save changes' }).click();
  await expect(day.getByText('10:15')).toBeVisible();
  await adminPage.getByRole('button', { name: 'Week' }).click();
  const monday = adminPage.getByRole('button', { name: /^Mon 5 Jan/ });
  await expect(monday).toContainText('10:15');
  // The whole week, without scrolling.
  await expect(adminPage.getByRole('button', { name: /^Sun 11 Jan/ })).toBeInViewport({ ratio: 1 });
  await fitsPhones();
  await monday.click();
  await day.getByRole('button', { name: 'Mark as arrived' }).click();
  // Not today's booking, so it asks first (W-05).
  const asks = adminPage.getByRole('alertdialog', {
    name: 'This booking is for Mon 5 Jan 2099.',
  });
  await expect(asks.getByText('Mark Test Patient as arrived today?')).toBeVisible();
  await fitsPhones();
  await asks.getByRole('button', { name: 'Mark as arrived' }).click();
  // Straight on to their visit, with the booked test in the cart (REQ-PAT-08).
  await expect(adminPage.getByText('Visit opened from booking at 10:15')).toBeVisible();
  expect(adminPage.url()).toMatch(/\/patients\/[0-9a-f-]{36}\/order\?booking=[0-9a-f-]{36}$/);
  await expect(adminPage.getByText('1 item · 1 bench test')).toBeVisible();
});

test('the admin orders the booked test, billed to who usually pays', async () => {
  // As the patient usually pays (REQ-PRV-02).
  const billTo = adminPage.getByLabel('Bill to');
  await expect(billTo.locator('option:checked')).toHaveText(
    'Test Provider 1 · Insurance · pays in 30 days',
  );
  await expect(adminPage.getByLabel('Member number')).toHaveValue('TEST-0001');
  const cart = adminPage.getByRole('region', { name: 'Cart' });
  await expect(cart.getByText('Credit: billed to Test Provider 1')).toBeVisible();

  // One already in the cart can't go in twice. A package without a price can't go in.
  await expect(adminPage.getByRole('button', { name: 'Added Synthetic test' })).toBeDisabled();
  await expect(
    adminPage.getByRole('button', { name: 'No price for Synthetic package' }),
  ).toBeDisabled();

  await cart.getByRole('button', { name: 'Confirm order' }).click();
  await expect(adminPage.getByText('Say who asked for the tests, or tick Self.')).toBeVisible();
  await expect(cart.getByText('Choose a specimen.')).toBeVisible();
  await expect(adminPage.getByLabel('Referred by')).toBeFocused();
  await adminPage.getByLabel('Referred by').fill('test prov');
  await adminPage.getByRole('button', { name: 'Pick Test Provider 1' }).click();
  await adminPage.getByLabel("Don't share results with Test Provider 1").check();
  await cart.getByLabel('Specimen for Synthetic test').selectOption({ index: 1 });
  // As big as a phone makes them: several MB, so the browser has to make it smaller (D-105).
  const drawn = await adminPage.evaluate<string>(`(async () => {
    const canvas = new OffscreenCanvas(4000, 3000);
    const pen = canvas.getContext('2d');
    pen.fillStyle = '#ffffff';
    pen.fillRect(0, 0, 4000, 3000);
    for (let i = 0; i < 60000; i += 1) {
      pen.fillStyle = 'hsl(' + (i * 47) % 360 + ' 50% 50%)';
      pen.fillRect((i * 7919) % 4000, 200 + ((i * 104729) % 2600), 9, 5);
    }
    const file = await canvas.convertToBlob({ type: 'image/jpeg', quality: 1 });
    return new Promise((done) => {
      const reader = new FileReader();
      reader.onload = () => done(reader.result.split(',')[1]);
      reader.readAsDataURL(file);
    });
  })()`);
  const buffer = Buffer.from(drawn, 'base64');
  expect(buffer.length).toBeGreaterThan(2_000_000);
  await adminPage
    .getByLabel('Photo of the request form')
    .setInputFiles({ name: 'form.jpg', mimeType: 'image/jpeg', buffer });
  await expect(adminPage.getByText('form.jpg')).toBeVisible();

  // Three layouts: a note for phones, the cart below, the cart beside.
  await adminPage.setViewportSize({ width: 375, height: 760 });
  await expect(adminPage.getByText(/^Ordering tests needs a bigger screen/)).toBeVisible();
  await fitsPhones();
  await adminPage.setViewportSize({ width: 1440, height: 900 });
  expect(await adminPage.evaluate<number>('document.documentElement.scrollWidth')).toBe(1440);
  await adminPage.setViewportSize({ width: 1280, height: 720 });
  // What was typed is still there after the turn.
  await expect(cart.getByText('1 item · 1 bench test')).toBeVisible();

  await cart.getByRole('button', { name: 'Confirm order' }).click();
  await expect(adminPage.getByRole('heading', { name: 'Order confirmed' })).toBeVisible();
  expect(adminPage.url()).toMatch(/\/visits\/[0-9a-f-]{36}$/);
  await expect(adminPage.getByText('Billed to Test Provider 1')).toBeVisible();
  await expect(adminPage.getByText('Pending')).toBeVisible();
  await expect(
    adminPage.getByText('The patient asked not to share results with Test Provider 1.'),
  ).toBeVisible();
  await fitsPhones();
  const saving = adminPage.waitForEvent('download');
  await adminPage.getByRole('button', { name: 'Download tube labels' }).click();
  expect((await saving).suggestedFilename()).toMatch(/^[A-Z]+-0001-label\.png$/);

  // It went with the order, and comes back as the picture service made it.
  const form = adminPage.getByAltText('The paper request');
  await adminPage.getByRole('button', { name: 'View request form' }).click();
  await expect(form).toHaveJSProperty('naturalWidth', 2000);
  await fitsPhones();
  await adminPage.getByRole('button', { name: 'Zoom in' }).click();
  expect((await form.boundingBox())?.width).toBe(2000);
  await fitsPhones();
  await adminPage.getByRole('button', { name: 'Close' }).click();
  await expect(form).toHaveCount(0);

  // One of another patient's is erased for good, and the visit says so (D-116).
  await adminPage.getByRole('button', { name: 'Wrong patient? Erase photo' }).click();
  const erasing = adminPage.getByRole('dialog', { name: 'Erase this photo for good?' });
  await erasing.getByLabel('Why?').fill('Synthetic misfiled form');
  await erasing.getByRole('button', { name: 'Erase photo' }).click();
  await expect(
    adminPage.getByText(/^Photo erased .* by Test Admin: Synthetic misfiled form$/),
  ).toBeVisible();
  await expect(adminPage.getByRole('button', { name: 'View request form' })).toHaveCount(0);
  await expect(adminPage.getByRole('button', { name: 'Attach photo' })).toBeVisible();
  await fitsPhones();

  await adminPage.getByRole('button', { name: 'Cancel Synthetic test' }).click();
  const why = adminPage.getByRole('dialog', { name: 'Cancel Synthetic test?' });
  await expect(why.getByText(/so the invoice is cancelled too/)).toBeVisible();
  await why.getByLabel('Reason').fill('Synthetic reason');
  await why.getByRole('button', { name: 'Cancel order' }).click();
  await expect(adminPage.getByText(/by Test Admin: Synthetic reason$/)).toBeVisible();
  await expect(adminPage.getByText('0 tests')).toBeVisible();
  await fitsPhones();

  await adminPage.getByRole('link', { name: 'Back to patient' }).click();
  await expect(adminPage.getByText(/^VIS-\d{4}-0001$/)).toBeVisible();
  await expect(adminPage.getByText('5 Jan 2099, 10:15')).toBeVisible();
  await fitsPhones();
});

test('the bench enters results with the keyboard, and keeps every version', async () => {
  // Another visit, with a number and a text.
  await adminPage.getByRole('link', { name: 'Order tests' }).first().click();
  await adminPage.getByRole('button', { name: 'Add Synthetic test' }).click();
  await adminPage.getByRole('button', { name: 'Add Synthetic import' }).click();
  await adminPage.getByLabel('Self').check();
  // Paid at the desk this time. The invoice test below needs that.
  await adminPage.getByRole('radio', { name: 'Cash' }).check();
  const cart = adminPage.getByRole('region', { name: 'Cart' });
  await cart.getByLabel('Specimen for Synthetic test').selectOption({ index: 1 });
  await cart.getByRole('button', { name: 'Confirm order' }).click();
  await expect(adminPage.getByRole('heading', { name: 'Order confirmed' })).toBeVisible();

  await adminPage.getByRole('link', { name: 'Workbench' }).click();
  await expect(adminPage.getByRole('button', { name: 'Pending · 1' })).toBeVisible();
  const card = adminPage.getByRole('listitem', { name: /^Test Patient, VIS-/ });
  await expect(card.getByText('0 of 2 entered')).toBeVisible();
  await fitsPhones();
  await adminPage.setViewportSize({ width: 375, height: 760 });
  await expect(card.getByRole('button', { name: /^Enter results/ })).toHaveCount(0);
  await adminPage.setViewportSize({ width: 1280, height: 720 });

  await card.getByRole('button', { name: /^Enter results/ }).click();
  const entry = adminPage.getByRole('dialog');
  const heading = entry.getByRole('heading', { level: 3 });
  await expect(heading).toHaveText('Synthetic test');
  await expect(entry.getByText('4.0 to 11.0')).toBeVisible();
  await expect(entry.getByLabel('Result', { exact: true })).toBeFocused();
  await adminPage.keyboard.type('12.5');
  await expect(entry.getByText('H · High')).toBeVisible();
  await fitsPhones();
  await adminPage.keyboard.press('Enter');
  await expect(heading).toHaveText('Synthetic import');
  await expect(entry.getByLabel('Result', { exact: true })).toBeFocused();
  await adminPage.keyboard.type('<b>Synthetic words</b>');
  await adminPage.keyboard.press('Control+Enter');
  await expect(entry.getByText('All results entered.')).toBeVisible();
  // Changed before approval: a new version (REQ-LAB-06).
  await entry.getByRole('button', { name: /^Synthetic test/ }).click();
  await entry.getByLabel('Result', { exact: true }).fill('5.0');
  await adminPage.keyboard.press('Enter');
  await expect(entry.getByText('Edited')).toBeVisible();
  await adminPage.keyboard.press('Enter');
  await expect(entry).toHaveCount(0);

  await expect(adminPage.getByText(/^Nothing waiting/)).toBeVisible();
  await adminPage.getByRole('button', { name: 'Completed', exact: true }).click();
  await expect(card.getByText('2 of 2 entered')).toBeVisible();
  await card.getByRole('button', { name: /^More for/ }).click();
  await adminPage.getByRole('menuitem', { name: 'View history' }).click();
  await expect(entry.getByText('12.5')).toBeVisible();
  await expect(entry.getByText('5.0', { exact: true })).toBeVisible();
  await fitsPhones();
  await entry.getByLabel('Test').selectOption('Synthetic import');
  // As typed, never as HTML (REQ-LAB-12).
  await expect(entry.getByText('<b>Synthetic words</b>')).toBeVisible();
  await entry.getByRole('button', { name: 'Close' }).click();
  await fitsPhones();
});

test('a Doctor sends a result back, and approves it once it is entered again', async () => {
  await adminPage.getByRole('link', { name: 'Lab settings' }).click();
  await adminPage.getByRole('link', { name: 'Result approval' }).click();
  await expect(adminPage.getByRole('radio', { name: 'One approval' })).toBeChecked();
  await adminPage.getByLabel('Amendment window (days)').fill('14');
  await adminPage.getByRole('button', { name: 'Save change' }).click();
  await expect(adminPage.getByText(/^Last changed .* by Test Admin$/)).toBeVisible();
  await fitsPhones();
  // A Lab Admin alone has nothing to approve (REQ-ACC-03).
  await expect(adminPage.getByRole('link', { name: 'Approvals' })).toHaveCount(0);

  makeDoctor(world);
  await adminPage.reload();
  await adminPage.getByRole('link', { name: 'Approvals' }).click();
  const visit = adminPage.getByRole('listitem', { name: /^Test Patient, VIS-/ });
  await visit.getByRole('button', { name: /^Test Patient/ }).click();
  const approve = visit.getByRole('button', { name: 'Approve visit (2 results)' });
  await expect(approve).toBeDisabled();
  await visit.getByRole('link', { name: /^Add your signature/ }).click();
  // A picture of a heading, not anyone's signature (D-45).
  const ink = await adminPage.getByRole('heading', { name: 'Your account' }).screenshot();
  await adminPage
    .getByLabel(`Signature picture for ${world.labA.name}`)
    .setInputFiles({ name: 'line.png', mimeType: 'image/png', buffer: ink });
  await expect(adminPage.getByText('In use')).toBeVisible();

  await adminPage.goto(`/l/${world.labA.slug}/approvals`);
  await visit.getByRole('button', { name: /^Test Patient/ }).click();
  await expect(approve).toBeEnabled();
  await fitsPhones();
  await visit.getByRole('button', { name: 'Send back for correction' }).click();
  const dialog = adminPage.getByRole('dialog', { name: 'Send back for correction' });
  await dialog.getByRole('checkbox', { name: 'Synthetic test' }).check();
  await dialog.getByLabel('Note for the Technician').fill('Synthetic comment');
  await fitsPhones();
  await dialog.getByRole('button', { name: 'Send back', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(visit.getByText('1 test not entered yet', { exact: true })).toBeVisible();

  // Whoever entered it hears about it, on a phone as well.
  await adminPage.setViewportSize({ width: 375, height: 760 });
  await adminPage.getByRole('button', { name: /^Notifications/ }).click();
  const bell = adminPage.getByRole('dialog', { name: 'Notifications' });
  await expect(bell.getByText('1 result was sent back for correction')).toBeVisible();
  await expect(bell).not.toContainText('Test Patient');
  await bell.getByRole('link', { name: 'Open Returned' }).click();
  await expect(bell).toHaveCount(0);
  await adminPage.setViewportSize({ width: 1280, height: 720 });
  await expect(adminPage.getByRole('button', { name: 'Returned · 1' })).toBeVisible();
  await expect(adminPage.getByText('“Synthetic comment”')).toBeVisible();
  await fitsPhones();
  await adminPage.getByRole('button', { name: /^Re-enter results/ }).click();
  const entry = adminPage.getByRole('dialog');
  await expect(entry.getByText('Synthetic comment')).toBeVisible();
  // It was right after all: the same value is a new version.
  await entry.getByLabel('Result', { exact: true }).press('Enter');
  await expect(entry.getByText(/^They're waiting for approval/)).toBeVisible();
  await adminPage.keyboard.press('Enter');
  await expect(adminPage.getByText('Nothing was sent back.')).toBeVisible();

  await adminPage.getByRole('link', { name: 'Approvals' }).click();
  await visit.getByRole('button', { name: /^Test Patient/ }).click();
  await approve.click();
  await expect(adminPage.getByText('Approved. Results released.')).toBeVisible();
  await expect(adminPage.getByText('Nothing waiting for approval.')).toBeVisible();
  await adminPage.getByRole('button', { name: 'Approved today · 1' }).click();
  await visit.getByRole('button', { name: /^Test Patient/ }).click();
  await expect(visit.getByText(/^Approved .* by Test Admin$/)).toBeVisible();
  await fitsPhones();

  // Released: nobody changes it at the bench.
  await adminPage.getByRole('link', { name: 'Workbench' }).click();
  await adminPage.getByRole('button', { name: 'All', exact: true }).click();
  await expect(adminPage.getByText('Released').first()).toBeVisible();
  await expect(adminPage.getByRole('button', { name: /^(Enter|Change|Re-enter) results/ })).toHaveCount(0); // prettier-ignore
});

test('a released result is amended, approved again, and the history keeps both', async () => {
  await adminPage.getByRole('button', { name: /^More for Test Patient/ }).click();
  await adminPage.getByRole('menuitem', { name: 'View history' }).click();
  const drawer = adminPage.getByRole('dialog', { name: /history$/ });
  await expect(drawer.getByText(/^Amendments close on/)).toBeVisible();
  await drawer.getByRole('button', { name: 'Amend result' }).click();
  const dialog = adminPage.getByRole('dialog', { name: 'Amend Synthetic test' });
  await dialog.getByLabel('New result', { exact: true }).fill('14.5');
  await dialog.getByLabel('Reason').fill('Synthetic reason');
  await fitsPhones();
  await dialog.getByRole('button', { name: 'Submit amendment' }).click();
  await expect(adminPage.getByText('Amendment submitted. It waits in Approvals.')).toBeVisible();
  await expect(drawer.getByText('Amendment waiting for approval')).toBeVisible();
  await fitsPhones();
  await drawer.getByRole('button', { name: 'Close' }).click();
  await expect(adminPage.getByText('Amendment waiting', { exact: true })).toBeVisible();

  await adminPage.getByRole('link', { name: 'Approvals' }).click();
  const visit = adminPage.getByRole('listitem', { name: /VIS-/ });
  await expect(visit.getByText('1 amendment')).toBeVisible();
  await visit.getByRole('button', { name: /^Test Patient/ }).click();
  await expect(
    visit.getByText(/^Amendment\. Released as .*Reason: Synthetic reason$/s),
  ).toBeVisible();
  await fitsPhones();
  await visit.getByRole('button', { name: /^Approve/ }).click();
  await expect(adminPage.getByText('Approved. Results released.')).toBeVisible();

  await adminPage.getByRole('link', { name: 'Workbench' }).click();
  await adminPage.getByRole('button', { name: 'All', exact: true }).click();
  await adminPage.getByRole('button', { name: /^More for Test Patient/ }).click();
  await adminPage.getByRole('menuitem', { name: 'View history' }).click();
  await expect(drawer.getByText('Amended', { exact: true })).toBeVisible();
  await expect(drawer.getByText('Reason: Synthetic reason')).toBeVisible();
  await expect(drawer.getByText('Released', { exact: true })).toBeVisible();
  await fitsPhones();
  await drawer.getByRole('button', { name: 'Close' }).click();
});

test('the visit has its report, and anyone can check it (REQ-REP-04, REQ-REP-06)', async ({
  browser,
}) => {
  await adminPage.getByRole('link', { name: 'Patients' }).click();
  await adminPage.getByRole('link', { name: 'Test Patient', exact: true }).first().click();
  // The amended result is the one in the trend (REQ-LAB-13).
  await expect(adminPage.getByRole('img', { name: /^Synthetic test, \d+ results?/ })).toContainText('14.5'); // prettier-ignore
  await adminPage.getByRole('button', { name: 'Export' }).click();
  const [picture] = await Promise.all([
    adminPage.waitForEvent('download'),
    adminPage.getByRole('menuitem', { name: /^PNG image/ }).click(),
  ]);
  // The patient ID, never the name (REQ-LAB-14).
  expect(picture.suggestedFilename()).toMatch(/^[A-Z0-9-]+-trend\.png$/);
  await adminPage.getByRole('button', { name: 'Export' }).click();
  const [paper] = await Promise.all([
    adminPage.waitForEvent('download'),
    adminPage.getByRole('menuitem', { name: 'PDF, A4' }).click(),
  ]);
  expect(paper.suggestedFilename()).toMatch(/^[A-Z0-9-]+-trend\.pdf$/);
  await fitsPhones();
  await adminPage.getByRole('link', { name: /^VIS-/ }).first().click();
  const report = adminPage.locator('section', {
    has: adminPage.getByRole('heading', { name: 'Report', exact: true }),
  });
  // Every version the worker made, and the oldest is replaced.
  await expect(report.getByText('Current')).toHaveCount(1);
  await expect(report.getByText('Replaced').first()).toBeVisible();
  await expect(report.getByText('Synthetic test was amended. Reason: Synthetic reason')).toBeVisible(); // prettier-ignore
  const button = report.getByRole('button', { name: /^Download PDF/ }).first();
  await expect(button).toBeEnabled({ timeout: 40_000 });
  await fitsPhones();
  // The browser fetches it from storage. No browser reaches that in this stack, so
  // the test answers for it. test:storage follows such a link for real.
  let link = '';
  await adminPage.route(`${STORAGE}**`, async (route) => {
    link = route.request().url();
    await route.fulfill({
      contentType: 'application/pdf',
      headers: { 'content-disposition': 'attachment; filename="report.pdf"' },
      body: '%PDF-synthetic',
    });
  });
  const file = adminPage.waitForEvent('download');
  await button.click();
  expect((await file).suggestedFilename()).toBe('report.pdf');
  expect(link).toMatch(/\/report_pdf\/.*X-Amz-Expires=60/);
  // The page is still there.
  await expect(report.getByText('Current')).toHaveCount(1);

  // The same report in the archive (W-11).
  await adminPage.getByRole('link', { name: 'Reports', exact: true }).click();
  await adminPage.getByLabel('Search reports').fill('test pat');
  await adminPage.getByLabel('Status').selectOption('Amended');
  await expect(adminPage.getByText('Showing 1 to 1 of 1 visit')).toBeVisible();
  await adminPage.getByRole('button', { name: /^Versions of RPT-/ }).click();
  await expect(adminPage.getByText('Replaced')).toBeVisible();
  await fitsPhones();
  expect(adminPage.url()).not.toContain('test');
  await adminPage.getByRole('link', { name: /^RPT-/ }).click();

  const asked = adminPage.waitForResponse((r) => r.url().endsWith('/check-link'));
  await report.getByRole('button', { name: 'Copy check link' }).click();
  const { url } = (await (await asked).json()) as { url: string };
  // Someone who never signed in, on a phone.
  const stranger = await browser.newContext({ viewport: { width: 375, height: 760 } });
  const page = watch(await stranger.newPage());
  await page.goto(url);
  await expect(page.getByText('Valid', { exact: true })).toBeVisible();
  await expect(page.getByText(world.labA.name)).toBeVisible();
  expect(await page.evaluate<number>('document.documentElement.scrollWidth')).toBe(375);
  expect(await page.locator('body').innerText()).not.toContain('Test Patient');
  await page.goto(`${url.slice(0, -4)}AAAA`);
  await expect(page.getByText('Not found', { exact: true })).toBeVisible();
  await stranger.close();
});

test('the invoice: a price, a discount, a part payment and a void (REQ-FIN-04 to 06)', async () => {
  // From the visit, where the test above left off.
  await adminPage.getByRole('link', { name: /^INV-/ }).click();
  await expect(adminPage.getByRole('heading', { level: 1, name: /^INV-/ })).toBeVisible();
  expect(adminPage.url()).toMatch(/\/finance\/invoices\/[0-9a-f-]{36}$/);
  await fitsPhones();

  // To a provider, and back to the patient (REQ-PRV-02).
  const pays = adminPage.getByRole('dialog', { name: 'Change who pays' });
  await adminPage.getByRole('button', { name: 'Change who pays' }).click();
  await pays.getByRole('radio', { name: 'Credit' }).check();
  await pays
    .getByLabel('Bill to')
    .selectOption({ label: 'Test Provider 1 · Insurance · pays in 30 days' });
  await pays.getByLabel('Reason').fill('Synthetic cover');
  await fitsPhones();
  await pays.getByRole('button', { name: 'Save' }).click();
  await expect(
    adminPage.getByText('Changed from cash by Test Admin: Synthetic cover'),
  ).toBeVisible();
  await expect(adminPage.getByLabel('Amount (KES)')).toHaveCount(0);
  await adminPage.getByRole('button', { name: 'Change who pays' }).click();
  await pays.getByRole('radio', { name: 'Cash' }).check();
  await pays.getByLabel('Reason').fill('Synthetic cover ended');
  await pays.getByRole('button', { name: 'Save' }).click();
  await expect(adminPage.getByText(/^Changed from Test Provider 1 by Test Admin/)).toBeVisible();

  for (const name of ['Synthetic test', 'Synthetic import']) {
    await adminPage.getByRole('button', { name: `Change price of ${name}` }).click();
    const price = adminPage.getByRole('dialog', { name: `Change price of ${name}` });
    await price.getByLabel('New price (KES)').fill('1,000');
    await price.getByLabel('Reason').fill('Synthetic deal');
    await fitsPhones();
    await price.getByRole('button', { name: 'Save' }).click();
    await expect(price).toHaveCount(0);
  }
  await expect(adminPage.getByText('Price changed by Test Admin: Synthetic deal')).toHaveCount(2);

  await adminPage.getByRole('button', { name: 'Add discount' }).click();
  const discount = adminPage.getByRole('dialog', { name: 'Add discount' });
  await discount.getByRole('textbox', { name: 'Percentage' }).fill('10');
  await discount.getByLabel('Name of the discount').fill('Synthetic loyalty');
  await discount.getByRole('button', { name: 'Save' }).click();
  await expect(adminPage.getByText('Discount: 10%, Synthetic loyalty')).toBeVisible();

  const amount = adminPage.getByLabel('Amount (KES)');
  await expect(amount).toHaveValue('1800');
  await amount.fill('800');
  await adminPage.getByLabel('M-Pesa code').fill('TST0000001');
  await adminPage.getByRole('button', { name: 'Record payment' }).click();
  await expect(adminPage.getByText('Partially paid')).toBeVisible();
  await expect(amount).toHaveValue('1000');
  await expect(adminPage.getByRole('button', { name: 'Cancel invoice' })).toHaveCount(0);
  await expect(adminPage.getByRole('button', { name: 'Change discount' })).toHaveCount(0);
  await fitsPhones();
  await adminPage.setViewportSize({ width: 1440, height: 900 });
  expect(await adminPage.evaluate<number>('document.documentElement.scrollWidth')).toBe(1440);
  await adminPage.setViewportSize({ width: 1280, height: 720 });

  await adminPage.getByRole('button', { name: 'Void payment of KES 800' }).click();
  const voiding = adminPage.getByRole('dialog', { name: 'Void this payment?' });
  await voiding.getByLabel('Reason').selectOption('Entered twice');
  await voiding.getByRole('button', { name: 'Void payment' }).click();
  await expect(adminPage.getByText('Voided by Test Admin: Entered twice')).toBeVisible();
  await expect(amount).toHaveValue('1800');

  // The rest in cash. Nothing is left to pay, so the form goes.
  await adminPage.getByRole('radio', { name: 'Cash' }).check();
  await adminPage.getByRole('button', { name: 'Record payment' }).click();
  await expect(adminPage.getByText('Paid in full')).toBeVisible();
  await expect(amount).toHaveCount(0);
  await fitsPhones();

  // The worker makes the PDF. The test answers for storage, as for a report.
  let link = '';
  await adminPage.route(`${STORAGE}**`, async (route) => {
    link = route.request().url();
    await route.fulfill({
      contentType: 'application/pdf',
      headers: { 'content-disposition': 'attachment; filename="invoice.pdf"' },
      body: '%PDF-synthetic',
    });
  });
  const file = adminPage.waitForEvent('download', { timeout: 40_000 });
  await adminPage.getByRole('button', { name: 'Download PDF' }).click();
  expect((await file).suggestedFilename()).toBe('invoice.pdf');
  expect(link).toMatch(/\/invoice_pdf\/.*X-Amz-Expires=60/);
  expect(link).toContain('response-content-disposition=attachment');

  // To print it opens in a tab of its own, which can't reach back to this page.
  await adminPage.context().route(`${STORAGE}**`, (route) => route.fulfill({ contentType: 'text/html', body: '<p>Synthetic</p>' })); // prettier-ignore
  const opened = adminPage.context().waitForEvent('page');
  await adminPage.getByRole('button', { name: 'Print' }).click();
  const tab = await opened;
  await tab.waitForLoadState();
  expect(tab.url()).toContain('response-content-disposition=inline');
  expect(await tab.evaluate<boolean>('window.opener === null')).toBe(true);
  await tab.close();
  await adminPage.context().unroute(`${STORAGE}**`);
  await adminPage.unroute(`${STORAGE}**`);
});

test('the invoice list adds up, and the words stay out of the address (REQ-FIN-01)', async () => {
  const main = adminPage.getByRole('navigation', { name: 'Main' });
  await main.getByRole('link', { name: 'Invoices' }).click();
  await expect(adminPage.getByText('Showing 1 to 2 of 2 invoices.')).toBeVisible();
  const totals = adminPage.getByLabel('Totals');
  await expect(totals.getByText('KES 1,800')).toHaveCount(2);
  const rows = adminPage.getByRole('row');
  await expect(rows.nth(1).getByText('Paid', { exact: true })).toBeVisible();
  await expect(rows.nth(2).getByText('Cancelled')).toBeVisible();
  await fitsPhones();
  await adminPage.getByLabel('Search invoices').fill('test pat');
  await adminPage.getByLabel('Payment').selectOption('Cash');
  await expect(adminPage.getByText('Showing 1 to 1 of 1 invoice.')).toBeVisible();
  expect(adminPage.url()).toMatch(/\/finance\/invoices$/);
  await adminPage.getByRole('button', { name: 'Clear filters' }).click();
  await adminPage.getByLabel('Status').selectOption('Overdue');
  await expect(adminPage.getByText('No invoice matches these filters.')).toBeVisible();
  await adminPage.getByRole('button', { name: 'Clear filters' }).click();
  await adminPage.getByRole('link', { name: /^INV-/ }).first().click();
  await expect(adminPage.getByText('Paid in full')).toBeVisible();
});

test('a Lab Admin sees what took money off the books today (D-125)', async () => {
  const main = adminPage.getByRole('navigation', { name: 'Main' });
  await main.getByRole('link', { name: 'Dashboard' }).click();
  // One patient, one test that is out, and nothing waits (REQ-DSH-01).
  await expect(adminPage.getByText('Patients today').locator('..')).toContainText('1');
  await expect(adminPage.getByRole('group', { name: /^Results released per day\. Highest: / })).toBeVisible(); // prettier-ignore
  await expect(
    adminPage.getByRole('heading', { name: "Today's voids, write offs and cancellations" }),
  ).toBeVisible();
  await expect(adminPage.getByRole('row', { name: /^Voided payments 1 KES 800 Test Admin View/ })).toBeVisible(); // prettier-ignore
  await fitsPhones();
  // The short lists, with names (security/68). All is paid, and the report is out.
  const card = (title: string) =>
    adminPage.locator('section', { has: adminPage.getByRole('heading', { name: title }) });
  await expect(card('Recently released').getByRole('listitem')).toHaveCount(1);
  await expect(card('Balances to collect')).toContainText('Nobody owes anything for today.');
  await fitsPhones();
  // The card links to the activity log (W-29, REQ-CMP-02).
  await adminPage.getByRole('link', { name: 'View Voided payments' }).click();
  const log = adminPage.getByRole('table', { name: 'Activity' });
  await expect(log.getByRole('row')).toHaveCount(2);
  await expect(log).toContainText('Test AdminVoided a payment');
  await adminPage.getByRole('button', { name: 'Show everything' }).click();
  await expect(log).toContainText('Issued a report');
  await expect(log).not.toContainText('Test Patient');
  await fitsPhones();
  await main.getByRole('link', { name: 'Dashboard' }).click();
  await adminPage.getByRole('link', { name: 'Register patient' }).click();
  await expect(adminPage.getByRole('dialog', { name: 'Register patient' })).toBeVisible();
  await adminPage.keyboard.press('Escape');
  await expect(adminPage.getByRole('dialog')).toHaveCount(0);
  expect(adminPage.url()).toMatch(/\/patients$/);
});

test('a visit on credit is billed to its provider, who pays in two parts (REQ-PRV-05, REQ-PRV-06)', async ({
  browser,
  request,
}) => {
  const main = adminPage.getByRole('navigation', { name: 'Main' });
  await main.getByRole('link', { name: 'Invoices' }).click();
  await adminPage.getByLabel('Status').selectOption('Paid');
  await adminPage.getByRole('link', { name: /^INV-/ }).first().click();
  await adminPage.getByRole('button', { name: 'Void payment of KES 1,800' }).click();
  const voiding = adminPage.getByRole('dialog', { name: 'Void this payment?' });
  await voiding.getByLabel('Reason').selectOption('Wrong invoice');
  await voiding.getByRole('button', { name: 'Void payment' }).click();
  await adminPage.getByRole('button', { name: 'Change who pays' }).click();
  const pays = adminPage.getByRole('dialog', { name: 'Change who pays' });
  await pays.getByRole('radio', { name: 'Credit' }).check();
  await pays
    .getByLabel('Bill to')
    .selectOption({ label: 'Test Provider 1 · Insurance · pays in 30 days' });
  await pays.getByLabel('Reason').fill('Synthetic cover');
  await pays.getByRole('button', { name: 'Save' }).click();
  await adminPage.getByRole('link', { name: 'Test Provider 1' }).click();

  await expect(adminPage.getByText('1 visit ticked')).toBeVisible();
  await fitsPhones();
  await adminPage.getByRole('button', { name: /from ticked visits$/ }).click();
  await expect(adminPage.getByText(/pays in 30 days$/)).toBeVisible();
  await expect(adminPage.getByRole('checkbox', { name: /^Visit VIS-/ })).toBeChecked();
  await adminPage.getByRole('button', { name: 'Create provider invoice' }).click();
  await expect(adminPage.getByRole('heading', { level: 1, name: /^PRV-/ })).toBeVisible();
  // Ids only in the address (SEC-B-06).
  expect(adminPage.url()).toMatch(/\/providers\/[0-9a-f-]{36}\/invoices\/[0-9a-f-]{36}$/);
  await fitsPhones();

  const amount = adminPage.getByLabel('Amount (KES)');
  const record = adminPage.getByRole('button', { name: 'Record payment' });
  await amount.fill('1,000');
  await expect(adminPage.getByText('Split: KES 1,000 of KES 1,000')).toBeVisible();
  await adminPage.getByLabel('Cheque number').fill('TST-77');
  await record.click();
  await expect(adminPage.getByText('Balance due is KES 800.')).toBeVisible();
  await expect(adminPage.getByText('Void its payments first to cancel it.')).toBeVisible();
  await amount.fill('800');
  await adminPage.getByRole('radio', { name: 'Bank transfer' }).check();
  await adminPage.getByLabel('Bank reference').fill('TST-78');
  await record.click();
  await expect(adminPage.getByText('Paid in full')).toBeVisible();
  await expect(amount).toHaveCount(0);
  await fitsPhones();

  // The worker makes the PDF. The test answers for storage, as for a patient's invoice.
  let link = '';
  await adminPage.route(`${STORAGE}**`, async (route) => {
    link = route.request().url();
    await route.fulfill({
      contentType: 'application/pdf',
      headers: { 'content-disposition': 'attachment; filename="invoice.pdf"' },
      body: '%PDF-synthetic',
    });
  });
  const file = adminPage.waitForEvent('download', { timeout: 40_000 });
  await adminPage.getByRole('button', { name: 'Download PDF' }).click();
  expect((await file).suggestedFilename()).toBe('invoice.pdf');
  expect(link).toMatch(/\/invoice_pdf\/.*X-Amz-Expires=60/);
  await adminPage.unroute(`${STORAGE}**`);

  // The provider opens it from its email, with nobody signed in (P-12, D-120).
  await adminPage.getByRole('button', { name: 'Email to provider' }).click();
  await expect(adminPage.getByText(/^Sent .* to billing2@example\.test\. Not opened/)).toBeVisible({
    timeout: 40_000,
  });
  const provider = await browser.newContext({ viewport: { width: 360, height: 740 } });
  const page = watch(await provider.newPage());
  const addresses: string[] = [];
  page.on('request', (r) => addresses.push(r.url()));
  const mail = await mailTo(request, 'billing2@example.test', /has sent you invoice PRV-/);
  expect(mail.text).not.toMatch(/KES|1,800|Patient/);
  await page.goto(mail.link);
  await expect(page.getByRole('heading', { name: /^Invoice from / })).toBeVisible();
  expect(new URL(page.url()).hash).toBe('');
  await page.getByRole('button', { name: 'Send me a code' }).click();
  const sent = await mailTo(request, 'billing2@example.test', /Your code is \d{6}/);
  await expect(page.getByLabel('Code')).toBeFocused();
  await page.getByLabel('Code').fill(/\d{6}/.exec(sent.text)?.[0] ?? '');
  let given = '';
  await page.route(`${STORAGE}**`, async (route) => {
    given = route.request().url();
    await route.fulfill({
      contentType: 'application/pdf',
      headers: { 'content-disposition': 'attachment; filename="invoice.pdf"' },
      body: '%PDF-synthetic',
    });
  });
  const theirs = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Open invoice' }).click();
  await theirs;
  expect(given).toMatch(/\/invoice_pdf\/.*X-Amz-Expires=60/);
  await expect(page.getByText(/4 downloads left/)).toBeVisible();
  // The token is in no address the browser asked for (SEC-B-06).
  const token = new URL(mail.link).hash.slice(1);
  expect(token).toHaveLength(43);
  expect(addresses.filter((a) => a.includes(token) && !a.includes('#'))).toEqual([]);
  // Used: the same link says so to whoever opens it next.
  await page.goto('about:blank');
  await page.goto(mail.link);
  await expect(page.getByRole('heading', { name: 'This link has ended' })).toBeVisible();
  await provider.close();

  await adminPage.getByRole('link', { name: /^INV-/ }).click();
  await expect(adminPage.getByText(/^From PRV-.*, cheque TST-77$/)).toBeVisible();
  await adminPage.getByRole('link', { name: /^PRV-/ }).click();
  await expect(adminPage.getByRole('heading', { level: 1, name: /^PRV-/ })).toBeVisible();
  await expect(adminPage.getByText(/^Sent .* Opened /)).toBeVisible();
  // What it did is on the provider's page, and what all owe on the list (REQ-PRV-07).
  await adminPage.getByRole('link', { name: 'Test Provider 1' }).click();
  await expect(adminPage.getByText('Amount collected').locator('..')).toContainText('KES 1,800');
  await expect(adminPage.getByRole('img', { name: /^Collected per month: / })).toBeVisible();
  await adminPage.getByRole('button', { name: 'Patients', exact: true }).click();
  await expect(adminPage.getByRole('list', { name: 'Patients' })).toContainText('1 visit');
  await fitsPhones();
  await main.getByRole('link', { name: 'Providers' }).click();
  await expect(adminPage.getByText('Collected this month').locator('..')).toContainText(
    'KES 1,800',
  );
  await fitsPhones();
  // And in the list of every provider's invoices (W-14).
  await main.getByRole('link', { name: 'Invoices' }).click();
  await expect(adminPage.getByText(/^On PRV-/).first()).toBeVisible();
  await adminPage.getByRole('button', { name: 'Provider invoices' }).click();
  await expect(adminPage.getByRole('table', { name: 'Provider invoices' })).toContainText(
    'Test Provider 1',
  );
  await fitsPhones();
});

test('the finance overview has the money of today (REQ-DSH-02)', async () => {
  const main = adminPage.getByRole('navigation', { name: 'Main' });
  await main.getByRole('link', { name: 'Finance', exact: true }).click();
  // What the provider paid. The patient's own payment was voided before that.
  await expect(adminPage.getByText('Collected today').locator('..')).toContainText('KES 1,8002 payments'); // prettier-ignore
  await expect(adminPage.getByRole('group', { name: /^Collected per day\. Highest: / })).toBeVisible(); // prettier-ignore
  await expect(adminPage.getByText('Nothing is overdue.')).toBeVisible();
  await adminPage.getByRole('button', { name: '90 days' }).click();
  await fitsPhones();
  // This month's invoices as a file: the patient ID and no name (security/70).
  const saved = adminPage.waitForEvent('download');
  await adminPage.getByRole('button', { name: 'Export CSV' }).click();
  const file = await saved;
  expect(file.suggestedFilename()).toBe('invoices.csv');
  const csv = await readFile(await file.path(), 'utf8');
  expect(csv).toMatch(/^\uFEFF"Invoice","Date","Due date","Patient ID",/);
  expect(csv).not.toContain('Test Patient');
  await expect(adminPage.getByText(/^Your file is ready\. \d+ rows?\.$/)).toBeVisible();
  await adminPage.screenshot({ path: '/private/tmp/claude-501/s/687626846360/scratchpad/shots/csv.png' }); // prettier-ignore
  await adminPage.getByRole('link', { name: 'Open invoices' }).click();
  await expect(adminPage.getByRole('button', { name: 'Export CSV' })).toBeVisible();
  await adminPage.screenshot({ path: '/private/tmp/claude-501/s/687626846360/scratchpad/shots/csv-list.png' }); // prettier-ignore
  await fitsPhones();
  // The longest menu, on a low screen: its last page is still in reach.
  await main.getByRole('link', { name: 'Lab settings' }).click();
  await expect(adminPage).toHaveURL(/\/settings\//);
});

test('a lab without a separate approval: the Doctor opts in, results are released, the Doctor withdraws', async () => {
  // The lab's own name for the Doctor, chosen earlier (REQ-ACC-22).
  const none = adminPage.getByRole('radio', { name: 'No separate approval' });
  await adminPage.getByRole('link', { name: 'Lab settings' }).click();
  await adminPage.getByRole('link', { name: 'Result approval' }).click();
  await expect(none).toBeDisabled();
  await adminPage.getByRole('button', { name: 'Choose Test Reader' }).click();
  await adminPage.getByLabel('Test Reader', { exact: true }).selectOption('Test Admin');
  await adminPage.getByRole('button', { name: 'Send request' }).click();
  await expect(adminPage.getByText('Not opted in')).toBeVisible();
  await fitsPhones();

  await adminPage.goto('/account/responsibilities');
  await expect(adminPage.getByRole('button', { name: 'Accept' })).toBeDisabled();
  await adminPage.getByRole('checkbox', { name: 'I accept responsibility' }).check();
  await fitsPhones();
  await adminPage.getByRole('button', { name: 'Accept' }).click();
  await expect(adminPage.getByText('Accepted', { exact: true })).toBeVisible();

  await adminPage.goto(`/l/${world.labA.slug}/settings/approval`);
  await none.check();
  await adminPage.getByRole('button', { name: 'Save change' }).click();
  await expect(
    adminPage.getByText(/^Your lab releases results under this Test Reader/),
  ).toBeVisible();
  await expect(adminPage.getByRole('link', { name: 'Approvals' })).toHaveCount(0);
  await fitsPhones();

  await adminPage.getByRole('link', { name: 'Patients' }).click();
  await adminPage
    .getByRole('link', { name: /Test Patient/ })
    .first()
    .click();
  await adminPage.getByRole('link', { name: 'Order tests' }).first().click();
  await adminPage.getByRole('button', { name: 'Add Synthetic test' }).click();
  await adminPage.getByLabel('Self').check();
  const cart = adminPage.getByRole('region', { name: 'Cart' });
  await cart.getByLabel('Specimen for Synthetic test').selectOption({ index: 1 });
  await cart.getByRole('button', { name: 'Confirm order' }).click();
  await expect(adminPage.getByRole('heading', { name: 'Order confirmed' })).toBeVisible();

  await adminPage.getByRole('link', { name: 'Workbench' }).click();
  await adminPage.getByRole('button', { name: /^Enter results/ }).click();
  const entry = adminPage.getByRole('dialog');
  await entry.getByLabel('Result', { exact: true }).fill('12.5');
  await adminPage.keyboard.press('Enter');
  await expect(
    entry.getByText(/^These results go on the report under Dr\. Test Admin\./),
  ).toBeVisible();
  await fitsPhones();
  await entry.getByRole('button', { name: 'Not now' }).click();
  await expect(adminPage.getByText('To release')).toBeVisible();
  await adminPage.getByRole('button', { name: /^Release results of/ }).click();
  await entry.getByRole('button', { name: 'Release results' }).click();
  await expect(adminPage.getByText('1 result released')).toBeVisible();
  await expect(entry).toHaveCount(0);
  await expect(adminPage.getByText(/^Nothing waiting/)).toBeVisible();

  await adminPage.goto('/account/responsibilities');
  await adminPage.getByRole('button', { name: 'Withdraw' }).click();
  await adminPage.getByRole('alertdialog').getByRole('button', { name: 'Withdraw' }).click();
  await expect(adminPage.getByText(/^You stopped being asked/)).toBeVisible();
  await adminPage.goto(`/l/${world.labA.slug}/settings/approval`);
  await expect(adminPage.getByText(/is no longer your designated Test Reader/)).toBeVisible();
  await expect(adminPage.getByRole('radio', { name: 'One approval' })).toBeChecked();
  await fitsPhones();
  await adminPage.getByRole('button', { name: 'Keep One approval' }).click();
  await expect(adminPage.getByText(/is no longer your designated Test Reader/)).toHaveCount(0);
  await expect(adminPage.getByRole('link', { name: 'Approvals' })).toBeVisible();
});

test('on a phone, More opens the rest of the pages', async () => {
  await adminPage.setViewportSize({ width: 375, height: 760 });
  await adminPage.getByRole('button', { name: 'More', exact: true }).click();
  const sheet = adminPage.getByRole('dialog', { name: world.labA.name });
  await expect(sheet.getByRole('button', { name: 'Sign out' })).toBeInViewport();
  await sheet.getByRole('link', { name: 'Bookings' }).click();
  await expect(adminPage.getByRole('heading', { level: 1, name: 'Bookings' })).toBeVisible();
  await expect(adminPage.getByRole('button', { name: 'New booking' })).toHaveCount(0);
  await adminPage.setViewportSize({ width: 1280, height: 720 });
  await adminPage.getByRole('link', { name: 'Lab settings' }).click();
});

test('switching labs changes what the same person may see', async () => {
  await adminPage.getByRole('button', { name: /Switch lab/ }).click();
  await adminPage.getByRole('menuitem', { name: new RegExp(world.labB.name) }).click();
  await expect(adminPage).toHaveURL(new RegExp(`/l/${world.labB.slug}/dashboard$`));
  // Lab Admin there, Receptionist here.
  await expect(adminPage.getByRole('link', { name: 'Lab settings' })).toHaveCount(0);
});

test('a person runs their own account: signature, devices and email', async ({ page, request }) => {
  watch(page);
  const { labA, technician } = world;
  const next = `moved-${world.run}@example.test`;
  await signIn(page, technician);
  await page.getByRole('button', { name: /^Your account/ }).click();
  await page.getByRole('menuitem', { name: 'Your account', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Your account' })).toBeVisible();

  await page.getByRole('link', { name: 'Signatures' }).click();
  await expect(page.getByText('Missing')).toBeVisible();
  // A picture of a heading: dark on light, and not anyone's signature (D-45).
  const ink = await page.getByRole('heading', { name: 'Your account' }).screenshot();
  const picture = { name: 'line.png', mimeType: 'image/png', buffer: ink };
  await page.getByLabel(`Signature picture for ${labA.name}`).setInputFiles(picture);
  await expect(page.getByText('In use')).toBeVisible();
  const shown = page.getByAltText(`Your signature in ${labA.name}`);
  await expect(shown).toHaveJSProperty('complete', true);
  await expect(shown).not.toHaveJSProperty('naturalWidth', 0);
  await mailTo(request, technician.email, /Your signature in Test Lab A \S+ was just added/);

  await page.getByRole('link', { name: 'Devices and sessions' }).click();
  await expect(page.getByText('This device')).toBeVisible();
  // On a phone the table scrolls inside its card, not the whole page.
  await page.setViewportSize({ width: 375, height: 760 });
  expect(await page.evaluate<number>('document.documentElement.scrollWidth')).toBe(375);
  await page.setViewportSize({ width: 1280, height: 720 });

  await page.getByRole('link', { name: 'Profile' }).click();
  await page.getByRole('button', { name: 'Change email' }).click();
  await page.getByLabel('New email').fill(next);
  await page.getByLabel('Current password', { exact: true }).fill(technician.password);
  await page.getByRole('button', { name: 'Send link' }).click();
  await expect(page.getByText(/^If that address can be used/)).toBeVisible();
  await page.goto((await mailTo(request, next)).link);
  await page.getByRole('button', { name: 'Use my new email' }).click();
  await expect(page.getByRole('heading', { name: 'Email changed' })).toBeVisible();
  await expect(page.getByText(next)).toBeVisible();
  expect(new URL(page.url()).hash).toBe('');

  // The old address can take it back, from any browser, without signing in.
  await page.goto((await mailTo(request, technician.email, /cancel-email-change/)).link);
  await page.getByRole('button', { name: 'Keep this address' }).click();
  await expect(page.getByRole('heading', { name: 'Your address stays the same' })).toBeVisible();
  expect((await page.request.get('/api/v1/me')).status()).toBe(401);
});

test('one lab can never reach another', async ({ page }) => {
  watch(page);
  await signIn(page, world.outsider);
  await expect(page).toHaveURL(new RegExp(`/l/${world.labB.slug}/dashboard$`));
  await page.goto(`/l/${world.labA.slug}/dashboard`);
  await expect(
    page.getByRole('heading', { name: /^Good (morning|afternoon|evening), / }),
  ).toHaveCount(0);
  await expect(page.getByText(world.labA.name)).toHaveCount(0);
  // Asked directly, the API doesn't even say the lab exists.
  for (const path of ASKED) {
    const r = await page.request.get(`/api/v1/labs/${world.labA.id}${path}`);
    expect(r.status(), path).toBe(404);
  }
});

test('signing out ends the session for good', async () => {
  const before = await admin.cookies();
  await adminPage.getByRole('button', { name: /^Your account/ }).click();
  await adminPage.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(adminPage.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  // The old cookie put back is worth nothing.
  await admin.addCookies(before);
  expect((await adminPage.request.get('/api/v1/me')).status()).toBe(401);
});

test('the browser had nothing to complain about', () => {
  expect(complaints).toEqual([]);
});

test('the logs name nobody (REQ-NFR-13)', () => {
  for (const service of ['api', 'worker', 'web']) {
    const text = logs(service);
    expect(text.includes('@example.test'), `${service}: an email address`).toBe(false);
    expect(text.includes(world.run), `${service}: a name, a slug or an address`).toBe(false);
    expect(/Test (Admin|Technician|Outsider|Patient)/.test(text), `${service}: a person`).toBe(
      false,
    );
  }
});
