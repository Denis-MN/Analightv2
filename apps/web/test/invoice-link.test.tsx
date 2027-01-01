// @vitest-environment jsdom
// P-12: a provider opens its invoice from the email. REQ-PRV-05, D-120, security/50.
import {
  downloadInvoiceAgain,
  openInvoiceLink,
  sendInvoiceCode,
  unlockInvoiceLink,
  type AnswerOf,
} from '@labflow/contracts';
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { makeClient } from '../src/app/client.js';
import { makeRouter } from '../src/app/router.js';
import { setCsrfToken } from '../src/shared/lib/api.js';
import { emailLink } from '../src/shared/lib/email-link.js';
import { FakeApi, problem } from './fake-api.js';

const TOKEN = 'a'.repeat(43);
const GRANT = 'g'.repeat(43);
const PDF = 'https://files.example.test/invoice.pdf';
const OPEN = `POST ${openInvoiceLink.path}`;
const CODE = `POST ${sendInvoiceCode.path}`;
const UNLOCK = `POST ${unlockInvoiceLink.path}`;
const AGAIN = `POST ${downloadInvoiceAgain.path}`;
const sent = { sent: true, codesLeft: 2, waitSeconds: 60 };
const unlocked = (): AnswerOf<typeof unlockInvoiceLink> => ({
  state: 'open',
  laboratory: 'Test Lab A',
  invoiceNumber: 'PRV-2030-0001',
  grant: GRANT,
  url: PDF,
  downloadsLeft: 4,
  until: new Date(Date.now() + 15 * 60_000).toISOString(),
});

let api: FakeApi;
let user: ReturnType<typeof userEvent.setup>;
const went = vi.fn();
function open(hash = `#${TOKEN}`) {
  const client = makeClient();
  const router = makeRouter(client, createMemoryHistory({ initialEntries: [`/invoice${hash}`] }));
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}
const button = (name: string) => screen.findByRole<HTMLButtonElement>('button', { name });
const heading = (name: string) => screen.findByRole('heading', { level: 1, name });
const focused = (at: HTMLElement) =>
  waitFor(() => {
    expect(document.activeElement).toBe(at);
  });
const askForCode = async () => {
  open();
  await user.click(await button('Send me a code'));
  await heading('Enter the code');
};
const enter = async (code: string) => {
  const field = screen.getByLabelText('Code');
  await user.clear(field);
  await user.type(field, `${code}{Enter}`);
};

beforeAll(async () => {
  await import('../src/features/billing/link-page.js');
});
beforeEach(() => {
  vi.stubGlobal('scrollTo', vi.fn());
  vi.stubGlobal('location', { assign: went });
  went.mockClear();
  setCsrfToken(null);
  emailLink.set(null);
  api = new FakeApi();
  api.answer(openInvoiceLink, {
    laboratory: 'Test Lab A',
    until: '2030-01-12T08:00:00.000Z',
    codesLeft: 3,
  });
  api.answer(sendInvoiceCode, sent);
  api.answer(unlockInvoiceLink, unlocked());
  user = userEvent.setup();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('sends a code only after a press, and opens the invoice with it', async () => {
  const router = open();
  await focused(await heading('Invoice from Test Lab A'));
  expect(document.title).toBe('Invoice · Laki Health');
  // Out of the address before anything is drawn, and only ever in a body (SEC-B-06).
  expect(router.state.location.href).toBe('/invoice');
  expect(api.calls(OPEN).map((c) => c.body)).toEqual([{ token: TOKEN }]);
  expect(api.calls(CODE)).toEqual([]);
  // It never asks who is looking.
  expect(api.calls('GET /me')).toEqual([]);

  await user.click(await button('Send me a code'));
  await heading('Enter the code');
  expect(document.activeElement).toBe(screen.getByLabelText('Code'));
  expect((await button('Send a new code')).disabled).toBe(true);
  expect(screen.getByText(/new code in \d+ s\. 2 of 3 codes left\.$/)).toBeTruthy();
  await enter('123 456');
  await focused(await heading('Your invoice is downloading'));
  expect(api.calls(UNLOCK)[0]?.body).toEqual({ token: TOKEN, code: '123456' });
  expect(went).toHaveBeenCalledExactlyOnceWith(PDF);
  expect(screen.getByText('PRV-2030-0001')).toBeTruthy();
});

it('says how many tries are left, and when a code is too old', async () => {
  await askForCode();
  await enter('12');
  expect(screen.getByRole('alert').textContent).toBe('Enter the 6 digits from the email.');
  expect(api.calls(UNLOCK)).toEqual([]);
  for (const [answer, words] of [
    [{ state: 'wrong', triesLeft: 4 }, "That code isn't right. 4 tries left."],
    [{ state: 'wrong', triesLeft: 1 }, "That code isn't right. 1 try left."],
    [{ state: 'expired' }, 'That code has expired. Send a new one.'],
  ] as const) {
    api.answer(unlockInvoiceLink, answer);
    await enter('123456');
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe(words);
    });
  }
  const field = screen.getByLabelText('Code');
  expect(field.getAttribute('aria-describedby')).toBe(screen.getByRole('alert').id);
  api.answer(unlockInvoiceLink, { state: 'wrong', triesLeft: 0 });
  await enter('123456');
  await heading('This link has ended');
});

