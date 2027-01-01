// Sending a provider its invoice, and the page its link opens (P1-13e, P-12).
// REQ-PRV-05, REQ-CMP-04, D-120, architecture/25, security/50.
//
// Nobody is signed in on that page. The token names the lab, through one definer function,
// and every answer about a link that can't be used is the same.
import { randomInt } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  downloadInvoiceAgain,
  openInvoiceLink,
  sendInvoiceCode,
  sendProviderInvoice,
  unlockInvoiceLink,
  type ErrorCode,
} from '@labflow/contracts';
import { files, invoiceDocuments, providerLinks, type TenantDb } from '@labflow/db';
import { downloadLink } from '../files/files.js';
import type { FileStorage } from '../files/storage.js';
import { AppError } from '../http/errors.js';
import type { addRoute, RouteDeps } from '../http/routes.js';
import { newToken, sameString, tokenDigest } from '../identity/secrets.js';
import { IP_INVOICE_LINK, retryAfterSeconds, throttleKeys } from '../identity/throttle.js';
import type { IdentityDeps } from './auth.js';

const HOUR_SECONDS = 3600;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const REFUSED: Readonly<Record<Exclude<providerLinks.SendRefusal, 'too_often'>, ErrorCode>> = {
  not_active: 'LAB_NOT_VERIFIED',
  cancelled: 'INVOICE_STATE_CONFLICT',
  no_address: 'PROVIDER_NO_ADDRESS',
};

