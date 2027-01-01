// The money of one provider, under its account (W-34). REQ-PRV-04, REQ-PRV-05.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { priceLabel, type ActiveLab } from '../../shared/data/catalogue.js';
import {
  billableQuery,
  centsOf,
  moneyOf,
  pickedKey,
  PROVIDER_INVOICE_STATUS,
  providerInvoicesQuery,
  providerPatientsQuery,
  visitsLabel,
  type BillableVisit,
  type Dates,
  type ProviderInvoiceRow,
} from '../../shared/data/provider-billing.js';
import { todayHere } from '../../shared/lib/days.js';
import { useCleared, useWide } from '../../shared/lib/hooks.js';
import { dayOf } from '../../shared/lib/labels.js';
import { actionError } from '../../shared/lib/step-up.js';
import { Button, buttonClass } from '../../shared/ui/button.js';
import { Badge, ErrorNote, textLink, WarnNote } from '../../shared/ui/surface.js';
import { EditPricesDialog } from './edit-prices.js';
import { periodOf, ProviderActivity } from './provider-activity.js';
import { VisitsToBill } from './provider-visits.js';

interface Props {
  readonly active: ActiveLab;
  readonly providerId: string;
}

export function ProviderBilling({ active, providerId }: Props) {
  const manages = active.permissions.includes('billing.provider_invoices.manage');
  const tabs = [
    ...(manages ? [{ key: 'visits', label: 'Not billed yet' }] : []),
    ...(active.permissions.includes('billing.read')
      ? [{ key: 'invoices', label: 'Provider invoices' }]
      : []),
    { key: 'patients', label: 'Patients' },
  ];
  const [tab, setTab] = useState(tabs[0]?.key);
  const [days, setDays] = useState(() => periodOf('month', todayHere()));
  const wide = useWide();
  const client = useQueryClient();
  return (
    <>
      <ProviderActivity
        labId={active.lab.id}
        providerId={providerId}
        days={days}
        onDays={setDays}
      />
      <section
        aria-label="Billing"
        className="flex flex-col gap-5 rounded-lg border border-line bg-surface p-6 shadow-sm"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div role="group" aria-label="Show" className="flex flex-wrap gap-2">
            {tabs.map((t) => (
              <button
                key={t.key}
                type="button"
                aria-pressed={tab === t.key}
                onClick={() => {
                  setTab(t.key);
                }}
                className="rounded-full border border-line-strong bg-surface px-3 py-1.5 font-medium hover:bg-sunken aria-pressed:border-primary aria-pressed:bg-primary-subtle aria-pressed:text-primary-strong"
              >
                {t.label}
              </button>
            ))}
          </div>
          {manages && wide && active.lab.status === 'active' && (
            <Link
              to="/l/$labSlug/finance/providers/$providerId/invoices/new"
              params={{ labSlug: active.lab.slug, providerId }}
              className={buttonClass('primary')}
              onClick={() => {
                // Not the ones ticked an earlier time.
                client.removeQueries({ queryKey: pickedKey(active.lab.id, providerId) });
              }}
            >
              Make provider invoice
            </Link>
          )}
        </div>
        {tab === 'visits' ? (
          <NotBilled active={active} providerId={providerId} />
        ) : tab === 'invoices' ? (
          <Invoices active={active} providerId={providerId} />
        ) : (
          <Patients active={active} providerId={providerId} days={days} />
        )}
      </section>
    </>
  );
}

const Loading = () => (
  <p role="status" className="text-muted">
    Loading…
  </p>
);
const Failed = ({ error, again }: { readonly error: Error; readonly again: () => unknown }) => (
  <>
    <ErrorNote>{actionError(error)}</ErrorNote>
    <Button className="self-start" onClick={() => void again()}>
      Try again
    </Button>
  </>
);

