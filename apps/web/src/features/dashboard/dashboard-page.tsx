// W-01: the lab today. REQ-DSH-01, REQ-DSH-03, REQ-ACC-04, REQ-ACC-23. Every part shows by
// permission, never by role name. What the API may not say is null.
import { DASHBOARD_DAYS, type Permission } from '@labflow/contracts';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState, type ReactNode } from 'react';
import { priceLabel, type ActiveLab } from '../../shared/data/catalogue.js';
import {
  benchOverviewQuery,
  dashboardQuery,
  type BenchOverview,
  type FrontDesk,
} from '../../shared/data/dashboard.js';
import { useCleared, useTitle } from '../../shared/lib/hooks.js';
import { actionError } from '../../shared/lib/step-up.js';
import { Button, buttonClass } from '../../shared/ui/button.js';
import { DayCard } from '../../shared/ui/day-chart.js';
import { Badge, Card, ErrorNote, textLink } from '../../shared/ui/surface.js';
import { Tile, TILES } from '../../shared/ui/tile.js';
import { DeskLists, WaitingForYou } from './lists.js';

const TITLE = /^(dr|prof|mr|mrs|ms|miss)\.?$/i;
/** "Test" of "Dr. Test User 1". */
export const firstName = (fullName: string): string => {
  const words = fullName.trim().split(/\s+/);
  return words.find((w) => !TITLE.test(w)) ?? fullName;
};
export const greeting = (hour: number): string =>
  hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';

const weekday = new Intl.DateTimeFormat('en-GB', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  timeZone: 'UTC',
});
const counted = (n: number, one: string): string => `${String(n)} ${one}${n === 1 ? '' : 's'}`;

export function DashboardPage({
  active,
  fullName,
  moneyCheck,
}: {
  readonly active: ActiveLab;
  readonly fullName: string;
  /** Lab Admins and Auditors only. */
  readonly moneyCheck: ReactNode;
}) {
  useTitle('Dashboard');
  const { lab, permissions } = active;
  const can = (p: Permission): boolean => permissions.includes(p);
  const cleared = useCleared();
  const desk = useQuery(dashboardQuery(lab.id));
  const bench = useQuery({ ...benchOverviewQuery(lab.id), enabled: can('results.read') });
  const wrong = desk.error ?? bench.error;
  const params = { labSlug: lab.slug };
  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-h1 break-words">
            {greeting(desk.data?.hour ?? new Date().getHours())}, {firstName(fullName)}
          </h1>
          <p className="text-muted">
            {desk.data && `${weekday.format(Date.parse(desk.data.today))}. `}Here is your lab today.
          </p>
        </div>
        <div className="flex flex-wrap gap-3 max-md:hidden">
          {can('patients.create') && lab.status !== 'suspended' && (
            <Link
              to="/l/$labSlug/patients"
              params={params}
              search={{ register: true }}
              className={buttonClass('secondary')}
            >
              Register patient
            </Link>
          )}
          {can('orders.create') && lab.status === 'active' && (
            // A visit starts on the patient's page.
            <Link to="/l/$labSlug/patients" params={params} className={buttonClass('primary')}>
              Order tests
            </Link>
          )}
        </div>
      </div>
      {wrong && (
        <>
          <ErrorNote>{actionError(wrong)}</ErrorNote>
          <Button
            className="self-start"
            onClick={() => {
              void desk.refetch();
              if (can('results.read')) void bench.refetch();
            }}
          >
            Try again
          </Button>
        </>
      )}
      {cleared || (!wrong && (!desk.data || (can('results.read') && !bench.data))) ? (
        <p role="status" className="text-muted">
          Loading…
        </p>
      ) : (
        <>
          {desk.data && <Tiles labSlug={lab.slug} desk={desk.data} bench={bench.data} />}
          {desk.data?.started === false && can('settings.read') && <GetStarted active={active} />}
          {bench.data?.approval && <WaitingForYou lab={lab} waiting={bench.data.approval.visits} />}
          {bench.data && <TestsDone bench={bench.data} />}
          {(can('reports.read') ||
            can('bookings.read') ||
            (can('billing.read') && can('billing.payments.record'))) && <DeskLists lab={lab} />}
        </>
      )}
      {moneyCheck}
    </>
  );
}