export function registerProviderLinkRoutes(
  app: FastifyInstance,
  deps: RouteDeps,
  { keys, email, webUrl }: IdentityDeps,
  storage: FileStorage,
  add: typeof addRoute,
): void {
  const tk = throttleKeys(keys);

  add(app, deps, sendProviderInvoice, async ({ db, params: { providerInvoiceId } }) => {
    const pdf = await invoiceDocuments.invoiceFile(db, 'provider', providerInvoiceId);
    if (pdf === 'missing') throw new AppError('NOT_FOUND');
    if (pdf === 'not_active') throw new AppError('LAB_NOT_VERIFIED');
    if (pdf === 'preparing') return { state: 'preparing' as const };
    const token = newToken();
    const sent = await providerLinks.sendLink(db, {
      providerInvoiceId,
      fileId: pdf.fileId,
      tokenHash: tokenDigest(token),
    });
    if (sent === 'too_often') {
      throw new AppError('RATE_LIMITED', undefined, { retryAfter: HOUR_SECONDS });
    }
    if (typeof sent === 'string') throw new AppError(REFUSED[sent]);
    const until = sent.expiresAt.toISOString();
    await email.identityFromLab(db, {
      kind: 'provider_invoice_link',
      to: sent.sentTo,
      labName: sent.labName,
      providerName: sent.providerName,
      invoiceNumber: sent.invoiceNumber,
      period: [sent.periodFrom, sent.periodTo],
      // After the "#", so it never reaches a server or its log.
      link: `${webUrl}/invoice#${token}`,
      until,
    });
    return { state: 'sent' as const, to: sent.sentTo, until };
  });

  /**
   * Counts the request, finds the lab of the token, and holds the link for work. What work
   * returns is saved, so a wrong code stays counted: it must return and never throw.
   */
  const withLink = async <T>(
    request: FastifyRequest,
    token: string,
    work: (db: TenantDb, link: providerLinks.OpenLink, labId: string) => Promise<T | null>,
  ): Promise<T> => {
    const { wait, at } = await deps.database.withIdentity(request.id, async (s) => {
      // Counted first, whatever the token looks like.
      const tries = await s.throttleHit(tk.ipInvoiceLink(request.ip), IP_INVOICE_LINK);
      const seconds = retryAfterSeconds(tries.notBefore, new Date());
      const found =
        seconds === 0 && TOKEN.test(token) ? await s.providerInvoiceLink(tokenDigest(token)) : null;
      return { wait: seconds, at: found };
    });
    if (wait > 0) throw new AppError('RATE_LIMITED', undefined, { retryAfter: wait });
    const answer =
      at &&
      (await deps.database.withVisitor(
        { tenantId: at.tenantId, requestId: request.id },
        async (db) => {
          const link = await providerLinks.holdLink(db, at.linkId);
          return link && work(db, link, at.tenantId);
        },
      ));
    if (answer === null) throw new AppError('NOT_FOUND');
    return answer;
  };

  const codeHash = (linkId: string, code: string): string =>
    keys.mac('invoice-code', `${linkId}\n${code}`);

  const pdfOf = async (db: TenantDb, link: providerLinks.OpenLink, labId: string) => {
    const file = await files.getFile(db, link.fileId);
    if (!file) throw new AppError('NOT_FOUND');
    await files.recordDownload(db, file.id, file.kind);
    return downloadLink(storage, labId, file).url;
  };

  add(app, deps, openInvoiceLink, ({ body, request }) =>
    withLink(request, body.token, (_db, link) =>
      Promise.resolve(
        link.opened
          ? null
          : {
              laboratory: link.labName,
              until: link.expiresAt.toISOString(),
              codesLeft: providerLinks.LINK_CODES - link.codeSends,
            },
      ),
    ),
  );

  add(app, deps, sendInvoiceCode, ({ body, request }) =>
    withLink(request, body.token, async (db, link) => {
      if (link.opened) return null;
      const codesLeft = providerLinks.LINK_CODES - link.codeSends;
      if (codesLeft === 0 || link.codeWaitSeconds > 0) {
        return { sent: false, codesLeft, waitSeconds: link.codeWaitSeconds };
      }
      const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
      await providerLinks.newCode(db, link.id, codeHash(link.id, code), request.ip);
      await email.identityFromLab(db, {
        kind: 'provider_invoice_code',
        to: link.sentTo,
        invoiceNumber: link.invoiceNumber,
        code,
      });
      return {
        sent: true,
        codesLeft: codesLeft - 1,
        waitSeconds: providerLinks.CODE_WAIT_SECONDS,
      };
    }),
  );

  add(app, deps, unlockInvoiceLink, ({ body, request }) =>
    withLink(request, body.token, async (db, link, labId) => {
      if (link.opened) return null;
      if (link.codeHash === null) return { state: 'expired' as const };
      // Counted before it is looked at, and the link is held: no extra try for two at once.
      const tries = await providerLinks.countTry(db, link.id, request.ip);
      if (!sameString(link.codeHash, codeHash(link.id, body.code))) {
        const triesLeft = providerLinks.LINK_TRIES - tries;
        if (triesLeft <= 0) await providerLinks.endAfterTries(db, link.id);
        return { state: 'wrong' as const, triesLeft };
      }
      const grant = newToken();
      const { until } = await providerLinks.openLink(db, link.id, tokenDigest(grant));
      return {
        state: 'open' as const,
        laboratory: link.labName,
        invoiceNumber: link.invoiceNumber,
        grant,
        url: await pdfOf(db, link, labId),
        downloadsLeft: providerLinks.LINK_DOWNLOADS - 1,
        until: until.toISOString(),
      };
    }),
  );

  add(app, deps, downloadInvoiceAgain, ({ body, request }) =>
    withLink(request, body.token, async (db, link, labId) => {
      if (
        !link.opened ||
        link.downloads >= providerLinks.LINK_DOWNLOADS ||
        !sameString(link.opened.grantHash, tokenDigest(body.grant))
      ) {
        return null;
      }
      await providerLinks.countDownload(db, link.id, request.ip);
      return {
        url: await pdfOf(db, link, labId),
        downloadsLeft: providerLinks.LINK_DOWNLOADS - link.downloads - 1,
        until: link.opened.until.toISOString(),
      };
    }),
  );
}