function NotBilled({ active: { lab, permissions }, providerId }: Props) {
  const wide = useWide();
  const cleared = useCleared();
  const client = useQueryClient();
  const navigate = useNavigate();
  const query = useQuery({ ...billableQuery(lab.id, providerId, {}), enabled: !cleared });
  const [pricing, setPricing] = useState<BillableVisit | null>(null);
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(new Set());
  if (cleared) return <Loading />;
  if (query.error) return <Failed error={query.error} again={query.refetch} />;
  if (!query.data) return <Loading />;
  const { data: visits, more } = query.data;
  if (visits.length === 0) return <p role="status">Every credit visit is billed.</p>;
  const makes = wide && lab.status === 'active';
  const chosen = visits.filter((v) => !unticked.has(v.invoiceId));
  const total = moneyOf(chosen.reduce((sum, v) => sum + centsOf(v.total), 0));
  return (
    <>
      {more && (
        <WarnNote>Only the first {visits.length} visits are here. Bill these first.</WarnNote>
      )}
      <VisitsToBill
        visits={visits}
        unticked={makes ? unticked : null}
        onChange={setUnticked}
        onPrices={makes && permissions.includes('billing.adjust') ? setPricing : undefined}
      />
      {pricing && (
        <EditPricesDialog
          labId={lab.id}
          visit={pricing}
          onClose={() => {
            setPricing(null);
          }}
        />
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p role="status">
          {visitsLabel(chosen.length)}
          {makes ? ' ticked' : ''}, <span className="font-mono">{priceLabel(total)}</span>
        </p>
        {makes && (
          <Button
            variant="secondary"
            disabled={chosen.length === 0}
            onClick={() => {
              // In memory only, and ids only.
              client.setQueryData(
                pickedKey(lab.id, providerId),
                chosen.map((v) => v.invoiceId),
              );
              void navigate({
                to: '/l/$labSlug/finance/providers/$providerId/invoices/new',
                params: { labSlug: lab.slug, providerId },
              });
            }}
          >
            Make provider invoice from ticked visits
          </Button>
        )}
      </div>
    </>
  );
}

/** Of the period picked above. */
function Patients({ active: { lab }, providerId, days }: Props & { readonly days: Dates }) {
  const cleared = useCleared();
  const query = useQuery({ ...providerPatientsQuery(lab.id, providerId, days), enabled: !cleared });
  if (cleared) return <Loading />;
  if (query.error) return <Failed error={query.error} again={query.refetch} />;
  if (!query.data) return <Loading />;
  const { data, more } = query.data;
  if (data.length === 0) return <p role="status">No patients in this period.</p>;
  return (
    <>
      <p className="text-muted">
        {days.from === days.to ? dayOf(days.from) : `${dayOf(days.from)} to ${dayOf(days.to)}`}
      </p>
      {more && (
        <WarnNote>Only the first {data.length} patients are here. Pick fewer days.</WarnNote>
      )}
      <ul aria-label="Patients" className="flex flex-col">
        {data.map((p) => (
          <li
            key={p.id}
            className="relative flex items-start justify-between gap-4 border-b border-line py-3 last:border-0 hover:bg-sunken"
          >
            <span className="min-w-0 break-words">
              <Link
                to="/l/$labSlug/patients/$patientId"
                params={{ labSlug: lab.slug, patientId: p.id }}
                className={`${textLink} after:absolute after:inset-0`}
              >
                {p.fullName}
              </Link>
              <span className="block font-mono text-muted">{p.patientNumber}</span>
            </span>
            <span className="shrink-0 text-right">
              <span className="block font-mono">{priceLabel(p.amount)}</span>
              <span className="text-muted">{visitsLabel(p.visits)}</span>
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}

const CELL = 'px-3 py-3 first:pl-0 last:pr-0 align-top';

function Invoices({ active: { lab }, providerId }: Props) {
  const wide = useWide();
  const { data, error, refetch } = useQuery(providerInvoicesQuery(lab.id, providerId));
  if (error) return <Failed error={error} again={refetch} />;
  if (!data) return <Loading />;
  if (data.length === 0) return <p role="status">No provider invoices yet.</p>;
  const link = (n: ProviderInvoiceRow) => (
    <Link
      to="/l/$labSlug/finance/providers/$providerId/invoices/$prvId"
      params={{ labSlug: lab.slug, providerId, prvId: n.id }}
      className={`font-mono whitespace-nowrap ${textLink} after:absolute after:inset-0`}
    >
      {n.invoiceNumber}
    </Link>
  );
  const chip = (n: ProviderInvoiceRow) => (
    <Badge tone={PROVIDER_INVOICE_STATUS[n.status].tone}>
      {PROVIDER_INVOICE_STATUS[n.status].label}
    </Badge>
  );
  const period = (n: ProviderInvoiceRow) =>
    n.periodFrom === n.periodTo
      ? dayOf(n.periodFrom)
      : `${dayOf(n.periodFrom)} to ${dayOf(n.periodTo)}`;
  if (!wide) {
    return (
      <ul aria-label="Provider invoices" className="flex flex-col">
        {data.map((n) => (
          <li
            key={n.id}
            className="relative flex items-start justify-between gap-3 border-b border-line py-3 last:border-0"
          >
            <div className="min-w-0">
              {link(n)}
              <p className="text-muted">Due {dayOf(n.dueDate)}</p>
              <p className="font-mono">{priceLabel(n.balance)}</p>
            </div>
            {chip(n)}
          </li>
        ))}
      </ul>
    );
  }
  const money = ['Total', 'Balance'];
  return (
    <div className="relative overflow-x-auto">
      <table
        aria-label="Provider invoices"
        className="w-full min-w-[720px] border-collapse text-left"
      >
        <thead>
          <tr className="border-b border-line">
            {['Number', 'Visits from', 'Issued', 'Due', ...money, 'Status'].map((name) => (
              <th
                key={name}
                scope="col"
                className={`text-small text-subtle ${CELL} ${money.includes(name) ? 'text-right' : ''}`}
              >
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.map((n) => (
            <tr key={n.id} className="relative border-b border-line last:border-0 hover:bg-sunken">
              <td className={CELL}>{link(n)}</td>
              <td className={CELL}>{period(n)}</td>
              <td className={`whitespace-nowrap ${CELL}`}>{dayOf(n.issueDate)}</td>
              <td className={`whitespace-nowrap ${CELL}`}>{dayOf(n.dueDate)}</td>
              <td className={`text-right font-mono whitespace-nowrap ${CELL}`}>
                {priceLabel(n.total)}
              </td>
              <td className={`text-right font-mono whitespace-nowrap ${CELL}`}>
                {priceLabel(n.balance)}
              </td>
              <td className={CELL}>{chip(n)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
