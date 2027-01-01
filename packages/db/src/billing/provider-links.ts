// Sending a provider its invoice: the link and its code (P1-13e, migration 0044).
// REQ-PRV-05, D-120, architecture/25, security/50. Every function takes the TenantDb of a
// withTenant() or withVisitor() transaction. The limits are the database's too.
import { sql } from 'drizzle-orm';
import { brokenConstraint } from '../client/errors.js';
import type { TenantDb } from '../tenant/with-tenant.js';

/** As the table's checks have them. */
export const LINK_CODES = 3;
export const LINK_TRIES = 5;
export const LINK_DOWNLOADS = 5;
export const CODE_WAIT_SECONDS = 60;

export interface SentLink {
  readonly id: string;
  readonly sentTo: string;
  readonly expiresAt: Date;
  readonly labName: string;
  readonly providerName: string;
  readonly invoiceNumber: string;
  readonly periodFrom: string;
  readonly periodTo: string;
}
export type SendRefusal = 'not_active' | 'cancelled' | 'no_address' | 'too_often';
const REFUSALS: Readonly<Record<string, SendRefusal>> = {
  provider_invoice_links_lab_active: 'not_active',
  provider_invoice_links_cancelled: 'cancelled',
  provider_invoice_links_no_address: 'no_address',
  provider_invoice_links_too_often: 'too_often',
};

/**
 * A new link for the PDF fileId, which ends the one before. A refusal: the transaction
 * can't go on.
 */
export async function sendLink(
  tx: TenantDb,
  o: {
    readonly providerInvoiceId: string;
    readonly fileId: string;
    readonly tokenHash: string;
  },
): Promise<SentLink | SendRefusal> {
  // One at a time, and the provider first: a change of its address takes the same order.
  await tx.execute(
    sql`SELECT 1 FROM app.providers WHERE id = (
          SELECT provider_id FROM app.provider_invoices WHERE id = ${o.providerInvoiceId})
        FOR NO KEY UPDATE`,
  );
  await tx.execute(
    sql`SELECT 1 FROM app.provider_invoices WHERE id = ${o.providerInvoiceId} FOR NO KEY UPDATE`,
  );
  await tx.execute(
    sql`UPDATE app.provider_invoice_links SET ended_why = 'replaced'
         WHERE provider_invoice_id = ${o.providerInvoiceId} AND ended_at IS NULL
           AND (opened_at IS NULL OR grant_expires_at > now())`,
  );
  try {
    const { rows } = await tx.execute<Omit<SentLink, 'expiresAt'> & { expiresAt: string }>(
      sql`WITH l AS (
            INSERT INTO app.provider_invoice_links (tenant_id, provider_invoice_id, document_id,
              sent_to, sent_by, expires_at, token_hash)
            SELECT d.tenant_id, d.provider_invoice_id, d.id, '', app.current_user_id(), now(),
                   ${o.tokenHash}
              FROM app.invoice_documents d
             WHERE d.provider_invoice_id = ${o.providerInvoiceId} AND d.file_id = ${o.fileId}
            RETURNING tenant_id, id, provider_invoice_id, sent_to, expires_at)
          SELECT l.id, l.sent_to AS "sentTo", l.expires_at::text AS "expiresAt",
                 t.name AS "labName", r.name AS "providerName",
                 b.invoice_number AS "invoiceNumber", b.period_from::text AS "periodFrom",
                 b.period_to::text AS "periodTo"
            FROM l
            JOIN app.provider_invoices b ON b.tenant_id = l.tenant_id
             AND b.id = l.provider_invoice_id
            JOIN app.providers r ON r.tenant_id = b.tenant_id AND r.id = b.provider_id
            JOIN app.tenants t ON t.id = l.tenant_id`,
    );
    const [sent] = rows;
    if (!sent) throw new Error('the PDF is of another invoice');
    return { ...sent, expiresAt: new Date(sent.expiresAt) };
  } catch (error) {
    const why = REFUSALS[brokenConstraint(error) ?? ''];
    if (!why) throw error;
    return why;
  }
}

export interface OpenLink {
  readonly id: string;
  readonly labName: string;
  readonly invoiceNumber: string;
  readonly sentTo: string;
  readonly expiresAt: Date;
  /** null: no code was sent, or it is older than 10 minutes. */
  readonly codeHash: string | null;
  readonly codeSends: number;
  readonly codeTries: number;
  /** Before the next code can be sent. */
  readonly codeWaitSeconds: number;
  readonly opened: { readonly grantHash: string; readonly until: Date } | null;
  readonly downloads: number;
  readonly fileId: string;
}

