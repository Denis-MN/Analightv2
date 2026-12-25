// The Phase 0 app, in a real browser, against the production build (P0-13, D-76).
// REQ-ACC-04, 05, 06, 12, 15, 16, REQ-TEN-01, REQ-CMP-04, NFR-07.
//
// One story in order, so each step can use what the last one made. It never
// ticks "I'm not a robot": that box is for people, and has its own tests.
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { Secret, TOTP } from 'otpauth';
import { logs, MAIL } from '../prod/stack.js';
import { makeWorld, type Person, type World } from './people.js';

test.describe.configure({ mode: 'serial' });

const ASKED = ['/context', '/members', '/settings', '/invitations'];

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
    if (!/^(http:\/\/localhost:8080\/|data:|blob:)/.test(r.url())) {
      complaints.push(`asked another site: ${new URL(r.url()).host}`);
    }
  });
  return page;
}

async function signIn(page: Page, who: Person): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(who.email);
  await page.getByLabel('Password', { exact: true }).fill(who.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

test.beforeAll(async ({ browser }) => {
  world = makeWorld();
  admin = await browser.newContext();
  adminPage = watch(await admin.newPage());
});
test.afterAll(async () => {
  await admin.close();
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
  await expect(adminPage.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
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
  await adminPage.getByRole('link', { name: 'Staff' }).click();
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
  const find = async (): Promise<string | undefined> => {
    const r = await request.get(`${MAIL}/api/v1/search?query=${encodeURIComponent(`to:${invited}`)}`); // prettier-ignore
    return ((await r.json()) as { messages: { ID: string }[] }).messages[0]?.ID;
  };
  await expect.poll(find, { timeout: 20_000 }).toBeTruthy();
  const mail = (await (
    await request.get(`${MAIL}/api/v1/message/${(await find()) ?? ''}`)
  ).json()) as { Text: string; HTML: string };
  expect(mail.HTML).toBe('');
  const link = /http:\/\/localhost:8080\/\S+/.exec(mail.Text)?.[0] ?? '';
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

test('the admin can ask for the pages another lab is refused below', async () => {
  for (const path of ASKED) {
    const r = await adminPage.request.get(`/api/v1/labs/${world.labA.id}${path}`);
    expect(r.status(), path).toBe(200);
  }
});

test('switching labs changes what the same person may see', async () => {
  await adminPage.getByRole('button', { name: /Switch lab/ }).click();
  await adminPage.getByRole('menuitem', { name: new RegExp(world.labB.name) }).click();
  await expect(adminPage).toHaveURL(new RegExp(`/l/${world.labB.slug}/dashboard$`));
  // Lab Admin there, Receptionist here.
  await expect(adminPage.getByRole('link', { name: 'Lab settings' })).toHaveCount(0);
});

test('one lab can never reach another', async ({ page }) => {
  watch(page);
  await signIn(page, world.outsider);
  await expect(page).toHaveURL(new RegExp(`/l/${world.labB.slug}/dashboard$`));
  await page.goto(`/l/${world.labA.slug}/dashboard`);
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toHaveCount(0);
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
    expect(/Test (Admin|Technician|Outsider)/.test(text), `${service}: a person`).toBe(false);
  }
});
