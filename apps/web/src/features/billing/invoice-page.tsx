// W-15: one patient invoice. REQ-FIN-02, REQ-FIN-04 to 07, REQ-PRV-02, REQ-PRV-04.
// Emailing an invoice to a patient is not in Phase 1 (security/57).
import { downloadInvoice, type ProviderPaymentMethod } from '@labflow/contracts';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Pencil } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import {
  invoiceQuery,
  METHOD,
  plainAmount,
  plusDays,
  type Invoice,
} from '../../shared/data/billing.js';
import { priceLabel, type ActiveLab } from '../../shared/data/catalogue.js';
import { INVOICE_STATUS } from '../../shared/data/visits.js';
import { call, isApiError } from '../../shared/lib/api.js';
import { useCleared, useTitle, useWide } from '../../shared/lib/hooks.js';
import { dayOf } from '../../shared/lib/labels.js';
import { actionError } from '../../shared/lib/step-up.js';
import { Button, LinkButton } from '../../shared/ui/button.js';
import { Badge, Card, ErrorNote, QuietNote, textLink } from '../../shared/ui/surface.js';
import { DownloadInvoice } from './download.js';
import { CancelInvoiceDialog, DiscountDialog, PriceDialog, VoidDialog } from './dialogs.js';
import { PayerDialog } from './payer-dialog.js';
import { PaymentPanel } from './payment-panel.js';

type Line = Invoice['lines'][number];
type Payment = Invoice['payments'][number];

const moment = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
const when = (at: string): string => moment.format(Date.parse(at));
const by = (name: string | null): string => (name === null ? '' : ` by ${name}`);

