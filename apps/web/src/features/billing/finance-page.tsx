// W-13: what came in and what is owed. REQ-DSH-02, REQ-PRV-07. Sums, invoice numbers and
// patient IDs only. The server works out every figure.
import { exportInvoices, FINANCE_DAYS } from '@labflow/contracts';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { financeQuery, type FinanceOverview } from '../../shared/data/billing.js';
import { priceLabel, type ActiveLab } from '../../shared/data/catalogue.js';
import { centsOf, visitsLabel } from '../../shared/data/provider-billing.js';
import { call } from '../../shared/lib/api.js';
import { useCleared, useTitle } from '../../shared/lib/hooks.js';
import { actionError } from '../../shared/lib/step-up.js';
import { Button, buttonClass } from '../../shared/ui/button.js';
import { DayCard } from '../../shared/ui/day-chart.js';
import { Badge, Card, ErrorNote, textLink } from '../../shared/ui/surface.js';
import { ExportButton } from '../../shared/ui/export-button.js';
import { Tile, TILES } from '../../shared/ui/tile.js';

type Days = (typeof FINANCE_DAYS)[number];
interface Props {
  readonly active: ActiveLab;
  readonly data: FinanceOverview;
}
const many = (n: number, one: string): string => `${String(n)} ${one}${n === 1 ? '' : 's'}`;

export function FinancePage({ active }: { readonly active: ActiveLab }) {
  const { lab, permissions } = active;
  useTitle('Finance');
  const cleared = useCleared();
  const { data, error, refetch } = useQuery(financeQuery(lab.id));
  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-h1">Finance</h1>
          <p className="text-muted">
            Patient billing for {lab.name}. Figures match the invoice list.
          </p>
        </div>
        {permissions.includes('billing.read') && (
          <div className="flex flex-wrap items-start gap-3">
            <Link
              to="/l/$labSlug/finance/invoices"
              params={{ labSlug: lab.slug }}
              className={buttonClass('secondary')}
            >
              Open invoices
            </Link>
            {/* This month, as the list would show it. */}
            <ExportButton
              name="invoices"
              disabled={lab.status === 'suspended'}
              ask={() =>
                call(exportInvoices, {
                  params: { labId: lab.id },
                  body: { issued: { kind: 'this', period: 'month' } },
                })
              }
            />
          </div>
        )}
      </div>
      {cleared ? (
        <Loading />
      ) : error ? (
        <>
          <ErrorNote>{actionError(error)}</ErrorNote>
          <Button className="self-start" onClick={() => void refetch()}>
            Try again
          </Button>
        </>
      ) : data ? (
        <>
          <Figures data={data} />
          {data.notBilled.visits > 0 && <NotBilled active={active} data={data} />}
          <Collected data={data} />
          <Overdue active={active} data={data} />
        </>
      ) : (
        <Loading />
      )}
    </>
  );
}

function Loading() {
  return (
    <p role="status" className="text-muted">
      Loading…
    </p>
  );
}

function Figures({ data: { collected, patients, providers } }: { readonly data: FinanceOverview }) {
  const { weekChange: change } = collected;
  return (
    <dl className={TILES}>
      <Tile title="Collected today" value={priceLabel(collected.today)}>
        <Badge tone="neutral">{many(collected.paymentsToday, 'payment')}</Badge>
      </Tile>
      <Tile title="Collected this week" value={priceLabel(collected.week)}>
        {/* Never red: a slow week is no error. */}
        {change !== null && (
          <Badge tone={change > 0 ? 'green' : 'neutral'}>
            {change === 0
              ? 'same as last week'
              : `${change > 0 ? 'up' : 'down'} ${String(Math.abs(change))}% on last week`}
          </Badge>
        )}
      </Tile>
      <Tile title="Owed by patients" value={priceLabel(patients.owed)}>
        {patients.invoices > 0 && (
          <Badge tone="amber">{many(patients.invoices, 'cash invoice')}</Badge>
        )}
      </Tile>
      <Tile title="Owed by providers" value={priceLabel(providers.owed)}>
        {providers.overdueInvoices > 0 && (
          <Badge tone="red">{`${String(providers.overdueInvoices)} overdue`}</Badge>
        )}
      </Tile>
    </dl>
  );
}

