// W-01: the short lists of the first page. REQ-DSH-01, REQ-DSH-03, REQ-ACC-23, SEC-C-51,
// security/68. Names and sums, never a value. Each shows by permission.
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { priceLabel, type ActiveLab } from '../../shared/data/catalogue.js';
import {
  dashboardListsQuery,
  waitingApprovalsQuery,
  type DashboardLists,
  type WaitingApproval,
} from '../../shared/data/dashboard.js';
import { momentOf, waited } from '../../shared/data/results.js';
import { useWide } from '../../shared/lib/hooks.js';
import { actionError } from '../../shared/lib/step-up.js';
import { Button } from '../../shared/ui/button.js';
import { Badge, Card, ErrorNote, textLink } from '../../shared/ui/surface.js';

type Lab = ActiveLab['lab'];

/** What every list needs: its answer, or why there is none. */
function Answer<T>({
  query: { data, error, refetch },
  children,
}: {
  readonly query: {
    readonly data: T | undefined;
    readonly error: unknown;
    readonly refetch: () => unknown;
  };
  readonly children: (data: T) => ReactNode;
}) {
  if (data !== undefined) return children(data);
  return error ? (
    <>
      <ErrorNote>{actionError(error)}</ErrorNote>
      <Button variant="secondary" className="self-start" onClick={() => void refetch()}>
        Try again
      </Button>
    </>
  ) : (
    <p role="status" className="text-muted">
      Loading…
    </p>
  );
}

function List<T>({
  rows,
  none,
  idOf,
  children,
}: {
  readonly rows: readonly T[];
  readonly none: string;
  readonly idOf: (row: T) => string;
  readonly children: (row: T) => ReactNode;
}) {
  return rows.length === 0 ? (
    <p className="text-muted">{none}</p>
  ) : (
    <ul className="flex flex-col">
      {rows.map((row) => (
        <li
          key={idOf(row)}
          className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-line py-3 first:pt-0 last:border-0 last:pb-0"
        >
          {children(row)}
        </li>
      ))}
    </ul>
  );
}

function Who({
  patient,
  children,
}: {
  readonly patient: WaitingApproval['patient'];
  readonly children?: ReactNode;
}) {
  return (
    <div className="min-w-0 flex-1 basis-48">
      <p className="font-medium break-words">{patient.fullName}</p>
      <p className="text-small font-mono text-muted">{patient.patientNumber}</p>
      {children}
    </div>
  );
}
const Tests = ({ names }: { readonly names: readonly string[] }) =>
  names.length > 0 && <p className="break-words text-muted">{names.join(', ')}</p>;

/** waiting: how many there are, as the tile says. */
export function WaitingForYou({ lab, waiting }: { readonly lab: Lab; readonly waiting: number }) {
  const query = useQuery({ ...waitingApprovalsQuery(lab.id), enabled: waiting > 0 });
  return (
    <Card
      title="Waiting for your approval"
      end={
        waiting > 0 && (
          <Link to="/l/$labSlug/approvals" params={{ labSlug: lab.slug }} className={textLink}>
            Open queue ({waiting})
          </Link>
        )
      }
    >
      {waiting === 0 ? (
        <p className="text-muted">Nothing waiting for approval.</p>
      ) : (
        <Answer query={query}>
          {({ data }) => (
            <List rows={data} none="Nothing waiting for approval." idOf={(r) => r.visitId}>
              {(r) => (
                <>
                  <Who patient={r.patient}>
                    <Tests names={r.tests} />
                  </Who>
                  <div className="flex flex-wrap items-center gap-2">
                    {r.abnormal && <Badge tone="red">Abnormal</Badge>}
                    <span className="text-muted">
                      Waiting {waited(r.since, query.dataUpdatedAt)}
                    </span>
                  </div>
                </>
              )}
            </List>
          )}
        </Answer>
      )}
    </Card>
  );
}

/** Mounted only for someone who has one of them, so nobody else asks. */
export function DeskLists({ lab }: { readonly lab: Lab }) {
  const query = useQuery(dashboardListsQuery(lab.id));
  return (
    <Answer query={query}>
      {({ reports, balances, bookings }) => (
        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 xl:grid-cols-[repeat(auto-fit,minmax(24rem,1fr))]">
          {balances && <Balances lab={lab} balances={balances} />}
          {bookings && <Bookings lab={lab} bookings={bookings} />}
          {reports && <Reports lab={lab} reports={reports} />}
        </div>
      )}
    </Answer>
  );
}

function Balances({
  lab,
  balances: { total, data },
}: {
  readonly lab: Lab;
  readonly balances: NonNullable<DashboardLists['balances']>;
}) {
  const wide = useWide();
  return (
    <Card title="Balances to collect" end={total > 0 && <Badge tone="amber">{total} today</Badge>}>
      <p className="text-muted">
        Visits today with money still owed. Reports are handed over by the lab team.
      </p>
      <List rows={data} none="Nobody owes anything for today." idOf={(r) => r.invoiceId}>
        {(r) => (
          <>
            <Who patient={r.patient} />
            <div className="flex flex-wrap items-center gap-4">
              <span className="font-mono">{priceLabel(r.balance)}</span>
              <Link
                to="/l/$labSlug/finance/invoices/$invoiceId"
                params={{ labSlug: lab.slug, invoiceId: r.invoiceId }}
                className={textLink}
              >
                {wide && lab.status === 'active' ? 'Record payment' : 'Open invoice'}{' '}
                <span className="sr-only">{r.invoiceNumber}</span>
              </Link>
            </div>
          </>
        )}
      </List>
    </Card>
  );
}

function Bookings({
  lab,
  bookings: { total, data },
}: {
  readonly lab: Lab;
  readonly bookings: NonNullable<DashboardLists['bookings']>;
}) {
  return (
    <Card
      title="Bookings today"
      end={
        <Link to="/l/$labSlug/bookings" params={{ labSlug: lab.slug }} className={textLink}>
          Open bookings
        </Link>
      }
    >
      <List rows={data} none="Nobody else is expected today." idOf={(r) => r.id}>
        {(r) => (
          <>
            <span className="self-start font-mono">{r.time}</span>
            <Who patient={r.patient}>
              <Tests names={r.tests} />
            </Who>
          </>
        )}
      </List>
      {total > data.length && <p className="text-muted">And {total - data.length} more.</p>}
    </Card>
  );
}

function Reports({
  lab,
  reports,
}: {
  readonly lab: Lab;
  readonly reports: NonNullable<DashboardLists['reports']>;
}) {
  return (
    <Card
      title="Recently released"
      end={
        <Link to="/l/$labSlug/reports" params={{ labSlug: lab.slug }} className={textLink}>
          Open reports
        </Link>
      }
    >
      <List rows={reports} none="No reports yet." idOf={(r) => r.visitId}>
        {(r) => (
          <>
            <Who patient={r.patient}>
              <Tests names={r.tests} />
            </Who>
            <div className="flex flex-col">
              <Link
                to="/l/$labSlug/visits/$visitId"
                params={{ labSlug: lab.slug, visitId: r.visitId }}
                className={`font-mono ${textLink}`}
              >
                {r.number}
              </Link>
              <span className="text-small text-muted">{momentOf(r.issuedAt)}</span>
            </div>
          </>
        )}
      </List>
    </Card>
  );
}
