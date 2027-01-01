// W-35: one invoice to a provider. REQ-PRV-05, REQ-PRV-06, REQ-FIN-06, REQ-ACC-23.
import { downloadProviderInvoice } from '@labflow/contracts';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { priceLabel, type ActiveLab } from '../../shared/data/catalogue.js';
import {
  PROVIDER_INVOICE_STATUS,
  PROVIDER_METHOD,
  providerInvoiceQuery,
  visitsLabel,
  type ProviderInvoice,
} from '../../shared/data/provider-billing.js';
import { daysLabel } from '../../shared/data/providers.js';
import { INVOICE_STATUS } from '../../shared/data/visits.js';
import { call, isApiError } from '../../shared/lib/api.js';
import { daysBetween } from '../../shared/lib/days.js';
import { useCleared, useTitle, useWide } from '../../shared/lib/hooks.js';
import { dayOf } from '../../shared/lib/labels.js';
import { actionError } from '../../shared/lib/step-up.js';
import { Button, LinkButton } from '../../shared/ui/button.js';
import { Badge, Card, ErrorNote, textLink } from '../../shared/ui/surface.js';
import { CancelProviderInvoiceDialog, VoidDialog } from './dialogs.js';
import { DownloadInvoice } from './download.js';
import { SendToProvider, SentLine } from './send-to-provider.js';
import { ChangeSplitDialog, ProviderPaymentPanel } from './provider-payment.js';

type Payment = ProviderInvoice['payments'][number];
type Item = ProviderInvoice['items'][number];

const moment = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
const when = (at: string): string => moment.format(Date.parse(at));
const by = (name: string | null): string => (name === null ? '' : ` by ${name}`);

export function ProviderInvoicePage({
  active: { lab, permissions },
  providerInvoiceId,
}: {
  readonly active: ActiveLab;
  readonly providerInvoiceId: string;
}) {
  useTitle('Provider invoice');
  const cleared = useCleared();
  const query = useQuery({
    ...providerInvoiceQuery(lab.id, providerInvoiceId),
    enabled: !cleared,
  });
  const invoice = cleared ? undefined : query.data;
  const wide = useWide();
  // Phones only look (D-36), and so does a lab that is read only (D-15).
  const works = wide && lab.status === 'active';
  if (invoice) {
    return (
      <Loaded
        labId={lab.id}
        labSlug={lab.slug}
        invoice={invoice}
        gives={lab.status === 'active'}
        prints={wide}
        manages={works && permissions.includes('billing.provider_invoices.manage')}
        voids={works && permissions.includes('billing.payments.void')}
      />
    );
  }
  if (!query.error || cleared) {
    return (
      <p role="status" className="text-muted">
        Loading provider invoice…
      </p>
    );
  }
  if (isApiError(query.error, 'NOT_FOUND')) {
    return <h1 className="text-h1">We can't find that provider invoice</h1>;
  }
  return (
    <>
      <ErrorNote>{actionError(query.error)}</ErrorNote>
      <Button className="self-start" onClick={() => void query.refetch()}>
        Try again
      </Button>
    </>
  );
}

type Open =
  { readonly kind: 'cancel' } | { readonly kind: 'void' | 'split'; readonly payment: Payment };

