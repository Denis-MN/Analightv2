// The one-time token from an email link (SEC-B-06, architecture/21 section 7).
// It arrives after "#", which browsers never send to a server. The router moves
// it here and cleans the address bar before any page is drawn, so it isn't in
// the history, a screenshot or a copied address. Memory only, never stored.
import { createStore } from './store.js';

export type LinkPage =
  | '/reset-password'
  | '/verify-email'
  | '/invite'
  | '/confirm-email-change'
  | '/cancel-email-change'
  | '/invoice';

/** A provider's link has the token alone (P-12). */
const TOKEN = /^(?:t=)?([A-Za-z0-9_-]{43})$/;

export const emailLink = createStore<{ readonly page: LinkPage; readonly token: string } | null>(
  null,
);

export function takeToken(page: LinkPage, hash: string): void {
  const token = TOKEN.exec(hash)?.[1];
  emailLink.set(token === undefined ? null : { page, token });
}
