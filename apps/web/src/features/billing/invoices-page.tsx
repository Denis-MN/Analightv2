// W-14: every patient invoice, and every provider invoice. REQ-FIN-01, REQ-FIN-02, REQ-FIN-03, SEC-B-06, SEC-C-51.
import { exportInvoices, INVOICE_STATUSES, INVOICES_PER_PAGE } from '@labflow/contracts';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import {
  invoiceSearchQuery,
  type InvoiceSearch,
  type InvoicesFound,
} from '../../shared/data/billing.js';
import { priceLabel, type ActiveLab } from '../../shared/data/catalogue.js';
import { allProviderInvoicesQuery } from '../../shared/data/provider-billing.js';
import { providersQuery } from '../../shared/data/providers.js';
import { INVOICE_STATUS } from '../../shared/data/visits.js';
import { call } from '../../shared/lib/api.js';
import { FIRST_DAY, isDay } from '../../shared/lib/days.js';
import { useCleared, useSettled, useTitle, useWide } from '../../shared/lib/hooks.js';
import { dayOf } from '../../shared/lib/labels.js';
import { actionError } from '../../shared/lib/step-up.js';
import { Button, buttonClass } from '../../shared/ui/button.js';
import { Field, SelectField } from '../../shared/ui/field.js';
import { ExportButton } from '../../shared/ui/export-button.js';
import { Tile } from '../../shared/ui/tile.js';
import { Badge, ErrorNote, textLink, WarnNote } from '../../shared/ui/surface.js';
import { ProviderInvoiceList } from './provider-invoice-list.js';

type Row = InvoicesFound['data'][number];

const ALL = { value: '', label: 'All' };
const WHEN = [
  { value: '', label: 'Any day' },
  { value: 'day', label: 'Today' },
  { value: 'week', label: 'This week' },
  { value: 'month', label: 'This month' },
  { value: 'pick', label: 'Pick dates' },
];
const NONE = { typed: '', status: '', payment: '', provider: '', when: '', from: '', to: '' };

const KINDS = [
  { key: 'patient', label: 'Patient invoices' },
  { key: 'provider', label: 'Provider invoices' },
] as const;

export function InvoicesPage({
  active,
  status,
}: {
  readonly active: ActiveLab;
  /** What the list starts with, from a link. */
  readonly status?: 'overdue' | undefined;
}) {
  useTitle('Invoices');
  const [kind, setKind] = useState<(typeof KINDS)[number]['key']>('patient');
  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-h1">Invoices</h1>
          <p className="text-muted">
            {kind === 'patient'
              ? 'Every patient invoice. Invoices are made when tests are ordered.'
              : 'Every invoice to a provider, newest first.'}
          </p>
        </div>
        {active.permissions.includes('providers.read') && (
          <div role="group" aria-label="Show" className="flex flex-wrap gap-2">
            {KINDS.map((k) => (
              <button
                key={k.key}
                type="button"
                aria-pressed={kind === k.key}
                onClick={() => {
                  setKind(k.key);
                }}
                className="rounded-full border border-line-strong bg-surface px-3 py-1.5 font-medium hover:bg-sunken aria-pressed:border-primary aria-pressed:bg-primary-subtle aria-pressed:text-primary-strong"
              >
                {k.label}
              </button>
            ))}
          </div>
        )}
      </div>
      {kind === 'patient' ? (
        <PatientInvoices active={active} status={status ?? ''} />
      ) : (
        <ToProviders active={active} />
      )}
    </>
  );
}

function ToProviders({ active: { lab } }: { readonly active: ActiveLab }) {
  const { data, error, refetch } = useQuery(allProviderInvoicesQuery(lab.id));
  if (error) {
    return (
      <>
        <ErrorNote>{actionError(error)}</ErrorNote>
        <Button className="self-start" onClick={() => void refetch()}>
          Try again
        </Button>
      </>
    );
  }
  return (
    <section
      aria-label="Provider invoices"
      className="flex flex-col gap-4 rounded-lg border border-line bg-surface p-6 shadow-sm"
    >
      {data === undefined ? (
        <p role="status" className="text-muted">
          Loading invoices…
        </p>
      ) : data.data.length === 0 ? (
        <p role="status">No provider invoices yet. Make one on the page of a provider.</p>
      ) : (
        <>
          {data.more && (
            <WarnNote>
              Only the last {data.data.length} are here. Older ones are on the page of each
              provider.
            </WarnNote>
          )}
          <ProviderInvoiceList labSlug={lab.slug} rows={data.data} />
        </>
      )}
    </section>
  );
}