function Loaded({
  labId,
  labSlug,
  invoice: n,
  gives,
  prints,
  manages,
  voids,
}: {
  readonly labId: string;
  readonly labSlug: string;
  readonly invoice: ProviderInvoice;
  readonly gives: boolean;
  readonly prints: boolean;
  readonly manages: boolean;
  readonly voids: boolean;
}) {
  const [open, setOpen] = useState<Open | null>(null);
  const close = (): void => {
    setOpen(null);
  };
  const status = PROVIDER_INVOICE_STATUS[n.status];
  const live = n.cancelled === null;
  const nothingPaid = Number(n.paid) === 0;
  const pays = manages && live && Number(n.balance) > 0;
  return (
    <>
      <nav aria-label="Breadcrumb" className="break-words text-muted">
        <Link to="/l/$labSlug/finance/providers" params={{ labSlug }} className={textLink}>
          Providers
        </Link>{' '}
        /{' '}
        <Link
          to="/l/$labSlug/finance/providers/$providerId"
          params={{ labSlug, providerId: n.provider.id }}
          className={textLink}
        >
          {n.provider.name}
        </Link>{' '}
        / <span className="font-mono">{n.invoiceNumber}</span>
      </nav>
      {n.cancelled && (
        <p role="status" className="rounded-md bg-sunken px-4 py-3 break-words">
          Cancelled on {when(n.cancelled.at)}
          {by(n.cancelled.by)}: {n.cancelled.reason}
        </p>
      )}
      <section className="flex flex-wrap items-start justify-between gap-4 rounded-lg border border-line bg-surface p-6 shadow-sm">
        <div className="flex min-w-0 flex-1 basis-72 flex-col gap-2">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-h1">
              <span className="font-mono">{n.invoiceNumber}</span>
            </h1>
            <Badge tone={status.tone}>{status.label}</Badge>
            {n.status === 'overdue' && (
              <span className="text-danger">
                Overdue {daysLabel(daysBetween(n.dueDate, n.today))}
              </span>
            )}
          </div>
          <p className="font-medium break-words">{n.provider.name}</p>
          <p className="flex flex-wrap gap-x-5 gap-y-1 text-muted">
            <span>
              {n.periodFrom === n.periodTo
                ? `Visits on ${dayOf(n.periodFrom)}`
                : `Visits ${dayOf(n.periodFrom)} to ${dayOf(n.periodTo)}`}
            </span>
            <span>
              Issued {dayOf(n.issueDate)} · Due {dayOf(n.dueDate)}, pays in{' '}
              {daysLabel(daysBetween(n.issueDate, n.dueDate))}
            </span>
          </p>
          {n.sent && <SentLine sent={n.sent} />}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {manages && live && (
            <SendToProvider
              labId={labId}
              providerId={n.provider.id}
              providerInvoiceId={n.id}
              again={n.sent !== null}
            />
          )}
          {gives && (
            <DownloadInvoice
              labId={labId}
              prints={prints}
              link={(use) =>
                call(downloadProviderInvoice, {
                  params: { labId, providerInvoiceId: n.id },
                  body: { use },
                })
              }
            />
          )}
          {manages && live && nothingPaid && (
            <Button
              variant="dangerOutline"
              onClick={() => {
                setOpen({ kind: 'cancel' });
              }}
            >
              Cancel invoice
            </Button>
          )}
          {manages && live && !nothingPaid && (
            <p className="text-muted">Void its payments first to cancel it.</p>
          )}
        </div>
      </section>
      {/* Beside each other only where the whole table of visits still fits. */}
      <div
        className={
          pays ? 'grid items-start gap-5 min-[1440px]:grid-cols-[minmax(0,1fr)_360px]' : ''
        }
      >
        <div className="flex min-w-0 flex-col gap-5">
          <Visits invoice={n} labSlug={labSlug} />
          <Payments
            invoice={n}
            mayChange={manages && live}
            mayVoid={voids && live}
            onOpen={(kind, payment) => {
              setOpen({ kind, payment });
            }}
          />
        </div>
        {/* A new one after each payment, with what is left to pay. */}
        {pays && <ProviderPaymentPanel key={n.balance} labId={labId} invoice={n} />}
      </div>
      {open?.kind === 'cancel' && (
        <CancelProviderInvoiceDialog
          labId={labId}
          providerInvoiceId={n.id}
          number={n.invoiceNumber}
          visits={n.visits}
          onClose={close}
        />
      )}
      {open?.kind === 'void' && (
        <VoidDialog
          labId={labId}
          payment={open.payment}
          method={PROVIDER_METHOD[open.payment.method].label}
          onClose={close}
        />
      )}
      {open?.kind === 'split' && (
        <ChangeSplitDialog labId={labId} invoice={n} payment={open.payment} onClose={close} />
      )}
    </>
  );
}