/** The first four that this person may see (W-01). */
function Tiles({
  labSlug,
  desk: { patients, unpaid, bookings, cash },
  bench,
}: {
  readonly labSlug: string;
  readonly desk: FrontDesk;
  readonly bench: BenchOverview | undefined;
}) {
  const tiles: ReactNode[] = [];
  if (patients) {
    tiles.push(
      <Tile key="patients" title="Patients today" value={String(patients.today)}>
        {patients.new > 0 && <Badge tone="blue">{patients.new} new</Badge>}
      </Tile>,
    );
  }
  if (bench) {
    const { today, waiting } = bench.tests;
    tiles.push(
      <Tile key="tests" title="Tests today" value={String(today)}>
        {waiting > 0 && <Badge tone="neutral">{waiting} waiting on the bench</Badge>}
      </Tile>,
    );
    if (bench.approval) {
      const { visits, abnormal } = bench.approval;
      tiles.push(
        <Tile key="approval" title="Awaiting approval" value={String(visits)}>
          {abnormal > 0 && <Badge tone="red">{abnormal} abnormal</Badge>}
          {visits > 0 && (
            <Link to="/l/$labSlug/approvals" params={{ labSlug }} className={textLink}>
              Open queue
            </Link>
          )}
        </Tile>,
      );
    }
  }
  if (unpaid) {
    tiles.push(
      <Tile key="unpaid" title="Unpaid cash invoices" value={priceLabel(unpaid.owed)}>
        {unpaid.invoices > 0 && <Badge tone="amber">{counted(unpaid.invoices, 'invoice')}</Badge>}
      </Tile>,
    );
  }
  if (bookings !== null) {
    tiles.push(<Tile key="bookings" title="Bookings today" value={String(bookings)} />);
  }
  if (cash !== null) {
    tiles.push(
      <Tile key="cash" title="Cash collected today" value={priceLabel(cash)}>
        <span className="text-small text-muted">Cash payments only, to match the drawer.</span>
      </Tile>,
    );
  }
  return <dl className={TILES}>{tiles.slice(0, 4)}</dl>;
}

function GetStarted({ active: { lab, permissions } }: { readonly active: ActiveLab }) {
  const steps = [
    { to: '/l/$labSlug/catalogue', label: 'Catalogue', about: 'The tests you do and what they cost.', needs: 'catalog.read' },
    { to: '/l/$labSlug/staff', label: 'Staff', about: 'Invite the people you work with.', needs: 'members.read' },
    { to: '/l/$labSlug/settings', label: 'Lab settings', about: 'Your logo, how patients pay and who approves results.', needs: 'settings.read' },
  ] as const; // prettier-ignore
  return (
    <Card title="Get started">
      <ul className="flex flex-col gap-3">
        {steps
          .filter((s) => permissions.includes(s.needs))
          .map((s) => (
            <li key={s.to}>
              <Link to={s.to} params={{ labSlug: lab.slug }} className={textLink}>
                {s.label}
              </Link>
              <p className="text-muted">{s.about}</p>
            </li>
          ))}
      </ul>
    </Card>
  );
}

function TestsDone({ bench: { days, today } }: { readonly bench: BenchOverview }) {
  const [period, setPeriod] = useState<(typeof DASHBOARD_DAYS)[number]>(7);
  const [shown, setShown] = useState(false);
  return (
    <>
      <Button
        variant="secondary"
        className="self-start md:hidden"
        aria-expanded={shown}
        onClick={() => {
          setShown(!shown);
        }}
      >
        {shown ? 'Hide chart' : 'Show chart'}
      </Button>
      <div className={shown ? '' : 'max-md:hidden'}>
        <DayCard
          title="Results released per day"
          column="Results"
          say={(n) => counted(n, 'result')}
          unit={{ name: 'Results', per: 1 }}
          days={days.map((d) => ({ date: d.date, value: d.released }))}
          today={today}
          periods={DASHBOARD_DAYS}
          period={period}
          onPeriod={setPeriod}
        />
      </div>
    </>
  );
}