function PatientInvoices({
  active,
  status: first,
}: {
  readonly active: ActiveLab;
  readonly status: string;
}) {
  const { lab, permissions } = active;
  const cleared = useCleared();
  const [form, setForm] = useState({ ...NONE, status: first });
  const [page, setPage] = useState(1);
  const term = useSettled(form.typed.trim());
  const seesProviders = permissions.includes('providers.read');
  const providers = useQuery({ ...providersQuery(lab.id), enabled: seesProviders }).data ?? [];
  const { status, payment, provider, when, from, to } = form;
  const between = when === 'pick' && isDay(from) && isDay(to) && from <= to;
  const filters = {
    // Cleared at once, typed after a pause.
    term: form.typed === '' ? '' : term,
    status: INVOICE_STATUSES.find((s) => s === status) ?? null,
    payment: payment === 'cash' || payment === 'credit' ? payment : null,
    providerId: provider === '' ? null : provider,
    issued: between
      ? { kind: 'between', from, to }
      : when === 'day' || when === 'week' || when === 'month'
        ? { kind: 'this', period: when }
        : null,
  } satisfies InvoiceSearch;
  const search: InvoiceSearch = { ...filters, page };
  /** A new question starts at the first page. */
  const ask = (field: keyof typeof NONE) => (e: { target: { value: string } }) => {
    setForm({ ...form, [field]: e.target.value });
    setPage(1);
  };
  const clear = (): void => {
    setForm(NONE);
    setPage(1);
  };
  const filtered = Object.values(form).some((v) => v !== '');
  return (
    <>
      <section
        aria-label="Find invoices"
        className="flex flex-wrap items-end gap-5 rounded-lg border border-line bg-surface p-6 shadow-sm"
      >
        <div className="min-w-[240px] flex-1">
          <Field
            label="Search invoices"
            type="search"
            placeholder="Invoice number, patient name or ID"
            autoComplete="off"
            spellCheck={false}
            maxLength={100}
            value={form.typed}
            onChange={ask('typed')}
          />
        </div>
        <SelectField
          label="Status"
          value={status}
          onChange={ask('status')}
          options={[
            ALL,
            ...INVOICE_STATUSES.map((value) => ({ value, label: INVOICE_STATUS[value].label })),
          ]}
        />
        <SelectField
          label="Payment"
          value={payment}
          onChange={ask('payment')}
          options={[ALL, { value: 'cash', label: 'Cash' }, { value: 'credit', label: 'Credit' }]}
        />
        {seesProviders && (
          <div className="max-w-[220px] min-w-0">
            <SelectField
              label="Provider"
              value={provider}
              onChange={ask('provider')}
              options={[
                { value: '', label: 'All providers' },
                ...providers.map((p) => ({ value: p.id, label: p.name })),
              ]}
            />
          </div>
        )}
        <SelectField label="Date" value={when} onChange={ask('when')} options={WHEN} />
        {when === 'pick' && (
          <>
            <Field label="From" type="date" min={FIRST_DAY} value={from} onChange={ask('from')} />
            <Field
              label="To"
              type="date"
              min={FIRST_DAY}
              value={to}
              onChange={ask('to')}
              error={isDay(from) && isDay(to) && from > to ? 'Choose a day after From.' : null}
            />
          </>
        )}
        {filtered && (
          <Button variant="secondary" onClick={clear}>
            Clear filters
          </Button>
        )}
        {permissions.includes('analytics.financial') && (
          <ExportButton
            name="invoices"
            disabled={lab.status === 'suspended'}
            ask={() => call(exportInvoices, { params: { labId: lab.id }, body: filters })}
          />
        )}
      </section>
      {!cleared &&
        (when === 'pick' && !between ? (
          <p role="status" className="text-muted">
            Choose both dates.
          </p>
        ) : (
          <Results active={active} search={search} filtered={filtered} onPage={setPage} />
        ))}
    </>
  );
}