/** The link, held until the transaction ends, so each try is counted. null: over. */
export async function holdLink(tx: TenantDb, linkId: string): Promise<OpenLink | null> {
  // Locked first and read after, so what is read is what the one before left.
  await tx.execute(sql`SELECT 1 FROM app.provider_invoice_links WHERE id = ${linkId} FOR UPDATE`);
  const { rows } = await tx.execute<{
    lab: string;
    number: string;
    sent_to: string;
    expires_at: string;
    code_hash: string | null;
    code_sends: number;
    code_tries: number;
    wait: number;
    grant_hash: string | null;
    grant_expires_at: string | null;
    downloads: number;
    file_id: string;
  }>(
    sql`SELECT t.name AS lab, b.invoice_number AS number, l.sent_to, l.expires_at::text,
               CASE WHEN l.code_sent_at > now() - interval '10 minutes' THEN l.code_hash END
                 AS code_hash,
               l.code_sends, l.code_tries,
               greatest(0, ceil(extract(epoch FROM
                 l.code_sent_at + make_interval(secs => ${CODE_WAIT_SECONDS}) - now())), 0)::int AS wait,
               l.grant_hash, l.grant_expires_at::text, l.downloads, d.file_id
          FROM app.provider_invoice_links l
          JOIN app.provider_invoices b ON b.tenant_id = l.tenant_id
           AND b.id = l.provider_invoice_id
          JOIN app.invoice_documents d ON d.tenant_id = l.tenant_id AND d.id = l.document_id
          JOIN app.tenants t ON t.id = l.tenant_id AND t.status = 'active'
         WHERE l.id = ${linkId} AND l.ended_at IS NULL
           AND CASE WHEN l.opened_at IS NULL THEN l.expires_at ELSE l.grant_expires_at END > now()`,
  );
  const [r] = rows;
  if (!r) return null;
  return {
    id: linkId,
    labName: r.lab,
    invoiceNumber: r.number,
    sentTo: r.sent_to,
    expiresAt: new Date(r.expires_at),
    codeHash: r.code_hash,
    codeSends: r.code_sends,
    codeTries: r.code_tries,
    codeWaitSeconds: r.wait,
    opened:
      r.grant_hash !== null && r.grant_expires_at !== null
        ? { grantHash: r.grant_hash, until: new Date(r.grant_expires_at) }
        : null,
    downloads: r.downloads,
    fileId: r.file_id,
  };
}

/** Another code is on its way. The one before stops. */
export async function newCode(
  tx: TenantDb,
  linkId: string,
  codeHash: string,
  ip: string,
): Promise<void> {
  await tx.execute(
    sql`UPDATE app.provider_invoice_links
           SET code_hash = ${codeHash}, code_sends = code_sends + 1, last_from = ${ip}::inet
         WHERE id = ${linkId}`,
  );
}

/** Call it before looking at the code. Returns how many tries were used. */
export async function countTry(tx: TenantDb, linkId: string, ip: string): Promise<number> {
  const { rows } = await tx.execute<{ code_tries: number }>(
    sql`UPDATE app.provider_invoice_links
           SET code_tries = code_tries + 1, last_from = ${ip}::inet
         WHERE id = ${linkId} RETURNING code_tries`,
  );
  const [r] = rows;
  if (!r) throw new Error('the link is held by this transaction');
  return r.code_tries;
}

export async function endAfterTries(tx: TenantDb, linkId: string): Promise<void> {
  await tx.execute(
    sql`UPDATE app.provider_invoice_links SET ended_why = 'tries' WHERE id = ${linkId}`,
  );
}

/** The right code. The link is used, and grantHash can download again for a while. */
export async function openLink(
  tx: TenantDb,
  linkId: string,
  grantHash: string,
): Promise<{ readonly until: Date }> {
  const { rows } = await tx.execute<{ until: string }>(
    sql`UPDATE app.provider_invoice_links
           SET opened_at = now(), grant_hash = ${grantHash}, grant_expires_at = now(),
               downloads = 1
         WHERE id = ${linkId} RETURNING grant_expires_at::text AS until`,
  );
  const [r] = rows;
  if (!r) throw new Error('the link is held by this transaction');
  return { until: new Date(r.until) };
}

export async function countDownload(tx: TenantDb, linkId: string, ip: string): Promise<void> {
  await tx.execute(
    sql`UPDATE app.provider_invoice_links SET downloads = downloads + 1, last_from = ${ip}::inet
         WHERE id = ${linkId}`,
  );
}
