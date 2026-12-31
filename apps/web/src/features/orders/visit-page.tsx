// W-06: the visit as it was saved, right after confirming and any time later. REQ-ORD-03, REQ-ORD-04, D-105.
// Prices and payments are on the invoice's own page (W-15).
import { useQuery } from '@tanstack/react-query';
import { Link, useRouterState } from '@tanstack/react-router';
import { CircleCheck } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { dayTitle, nextBooking, patientBookingsQuery } from '../../shared/data/bookings.js';
import { priceLabel, type ActiveLab } from '../../shared/data/catalogue.js';
import { INVOICE_STATUS, visitQuery, type Visit } from '../../shared/data/visits.js';
import { isApiError } from '../../shared/lib/api.js';
import { useCleared, useTitle, useWide } from '../../shared/lib/hooks.js';
import { downloadLabels } from '../../shared/lib/label.js';
import { dayOf } from '../../shared/lib/labels.js';
import { actionError } from '../../shared/lib/step-up.js';
import { Button, buttonClass, LinkButton } from '../../shared/ui/button.js';
import { Badge, Card, ErrorNote, textLink, WarnNote } from '../../shared/ui/surface.js';
import { toast } from '../../shared/ui/toast.js';
import { CancelOrderDialog } from './cancel-order.js';
import { countOf } from './cart.js';
import { PastForms } from './erase-form.js';
import { VisitRequestForm } from './request-form.js';

declare module '@tanstack/react-router' {
  interface HistoryState {
    /** Set by the order page only, so opening a visit later never looks like a new order. */
    confirmed?: boolean;
    /** The order was saved, but the photo of the request form was not. */
    formFailed?: boolean;
  }
}

const moment = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' });

export function VisitPage({
  active: { lab, permissions },
  visitId,
  report,
}: {
  readonly active: ActiveLab;
  readonly visitId: string;
  /** The issued report. The router puts it here: it is another feature. */
  readonly report: ReactNode;
}) {
  // Never the name: titles stay in the browser's history.
  useTitle('Visit');
  const cleared = useCleared();
  const { data, error, refetch } = useQuery({ ...visitQuery(lab.id, visitId), enabled: !cleared });
  const visit = cleared ? undefined : data;
  if (visit) {
    return (
      <Confirmed
        labId={lab.id}
        labSlug={lab.slug}
        visit={visit}
        report={report}
        mayCancel={lab.status === 'active' && permissions.includes('orders.cancel')}
        mayAttach={lab.status === 'active' && permissions.includes('orders.create')}
        seesForm={permissions.includes('orders.create') || permissions.includes('results.read')}
        seesInvoice={permissions.includes('billing.read')}
        seesBookings={permissions.includes('bookings.read')}
        seesPastForms={permissions.includes('orders.erase_form')}
        active={lab.status === 'active'}
      />
    );
  }
  if (!error || cleared) {
    return (
      <p role="status" className="text-muted">
        Loading visit…
      </p>
    );
  }
  if (isApiError(error, 'NOT_FOUND')) return <h1 className="text-h1">We can't find that visit</h1>;
  return (
    <>
      <ErrorNote>{actionError(error)}</ErrorNote>
      <Button className="self-start" onClick={() => void refetch()}>
        Try again
      </Button>
    </>
  );
}

function Tile({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-lg border border-line bg-surface px-5 py-4 shadow-sm">
      <dt className="text-muted">{title}</dt>
      <dd className="flex flex-col items-start gap-1">{children}</dd>
    </div>
  );
}