/** Taken off the page while a shared computer is locked, so nothing found stays. */
function Results({
  active: { lab, permissions },
  search,
  filtered,
  onPage,
}: {
  readonly active: ActiveLab;
  readonly search: InvoiceSearch;
  readonly filtered: boolean;
  readonly onPage: (page: number) => void;
}) {
  const wide = useWide();
  const { data, error, isPlaceholderData, refetch } = useQuery({
    ...invoiceSearchQuery(lab.id, search),
    placeholderData: keepPreviousData,
  });
  if (error) {
    return (
      <>
        <ErrorNote>{actionError(error)}</ErrorNote>
        <Button className="self-start" onClick={() => void refetch()}>
          Try again
        </Button>
      </>
    );
  }
  if (!data) {
    return (
      <p role="status" className="text-muted">
        Loading invoices…
      </p>
    );
  }
  const { page = 1 } = search;
  const { total, sums } = data;
  if (total === 0) {
    return (
      <div className="flex flex-col items-start gap-4 rounded-lg border border-line bg-surface p-6 shadow-sm">
        <p role="status">
          {filtered
            ? 'No invoice matches these filters.'
            : "No invoices yet. They're made when you order tests."}
        </p>
        {!filtered && wide && lab.status === 'active' && permissions.includes('orders.create') && (
          // Ordering starts from the patient.
          <Link
            to="/l/$labSlug/patients"
            params={{ labSlug: lab.slug }}
            className={buttonClass('secondary')}
          >
            Order tests
          </Link>
        )}
      </div>
    );
  }
  const first = (page - 1) * INVOICES_PER_PAGE + 1;
  const List = wide ? InvoiceTable : Cards;
  const all = `${String(total)} ${total === 1 ? 'invoice' : 'invoices'}`;
  return (
    <>
      <dl
        aria-label="Totals"
        aria-busy={isPlaceholderData}
        className="grid grid-cols-2 gap-4 aria-busy:opacity-70 xl:grid-cols-4"
      >
        <Tile title="Invoiced" value={priceLabel(sums.invoiced)} />
        <Tile title="Collected" value={priceLabel(sums.collected)} />
        <Tile title="Owed by patients" value={priceLabel(sums.owedByPatients)}>
          {sums.overdue > 0 && <Badge tone="red">{`${String(sums.overdue)} overdue`}</Badge>}
        </Tile>
        <Tile title="Credit not billed yet" value={priceLabel(sums.onCredit)}>
          {sums.creditVisits > 0 && (
            <Badge tone="neutral">
              {`${String(sums.creditVisits)} ${sums.creditVisits === 1 ? 'visit' : 'visits'}`}
            </Badge>
          )}
        </Tile>
      </dl>
      <section
        aria-label="Invoices found"
        aria-busy={isPlaceholderData}
        className="flex flex-col gap-4 rounded-lg border border-line bg-surface p-6 shadow-sm aria-busy:opacity-70"
      >
        {data.data.length > 0 && <List rows={data.data} labSlug={lab.slug} />}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p role="status" className="text-muted">
            {data.data.length === 0
              ? `Nothing on this page. ${all} in all.`
              : `Showing ${String(first)} to ${String(first + data.data.length - 1)} of ${all}.${total > INVOICES_PER_PAGE ? ` Totals above cover all ${String(total)}.` : ''}`}
          </p>
          {total > INVOICES_PER_PAGE && (
            <div className="flex gap-2">
              <Button
                variant="secondary"
                disabled={page === 1 || isPlaceholderData}
                onClick={() => {
                  onPage(page - 1);
                }}
              >
                Previous
              </Button>
              <Button
                variant="secondary"
                disabled={page * INVOICES_PER_PAGE >= total || isPlaceholderData}
                onClick={() => {
                  onPage(page + 1);
                }}
              >
                Next
              </Button>
            </div>
          )}
        </div>
      </section>
    </>
  );
}