export function InvoicePage({
  active: { lab, permissions },
  invoiceId,
}: {
  readonly active: ActiveLab;
  readonly invoiceId: string;
}) {
  // Never the name: titles stay in the browser's history.
  useTitle('Invoice');
  const cleared = useCleared();
  const query = useQuery({ ...invoiceQuery(lab.id, invoiceId), enabled: !cleared });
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
        verified={lab.status !== 'pending_review'}
        gives={lab.status === 'active'}
        prints={wide}
        seesProvider={permissions.includes('providers.read')}
        may={{
          adjust: works && permissions.includes('billing.adjust'),
          record: works && permissions.includes('billing.payments.record'),
          void: works && permissions.includes('billing.payments.void'),
          cancel: works && permissions.includes('billing.cancel'),
        }}
      />
    );
  }
  if (!query.error || cleared) {
    return (
      <p role="status" className="text-muted">
        Loading invoice…
      </p>
    );
  }
  if (isApiError(query.error, 'NOT_FOUND')) {
    return <h1 className="text-h1">We can't find that invoice</h1>;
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
  | { readonly kind: 'price'; readonly line: Line }
  | { readonly kind: 'void'; readonly payment: Payment }
  | { readonly kind: 'discount' | 'cancel' | 'payer' };

function Loaded({
  labId,
  labSlug,
  invoice: n,
  verified,
  gives,
  prints,
  seesProvider,
  may,
}: {
  readonly labId: string;
  readonly labSlug: string;
  readonly invoice: Invoice;
  /** Only a verified lab gives out invoices (D-02), and only while it is active (D-15). */
  readonly verified: boolean;
  readonly gives: boolean;
  readonly prints: boolean;
  readonly seesProvider: boolean;
  readonly may: Readonly<Record<'adjust' | 'record' | 'void' | 'cancel', boolean>>;
}) {
  const [open, setOpen] = useState<Open | null>(null);
  const close = (): void => {
    setOpen(null);
  };
  const status = INVOICE_STATUS[n.status];
  const nothingPaid = Number(n.paid) === 0;
  const owes = Number(n.balance) > 0;
  // Only the server knows for sure. This hides what it would refuse.
  const changeable = nothingPaid && n.cancelled === null && n.providerInvoice === null;
  const adjusts = may.adjust && changeable;
  const pays = may.record && n.billTo === null && n.cancelled === null && owes;
  const dialog = { labId, invoiceId: n.id, onClose: close };
  return (
    <>
      <nav aria-label="Breadcrumb" className="text-muted">
        <Link to="/l/$labSlug/finance/invoices" params={{ labSlug }} className={textLink}>
          Invoices
        </Link>{' '}
        / <span className="font-mono">{n.invoiceNumber}</span>
      </nav>
      {!verified && <QuietNote>Invoice PDFs can't be made until your lab is verified.</QuietNote>}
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
          </div>
          <p className="break-words">
            <Link
              to="/l/$labSlug/patients/$patientId"
              params={{ labSlug, patientId: n.patient.id }}
              className={textLink}
            >
              {n.patient.fullName}
            </Link>{' '}
            <span className="font-mono text-muted">{n.patient.patientNumber}</span>
          </p>
          <p className="break-words text-muted">
            {n.billTo === null ? (
              'Cash visit'
            ) : (
              <>
                Credit visit, billed to{' '}
                {seesProvider ? (
                  <Link
                    to="/l/$labSlug/finance/providers/$providerId"
                    params={{ labSlug, providerId: n.billTo.providerId }}
                    className={textLink}
                  >
                    {n.billTo.name}
                  </Link>
                ) : (
                  n.billTo.name
                )}
                {n.billTo.memberNumber !== null && (
                  <>
                    , member number <span className="font-mono">{n.billTo.memberNumber}</span>
                  </>
                )}
              </>
            )}{' '}
            {adjusts && (
              <>
                <span aria-hidden>· </span>
                <LinkButton
                  aria-label="Change who pays"
                  onClick={() => {
                    setOpen({ kind: 'payer' });
                  }}
                >
                  Change
                </LinkButton>
              </>
            )}
          </p>
          {n.providerInvoice && (
            <p className="text-muted">
              On provider invoice{' '}
              {n.billTo ? (
                <Link
                  to="/l/$labSlug/finance/providers/$providerId/invoices/$prvId"
                  params={{
                    labSlug,
                    providerId: n.billTo.providerId,
                    prvId: n.providerInvoice.id,
                  }}
                  className={`font-mono ${textLink}`}
                >
                  {n.providerInvoice.invoiceNumber}
                </Link>
              ) : (
                <span className="font-mono">{n.providerInvoice.invoiceNumber}</span>
              )}
            </p>
          )}
          {n.payerChanged && (
            <p className="break-words text-muted">
              Changed from {n.payerChanged.from ?? 'cash'}
              {by(n.payerChanged.by)}: {n.payerChanged.reason}
            </p>
          )}
          <p className="flex flex-wrap gap-x-5 gap-y-1 text-muted">
            <span>Issued {dayOf(n.issueDate)}</span>
            {n.dueDate !== null && <span>Due {dayOf(n.dueDate)}</span>}
            {n.status === 'overdue' && n.dueDate !== null && (
              <span className="text-danger">Overdue since {dayOf(plusDays(n.dueDate, 1))}</span>
            )}
            <span>
              Visit{' '}
              <Link
                to="/l/$labSlug/visits/$visitId"
                params={{ labSlug, visitId: n.visit.id }}
                className={`font-mono ${textLink}`}
              >
                {n.visit.visitNumber}
              </Link>
            </span>
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {gives && (
            <DownloadInvoice
              labId={labId}
              prints={prints}
              link={(use) =>
                call(downloadInvoice, { params: { labId, invoiceId: n.id }, body: { use } })
              }
            />
          )}
          {may.cancel && changeable && (
            <Button
              variant="dangerOutline"
              onClick={() => {
                setOpen({ kind: 'cancel' });
              }}
            >
              Cancel invoice
            </Button>
          )}
        </div>
      </section>
      <div className={pays ? 'grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_360px]' : ''}>
        <div className="flex min-w-0 flex-col gap-5">
          <Tests
            invoice={n}
            adjusts={adjusts}
            locked={may.adjust && (!nothingPaid || n.providerInvoice !== null)}
            onPrice={(line) => {
              setOpen({ kind: 'price', line });
            }}
            onDiscount={() => {
              setOpen({ kind: 'discount' });
            }}
          />
          <Payments
            invoice={n}
            mayVoid={may.void}
            onVoid={(payment) => {
              setOpen({ kind: 'void', payment });
            }}
          />
        </div>
        {/* A new one after each payment, with what is left to pay. */}
        {pays && <PaymentPanel key={n.balance} labId={labId} invoice={n} />}
      </div>
      {open?.kind === 'price' && <PriceDialog {...dialog} line={open.line} />}
      {open?.kind === 'discount' && <DiscountDialog {...dialog} discount={n.discount} />}
      {open?.kind === 'payer' && (
        <PayerDialog labId={labId} invoice={n} seesProviders={seesProvider} onClose={close} />
      )}
      {open?.kind === 'void' && (
        <VoidDialog {...dialog} payment={open.payment} method={METHOD[open.payment.method].label} />
      )}
      {open?.kind === 'cancel' && <CancelInvoiceDialog {...dialog} number={n.invoiceNumber} />}
    </>
  );
}

function Sum({
  label,
  money,
  end,
  className = '',
}: {
  readonly label: ReactNode;
  readonly money: string;
  readonly end?: ReactNode;
  readonly className?: string;
}) {
  return (
    <div className={`flex items-baseline justify-between gap-4 px-4 py-2 ${className}`}>
      <dt className="min-w-0 break-words">
        {label} {end}
      </dt>
      <dd className="shrink-0 font-mono">{money}</dd>
    </div>
  );
}

function Tests({
  invoice: n,
  adjusts,
  locked,
  onPrice,
  onDiscount,
}: {
  readonly invoice: Invoice;
  readonly adjusts: boolean;
  /** They could change prices, if nothing were paid (D-114). */
  readonly locked: boolean;
  readonly onPrice: (line: Line) => void;
  readonly onDiscount: () => void;
}) {
  const categories = [...new Set(n.lines.map((l) => l.category))];
  const d = n.discount;
  return (
    <Card title="Tests">
      {categories.map((category) => (
        <div key={category}>
          <h3 className="rounded-sm bg-primary-subtle px-4 py-2 font-medium break-words text-primary-strong">
            {category}
          </h3>
          <ul aria-label={category} className="flex flex-col">
            {n.lines
              .filter((l) => l.category === category)
              .map((l) => (
                <li
                  key={l.id}
                  className="flex items-start justify-between gap-4 border-b border-line px-4 py-3 last:border-0"
                >
                  <div className="min-w-0">
                    <p className="break-words">
                      <span className={l.cancelled ? 'text-muted line-through' : 'font-medium'}>
                        {l.name}
                      </span>{' '}
                      <span className="font-mono text-muted">{l.code}</span>{' '}
                      {l.isPackage && <Badge tone="violet">Package</Badge>}{' '}
                      {l.cancelled && <Badge tone="neutral">Cancelled</Badge>}
                    </p>
                    {l.changed && (
                      <p className="break-words text-muted">
                        Price changed{by(l.changed.by)}: {l.changed.reason}
                      </p>
                    )}
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-x-2 font-mono sm:flex-row sm:items-center">
                    {l.changed && (
                      <s className="text-muted">
                        <span className="sr-only">Catalogue price </span>
                        {priceLabel(l.listPrice)}
                      </s>
                    )}
                    <span className={l.cancelled ? 'text-muted line-through' : ''}>
                      {priceLabel(l.price)}
                    </span>
                    {adjusts && !l.cancelled && (
                      <button
                        type="button"
                        aria-label={`Change price of ${l.name}`}
                        onClick={() => {
                          onPrice(l);
                        }}
                        className="grid size-9 place-items-center rounded-sm text-muted hover:bg-sunken hover:text-ink"
                      >
                        <Pencil aria-hidden className="size-4" />
                      </button>
                    )}
                  </div>
                </li>
              ))}
          </ul>
        </div>
      ))}
      {locked && (
        <p className="text-muted">
          {n.providerInvoice === null
            ? 'Prices are locked because a payment is recorded. Void the payment first to change them.'
            : 'Prices are locked because this visit is on a provider invoice. Cancel that one first to change them.'}
        </p>
      )}
      <dl className="flex flex-col">
        <Sum label="Subtotal" money={priceLabel(n.subtotal)} />
        {(d !== null || adjusts) && (
          <Sum
            label={
              d === null
                ? 'No discount'
                : `Discount: ${d.kind === 'percent' ? `${plainAmount(d.value)}%` : priceLabel(d.value)}, ${d.label}`
            }
            money={d === null ? '' : `− ${priceLabel(d.amount)}`}
            end={
              adjusts && (
                <LinkButton
                  aria-label={d ? 'Change discount' : 'Add discount'}
                  onClick={onDiscount}
                >
                  {d ? 'Change' : 'Add'}
                </LinkButton>
              )
            }
          />
        )}
        <Sum
          label="Total"
          money={priceLabel(n.total)}
          className={`rounded-sm bg-primary-subtle font-semibold text-primary-strong ${n.cancelled && Number(n.total) > 0 ? 'line-through' : ''}`}
        />
      </dl>
    </Card>
  );
}

const PROVIDER_METHOD: Readonly<Record<ProviderPaymentMethod, string>> = {
  cheque: 'cheque',
  bank: 'bank transfer',
  mpesa: 'M-Pesa',
};

function Payments({
  invoice: n,
  mayVoid,
  onVoid,
}: {
  readonly invoice: Invoice;
  readonly mayVoid: boolean;
  readonly onVoid: (payment: Payment) => void;
}) {
  return (
    <Card title="Payments">
      {n.providerPayments.length > 0 ? (
        <ul aria-label="Payments" className="flex flex-col">
          {n.providerPayments.map((p) => (
            <li
              key={p.id}
              className="flex items-start justify-between gap-4 border-b border-line px-4 py-3 last:border-0"
            >
              <div className="min-w-0 break-words">
                <p className="font-medium">
                  From <span className="font-mono">{p.invoiceNumber}</span>,{' '}
                  {PROVIDER_METHOD[p.method]} <span className="font-mono">{p.reference}</span>
                </p>
                <p className="text-muted">
                  Paid {dayOf(p.paidOn)}
                  {p.by !== null && `. Recorded by ${p.by}`}
                  {p.splitChangedBy !== null && `. Split changed by ${p.splitChangedBy}`}
                </p>
              </div>
              <span className="shrink-0 font-mono">{priceLabel(p.amount)}</span>
            </li>
          ))}
        </ul>
      ) : n.payments.length === 0 ? (
        <p className="text-muted">
          {n.billTo === null ? 'No payments yet.' : `${n.billTo.name} pays for this visit.`}
        </p>
      ) : (
        <ul aria-label="Payments" className="flex flex-col">
          {n.payments.map((p) => (
            <li
              key={p.id}
              className="flex items-start justify-between gap-4 border-b border-line px-4 py-3 last:border-0"
            >
              <div className="min-w-0 break-words">
                <p className={p.voided ? 'text-muted line-through' : 'font-medium'}>
                  {METHOD[p.method].label}
                  {p.reference !== null && (
                    <>
                      {' '}
                      <span className="font-mono">{p.reference}</span>
                    </>
                  )}
                </p>
                <p className="text-muted">
                  Paid {dayOf(p.paidOn)}. Recorded {when(p.recordedAt)}
                  {by(p.recordedBy)}
                </p>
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
                {mayVoid && !p.voided && (
                  <LinkButton
                    danger
                    aria-label={`Void payment of ${priceLabel(p.amount)}`}
                    onClick={() => {
                      onVoid(p);
                    }}
                  >
                    Void
                  </LinkButton>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {n.cancelled === null && (
        <dl className="flex flex-col">
          <Sum label="Paid" money={priceLabel(n.paid)} />
          {Number(n.balance) > 0 ? (
            <Sum
              label="Balance due"
              money={priceLabel(n.balance)}
              className="rounded-sm bg-badge-red-bg font-semibold text-badge-red-fg"
            />
          ) : (
            <Sum
              label="Paid in full"
              money={priceLabel(n.balance)}
              className="rounded-sm bg-badge-green-bg font-semibold text-badge-green-fg"
            />
          )}
        </dl>
      )}
    </Card>
  );
}