function Confirmed({
  labId,
  labSlug,
  visit: v,
  report,
  mayCancel,
  mayAttach,
  seesForm,
  seesPastForms,
  active,
  seesInvoice,
  seesBookings,
}: {
  readonly labId: string;
  readonly labSlug: string;
  readonly visit: Visit;
  readonly report: ReactNode;
  readonly mayCancel: boolean;
  readonly mayAttach: boolean;
  /** A form can hold clinical notes, so not Finance. */
  readonly seesForm: boolean;
  /** A Lab Admin (D-116). */
  readonly seesPastForms: boolean;
  readonly active: boolean;
  readonly seesInvoice: boolean;
  readonly seesBookings: boolean;
}) {
  const wide = useWide();
  const live = v.orders.filter((o) => o.cancelled === null);
  const [cancelling, setCancelling] = useState<Visit['orders'][number] | null>(null);
  // Only the server knows for sure. This hides what it would refuse (D-114).
  const paid = Number(v.invoice.paid) > 0;
  const justNow = useRouterState({ select: (s) => s.location.state.confirmed === true });
  const confirmed = justNow && live.length > 0;
  const formFailed = useRouterState({ select: (s) => s.location.state.formFailed === true });
  const tests = live.flatMap((o) => o.tests);
  const status = INVOICE_STATUS[v.invoice.status];
  const bookings = useQuery({
    ...patientBookingsQuery(labId, v.patient.id),
    enabled: seesBookings,
  });
  const next = bookings.data && nextBooking(bookings.data);
  const place = { labSlug, patientId: v.patient.id };
  const labels = (): void => {
    // One tube for each kind of specimen.
    const kinds = [...new Set(tests.map((t) => t.specimen))];
    downloadLabels(
      v.patient.id,
      ...kinds.map((k) => [v.patient.patientNumber, k, v.visitNumber] as const),
    ).catch(() => {
      toast("We couldn't make the labels. Try again.");
    });
  };
  return (
    <>
      <nav aria-label="Breadcrumb">
        <Link to="/l/$labSlug/patients" params={{ labSlug }} className={textLink}>
          Patients
        </Link>
        <span className="text-muted"> / </span>
        <Link to="/l/$labSlug/patients/$patientId" params={place} className={textLink}>
          {v.patient.fullName}
        </Link>
        <span className="text-muted"> / Visit</span>
      </nav>
      <div className="flex items-center gap-4">
        {confirmed && (
          <span className="grid size-12 shrink-0 place-items-center rounded-full bg-badge-green-bg text-badge-green-fg">
            <CircleCheck aria-hidden className="size-7" />
          </span>
        )}
        <div className="min-w-0">
          <h1 className="text-h1">{confirmed ? 'Order confirmed' : `Visit ${v.visitNumber}`}</h1>
          <p className="break-words text-muted">
            {v.patient.fullName}
            {confirmed && (
              <>
                {' '}
                · <span className="font-mono">{v.visitNumber}</span>
              </>
            )}
          </p>
          {!confirmed && (
            <p className="break-words text-muted">
              Ordered {moment.format(Date.parse(v.openedAt))}
              {v.openedBy !== null && ` by ${v.openedBy}`}
            </p>
          )}
        </div>
      </div>
      {formFailed && v.requestForm === null && (
        <WarnNote>
          The order is saved, but the photo of the request form isn't. Attach it again below.
        </WarnNote>
      )}
      <dl className="grid gap-3 md:grid-cols-3">
        <Tile title="Invoice">
          <span className="text-h3">
            {seesInvoice ? (
              <Link
                to="/l/$labSlug/finance/invoices/$invoiceId"
                params={{ labSlug, invoiceId: v.invoice.id }}
                className={`font-mono ${textLink}`}
              >
                {v.invoice.invoiceNumber}
              </Link>
            ) : (
              <span className="font-mono">{v.invoice.invoiceNumber}</span>
            )}
          </span>
          <Badge tone={status.tone}>{status.label}</Badge>
        </Tile>
        <Tile title="Total">
          <span className="text-h3">
            <span className="font-mono">{priceLabel(v.invoice.total)}</span>
          </span>
          <span className="max-w-full break-words text-muted">
            {v.billTo
              ? `Billed to ${v.billTo.name}`
              : v.invoice.dueDate !== null && `Due ${dayOf(v.invoice.dueDate)}`}
          </span>
        </Tile>
        <Tile title="Sent to the bench">
          <span className="text-h3">{countOf(tests.length, 'test')}</span>
          <span className="text-muted">From {countOf(live.length, 'cart item')}</span>
        </Tile>
      </dl>
      <div className="flex flex-wrap gap-2">
        {wide && live.length > 0 && <Button onClick={labels}>Download tube labels</Button>}
        <Link
          to="/l/$labSlug/patients/$patientId"
          params={place}
          className={buttonClass('secondary')}
        >
          Back to patient
        </Link>
      </div>
      {next && (
        <p>
          Next booking: {dayTitle(next.date, bookings.data.today)}, {next.time}.{' '}
          <Link to="/l/$labSlug/bookings" params={{ labSlug }} className={textLink}>
            See bookings
          </Link>
        </p>
      )}
      {report}
      <Card title="What was ordered">
        <ul className="flex flex-col">
          {v.orders.map((o) => (
            <li
              key={o.id}
              className="flex justify-between gap-4 border-b border-line py-3 first:pt-0 last:border-0 last:pb-0"
            >
              <div className="min-w-0">
                <p className="font-medium break-words">
                  <span className="font-mono">{o.code}</span> {o.name}{' '}
                  {o.isPackage && <Badge tone="violet">Package</Badge>}{' '}
                  {o.cancelled && <Badge tone="neutral">Cancelled</Badge>}
                </p>
                {o.cancelled && (
                  <p className="break-words">
                    Cancelled {moment.format(Date.parse(o.cancelled.at))}
                    {o.cancelled.by !== null && ` by ${o.cancelled.by}`}: {o.cancelled.reason}
                  </p>
                )}
                {o.tests.map((t) => (
                  <p key={t.id} className="break-words text-muted">
                    {o.isPackage && `${t.name} · `}
                    {t.specimen}
                  </p>
                ))}
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1">
                <span className={`font-mono ${o.cancelled ? 'text-muted line-through' : ''}`}>
                  {priceLabel(o.price)}
                </span>
                {mayCancel && wide && !paid && !o.cancelled && !o.started && (
                  <LinkButton
                    danger
                    aria-label={`Cancel ${o.name}`}
                    onClick={() => {
                      setCancelling(o);
                    }}
                  >
                    Cancel order
                  </LinkButton>
                )}
              </div>
            </li>
          ))}
        </ul>
        <dl className="grid gap-x-5 gap-y-2 border-t border-line pt-5 sm:grid-cols-[160px_1fr]">
          <dt className="text-muted">Referred by</dt>
          <dd className="min-w-0 break-words">
            {v.requester
              ? [v.requester.name, v.requester.facility]
                  .filter((x, i, a) => x !== null && a.indexOf(x) === i)
                  .join(', ')
              : 'Self'}
          </dd>
          <dt className="text-muted">Collected</dt>
          <dd>
            {dayOf(v.collected.date)}, <span className="font-mono">{v.collected.time}</span>
          </dd>
          <dt className="text-muted">Payment</dt>
          <dd className="min-w-0 break-words">
            {v.billTo ? `Credit, ${v.billTo.name}` : 'Cash'}
            {v.billTo?.memberNumber && (
              <span className="block font-mono">{v.billTo.memberNumber}</span>
            )}
          </dd>
          <dt className="text-muted">Request form</dt>
          <dd className="flex min-w-0 flex-col gap-2">
            <VisitRequestForm
              labId={labId}
              visit={v}
              maySee={seesForm}
              mayChange={mayAttach && wide}
            />
            {seesPastForms && <PastForms labId={labId} visitId={v.id} mayErase={active && wide} />}
          </dd>
        </dl>
        {v.billTo?.keepFromRequester && v.requester && (
          <p>The patient asked not to share results with {v.requester.name}.</p>
        )}
      </Card>
      {cancelling && (
        <CancelOrderDialog
          labId={labId}
          order={cancelling}
          last={live.length === 1}
          onClose={() => {
            setCancelling(null);
          }}
        />
      )}
    </>
  );
}