interface ListProps {
  readonly rows: readonly Row[];
  readonly labSlug: string;
}
const CELL = 'px-3 py-3 first:pl-0 last:pr-0 align-top';

/** Reaches over the whole row, so a click anywhere on it opens the invoice. */
const InvoiceLink = ({ row, labSlug }: { readonly row: Row; readonly labSlug: string }) => (
  <Link
    to="/l/$labSlug/finance/invoices/$invoiceId"
    params={{ labSlug, invoiceId: row.id }}
    className={`font-mono whitespace-nowrap ${textLink} after:absolute after:inset-0`}
  >
    {row.invoiceNumber}
  </Link>
);
const Total = ({ row }: { readonly row: Row }) => (
  // Nothing to strike through when every order was cancelled (D-114).
  <span
    className={
      row.status === 'cancelled' && Number(row.total) > 0 ? 'text-muted line-through' : undefined
    }
  >
    {priceLabel(row.total)}
  </span>
);
const Balance = ({ row }: { readonly row: Row }) => (
  <span className={Number(row.balance) > 0 ? 'text-danger' : 'text-muted'}>
    {priceLabel(row.balance)}
  </span>
);
const Chip = ({ row }: { readonly row: Row }) => (
  <Badge tone={INVOICE_STATUS[row.status].tone}>{INVOICE_STATUS[row.status].label}</Badge>
);

function InvoiceTable({ rows, labSlug }: ListProps) {
  const right = 'text-right';
  const columns = [
    ['Invoice'],
    ['Patient'],
    ['Payment'],
    ['Date'],
    ['Total', right],
    ['Balance due', right],
    ['Status'],
  ] as const;
  return (
    <div className="relative overflow-x-auto">
      <table className="w-full min-w-[820px] border-collapse text-left">
        <thead>
          <tr className="border-b border-line">
            {columns.map(([name, side = '']) => (
              <th key={name} scope="col" className={`text-small text-subtle ${CELL} ${side}`}>
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((n) => (
            <tr key={n.id} className="relative border-b border-line last:border-0 hover:bg-sunken">
              <td className={CELL}>
                <InvoiceLink row={n} labSlug={labSlug} />
              </td>
              <td className={`min-w-[140px] ${CELL}`}>
                <span className="block break-words">{n.patient.fullName}</span>
                <span className="text-small font-mono text-muted">{n.patient.patientNumber}</span>
              </td>
              <td className={`min-w-[160px] ${CELL}`}>
                {n.billTo === null ? (
                  'Cash'
                ) : (
                  <>
                    <span className="block break-words">
                      <strong>Credit</strong> · {n.billTo.name}
                    </span>
                    {n.status !== 'cancelled' && (
                      <span className="text-small text-muted">
                        {n.providerInvoice === null
                          ? 'Not on a provider invoice yet'
                          : `On ${n.providerInvoice.invoiceNumber}`}
                      </span>
                    )}
                  </>
                )}
              </td>
              <td className={`whitespace-nowrap ${CELL}`}>{dayOf(n.issueDate)}</td>
              <td className={`font-mono whitespace-nowrap ${right} ${CELL}`}>
                <Total row={n} />
              </td>
              <td className={`font-mono whitespace-nowrap ${right} ${CELL}`}>
                <Balance row={n} />
              </td>
              <td className={`whitespace-nowrap ${CELL}`}>
                <Chip row={n} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Cards({ rows, labSlug }: ListProps) {
  return (
    <ul className="flex flex-col">
      {rows.map((n) => (
        <li
          key={n.id}
          className="relative flex items-start justify-between gap-3 border-b border-line py-3 last:border-0"
        >
          <span className="min-w-0">
            <InvoiceLink row={n} labSlug={labSlug} />
            <span className="block break-words">{n.patient.fullName}</span>
          </span>
          <span className="flex shrink-0 flex-col items-end gap-1">
            <span className="font-mono">
              <span className="sr-only">Balance due </span>
              <Balance row={n} />
            </span>
            <Chip row={n} />
          </span>
        </li>
      ))}
    </ul>
  );
}