function NotBilled({ active: { lab, permissions }, data: { notBilled } }: Props) {
  const { total, visits, providers } = notBilled;
  return (
    <section
      aria-label="Not billed yet"
      className="flex flex-wrap items-center justify-between gap-4 rounded-lg bg-primary-subtle px-5 py-4"
    >
      <p>
        <strong className="block font-semibold">
          {priceLabel(total)} of credit visits not billed yet.
        </strong>
        {visitsLabel(visits)} across {many(providers, 'provider')} {visits === 1 ? 'is' : 'are'}{' '}
        waiting for a provider invoice.
      </p>
      {permissions.includes('billing.provider_invoices.manage') && (
        <Link
          to="/l/$labSlug/finance/providers"
          params={{ labSlug: lab.slug }}
          className={`${buttonClass('primary')} max-md:hidden`}
        >
          Make provider invoices
        </Link>
      )}
    </section>
  );
}

const METHODS = [
  { key: 'mpesa', label: 'M-Pesa' },
  { key: 'cash', label: 'Cash' },
  { key: 'bank', label: 'Bank transfer and cheque' },
  { key: 'card', label: 'Card' },
] as const;

function Collected({ data: { days: all, periods, today } }: { readonly data: FinanceOverview }) {
  const [period, setPeriod] = useState<Days>(7);
  const now = periods.find((p) => p.days === period);
  if (all.every((d) => centsOf(d.collected) === 0)) {
    return (
      <Card title="Collected per day">
        <p className="text-muted">Payments will show here once you record them.</p>
      </Card>
    );
  }
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 min-[1180px]:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      <DayCard
        title="Collected per day"
        column="Amount"
        say={(shillings) => priceLabel(shillings.toFixed(2))}
        unit={{ name: 'KES thousands', per: 1000 }}
        days={all.map((d) => ({ date: d.date, value: centsOf(d.collected) / 100 }))}
        today={today}
        periods={FINANCE_DAYS}
        period={period}
        onPeriod={setPeriod}
      />
      {now && (
        <Card title="By payment method">
          <ul className="flex flex-col gap-4">
            {METHODS.map(({ key, label }) => {
              const share = (centsOf(now.methods[key]) / Math.max(centsOf(now.collected), 1)) * 100;
              return (
                <li key={key} className="flex flex-col gap-1">
                  <span className="flex flex-wrap justify-between gap-x-3">
                    <span>{label}</span>
                    <span>
                      <span className="font-mono">{priceLabel(now.methods[key])}</span>{' '}
                      <span className="text-muted">{Math.round(share)}%</span>
                    </span>
                  </span>
                  <svg aria-hidden width="100%" height={6} className="rounded-full bg-sunken">
                    <rect width={`${String(share)}%`} height={6} rx={3} className="fill-primary" />
                  </svg>
                </li>
              );
            })}
          </ul>
          <p className="text-small text-muted">In the last {period} days.</p>
        </Card>
      )}
    </div>
  );
}

function Overdue({ active: { lab, permissions }, data: { overdue } }: Props) {
  const opens = permissions.includes('billing.read');
  return (
    <Card
      title="Overdue invoices"
      end={
        opens &&
        overdue.invoices > 0 && (
          <Link
            to="/l/$labSlug/finance/invoices"
            params={{ labSlug: lab.slug }}
            search={{ status: 'overdue' }}
            className={textLink}
          >
            View all overdue
          </Link>
        )
      }
    >
      {overdue.longest.length === 0 ? (
        <p className="text-muted">Nothing is overdue.</p>
      ) : (
        <ul aria-label="Longest overdue" className="flex flex-col">
          {overdue.longest.map((o) => (
            <li
              key={o.id}
              className="flex flex-wrap items-center gap-x-6 gap-y-1 border-b border-line py-3 first:pt-0 last:border-0 last:pb-0"
            >
              <span className="min-w-[150px] font-mono">
                {o.kind === 'patient' && opens ? (
                  <Link
                    to="/l/$labSlug/finance/invoices/$invoiceId"
                    params={{ labSlug: lab.slug, invoiceId: o.id }}
                    className={textLink}
                  >
                    {o.invoiceNumber}
                  </Link>
                ) : o.providerId !== null ? (
                  <Link
                    to="/l/$labSlug/finance/providers/$providerId/invoices/$prvId"
                    params={{ labSlug: lab.slug, providerId: o.providerId, prvId: o.id }}
                    className={textLink}
                  >
                    {o.invoiceNumber}
                  </Link>
                ) : (
                  o.invoiceNumber
                )}
              </span>
              <span className="min-w-0 flex-1 break-words">
                {o.kind === 'patient' ? `Patient ${o.owedBy ?? ''}` : (o.owedBy ?? 'A provider')}
              </span>
              <span className="font-mono">{priceLabel(o.balance)}</span>
              <Badge tone="red">{`Overdue ${many(o.daysOverdue, 'day')}`}</Badge>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