it('sends 3 codes at most', async () => {
  api.answer(sendInvoiceCode, { ...sent, waitSeconds: 0 });
  await askForCode();
  api.answer(sendInvoiceCode, { sent: true, codesLeft: 0, waitSeconds: 60 });
  await user.click(await button('Send a new code'));
  expect(await screen.findByText(/^You've used all 3 codes/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Send a new code' })).toBeNull();
});

it('gives one answer for a link that is over, and never the lab', async () => {
  const over = async () => {
    await heading('This link has ended');
    expect(screen.getByText('Ask the lab that sent it for a new one.')).toBeTruthy();
    expect(document.body.textContent).not.toContain('Test Lab A');
    cleanup();
  };
  api.on(UNLOCK, problem('NOT_FOUND'));
  await askForCode();
  await enter('123456');
  await over();
  api.on(CODE, problem('NOT_FOUND'));
  open();
  await user.click(await button('Send me a code'));
  await over();
  api.on(OPEN, problem('NOT_FOUND'));
  open();
  await over();
});

it('asks for the email again when the page was loaded again', async () => {
  open('');
  await heading('Open the link in your email again');
  expect(api.sent).toEqual([]);
});

it('can be tried again after too many requests', async () => {
  api.on(OPEN, problem('RATE_LIMITED'));
  open();
  const again = await button('Try again');
  api.answer(openInvoiceLink, {
    laboratory: 'Test Lab A',
    until: '2030-01-12T08:00:00.000Z',
    codesLeft: 3,
  });
  await user.click(again);
  await heading('Invoice from Test Lab A');
});

it('downloads again until none are left, or 15 minutes are over', async () => {
  const opened = async () => {
    await askForCode();
    await enter('123456');
    await heading('Your invoice is downloading');
  };
  await opened();
  const url = `${PDF}?again`;
  const until = new Date(Date.now() + 60_000).toISOString();
  api.answer(downloadInvoiceAgain, { url, downloadsLeft: 1, until });
  await user.click(await button('Download again'));
  expect(await screen.findByText(/1 download left/)).toBeTruthy();
  expect(api.calls(AGAIN)[0]?.body).toEqual({ token: TOKEN, grant: GRANT });
  expect(went).toHaveBeenLastCalledWith(url);
  api.answer(downloadInvoiceAgain, { url, downloadsLeft: 0, until });
  await user.click(await button('Download again'));
  expect(await screen.findByText('Ask the lab for a new link if you need it again.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Download again' })).toBeNull();
  cleanup();

  await askForCode();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    fireEvent.change(screen.getByLabelText('Code'), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Open invoice' }));
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(screen.getByRole('button', { name: 'Download again' })).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(15 * 60_000));
    expect(screen.queryByRole('button', { name: 'Download again' })).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});