function Visits({
  invoice: n,
  labSlug,
}: {
  readonly invoice: ProviderInvoice;
  readonly labSlug: string;
}) {
  const wide = useWide();
  const cell = 'px-3 py-3 first:pl-4 last:pr-4 align-top';
  const link = (i: Item) => (
    <Link
      to="/l/$labSlug/finance/invoices/$invoiceId"
      params={{ labSlug, invoiceId: i.invoiceId }}
      className={`font-mono whitespace-nowrap ${textLink}`}
    >
      {i.invoiceNumber}
    </Link>
  );
  const chip = (i: Item) => {
    if (n.cancelled) return null;
    const paid = Number(i.paid);
    const s =
      INVOICE_STATUS[paid === 0 ? 'sent' : paid < Number(i.total) ? 'partially_paid' : 'paid'];
    return <Badge tone={s.tone}>{s.label}</Badge>;
  };
  const tests = (i: Item) => i.tests.map((t) => t.name).join(', ');
  const total = (
    <div className="flex items-baseline justify-between gap-4 rounded-sm bg-primary-subtle px-4 py-2 font-semibold text-primary-strong">
      <span>Total, {visitsLabel(n.visits)}</span>
      <span className="font-mono">{priceLabel(n.total)}</span>
    </div>
  );
  return (
    <Card title="Visits on this invoice">
      {wide ? (
        <div className="relative overflow-x-auto">
          <table aria-label="Visits" className="w-full min-w-[680px] border-collapse text-left">
            <thead>
              <tr className="border-b border-line">
                {['Patient', 'Patient invoice', 'Tests', 'Amount', 'Paid so far', 'Status'].map(
                  (name) => (
                    <th
                      key={name}
                      scope="col"
                      className={`text-small text-subtle ${cell} ${name === 'Amount' || name === 'Paid so far' ? 'text-right' : ''}`}
                    >
                      {name}
                    </th>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {n.items.map((i) => (
                <tr key={i.invoiceId} className="border-b border-line last:border-0">
                  <td className={`break-words ${cell}`}>
                    <span className="block font-medium">{i.patient.fullName}</span>
                    <span className="font-mono whitespace-nowrap text-muted">
                      {i.patient.patientNumber}
                    </span>
                  </td>
                  <td className={cell}>
                    {link(i)}
                    <span className="block whitespace-nowrap text-muted">{dayOf(i.date)}</span>
                  </td>
                  <td className={`break-words ${cell}`}>{tests(i)}</td>
                  <td className={`text-right font-mono whitespace-nowrap ${cell}`}>
                    {priceLabel(i.total)}
                  </td>
                  <td className={`text-right font-mono whitespace-nowrap ${cell}`}>
                    {priceLabel(i.paid)}
                  </td>
                  <td className={cell}>{chip(i)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <ul aria-label="Visits" className="flex flex-col">
          {n.items.map((i) => (
            <li
              key={i.invoiceId}
              className="flex items-start justify-between gap-4 border-b border-line py-3 last:border-0"
            >
              <div className="min-w-0 break-words">
                <p className="font-medium">{i.patient.fullName}</p>
                <p className="text-muted">
                  {link(i)}, {dayOf(i.date)}
                </p>
                <p>{tests(i)}</p>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1">
                <span className="font-mono">{priceLabel(i.total)}</span>
                {chip(i)}
              </div>
            </li>
          ))}
        </ul>
      )}
      {total}
    </Card>
  );
}

function Payments({
  invoice: n,
  mayChange,
  mayVoid,
  onOpen,
}: {
  readonly invoice: ProviderInvoice;
  readonly mayChange: boolean;
  readonly mayVoid: boolean;
  readonly onOpen: (kind: 'void' | 'split', payment: Payment) => void;
}) {
  const owes = Number(n.balance) > 0;
  const sum = 'flex items-baseline justify-between gap-4 px-4 py-2';
  return (
    <Card title="Payments">
      {n.payments.length === 0 ? (
        <p className="text-muted">No payments yet.</p>
      ) : (
        <ul aria-label="Payments" className="flex flex-col">
          {n.payments.map((p) => (
            <li
              key={p.id}
              className="flex items-start justify-between gap-4 border-b border-line px-4 py-3 last:border-0"
            >
              <div className="min-w-0 break-words">
                <p className={p.voided ? 'text-muted line-through' : 'font-medium'}>
                  {PROVIDER_METHOD[p.method].label} <span className="font-mono">{p.reference}</span>
                </p>
                <p className="text-muted">
                  Paid {dayOf(p.paidOn)}. Recorded {when(p.recordedAt)}
                  {by(p.recordedBy)}
                </p>
                {p.splitChanged && (
                  <p className="text-muted">
                    Split changed {when(p.splitChanged.at)}
                    {by(p.splitChanged.by)}: {p.splitChanged.reason}
                  </p>
                )}
                {p.voided && (
                  <p>
                    Voided{by(p.voided.by)}: {p.voided.reason}
                  </p>
                )}
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1">
                <span className={`font-mono ${p.voided ? 'text-muted line-through' : ''}`}>
                  {priceLabel(p.amount)}
                </span>
                {!p.voided && (
                  <span className="flex gap-3">
                    {mayChange && n.items.length > 1 && (
                      <LinkButton
                        aria-label={`Change split of ${priceLabel(p.amount)}`}
                        onClick={() => {
                          onOpen('split', p);
                        }}
                      >
                        Change split
                      </LinkButton>
                    )}
                    {mayVoid && (
                      <LinkButton
                        danger
                        aria-label={`Void payment of ${priceLabel(p.amount)}`}
                        onClick={() => {
                          onOpen('void', p);
                        }}
                      >
                        Void
                      </LinkButton>
                    )}
                  </span>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {n.cancelled === null && (
        <dl className="flex flex-col">
          <div className={sum}>
            <dt>Paid</dt>
            <dd className="font-mono">{priceLabel(n.paid)}</dd>
          </div>
          <div
            className={`${sum} rounded-sm font-semibold ${owes ? 'bg-badge-red-bg text-badge-red-fg' : 'bg-badge-green-bg text-badge-green-fg'}`}
          >
            <dt>{owes ? 'Balance due' : 'Paid in full'}</dt>
            <dd className="font-mono">{priceLabel(n.balance)}</dd>
          </div>
        </dl>
      )}
    </Card>
  );
}
