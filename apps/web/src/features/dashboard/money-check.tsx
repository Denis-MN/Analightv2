// "Today's voids, write offs and cancellations" (W-01, D-125, SEC-C-82, D-128).
// REQ-FIN-06, REQ-FIN-07. Staff names, counts and sums. Never a patient.
import { getMoneyCheck } from '@labflow/contracts';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { billingKey, MONEY_LABELS } from '../../shared/data/billing.js';
import { priceLabel } from '../../shared/data/catalogue.js';
import { call } from '../../shared/lib/api.js';
import { dayOf } from '../../shared/lib/labels.js';
import { Badge, Card, ErrorNote, textLink } from '../../shared/ui/surface.js';

const CELL = 'px-3 py-3';
const RIGHT = 'text-right';

export function MoneyCheckCard({
  labId,
  labSlug,
  day,
}: {
  readonly labId: string;
  readonly labSlug: string;
  /** undefined: today. */
  readonly day: string | undefined;
}) {
  const check = useQuery({
    // Under billing, so a payment voided here shows at once.
    queryKey: [...billingKey(labId), 'money-check', day ?? 'today'],
    queryFn: () => call(getMoneyCheck, { params: { labId }, ...(day && { query: { from: day } }) }),
  });
  const past = day !== undefined && day !== check.data?.today;
  const title = past
    ? `Voids, write offs and cancellations on ${dayOf(day)}`
    : "Today's voids, write offs and cancellations";
  if (check.isError) {
    return (
      <Card title={title}>
        <ErrorNote>{"We couldn't load this. Reload the page to try again."}</ErrorNote>
      </Card>
    );
  }
  if (!check.data) return null;
  const { count } = check.data;
  const rows = check.data.kinds.filter((k) => k.count > 0);
  const when = past ? 'that day' : 'today';
  return (
    <Card title={title} end={count > 0 && <Badge tone="amber">{`${String(count)} ${when}`}</Badge>}>
      {count === 0 ? (
        <p className="text-muted">{`Nothing voided, written off or cancelled ${when}.`}</p>
      ) : (
        <>
          <p className="text-muted">
            Only Lab Admins and Auditors see this. Every one is in the activity log, with who and
            when. Lab Admins also get an email after any day with some.
          </p>
          <div className="relative overflow-x-auto">
            <table className="w-full min-w-[520px] border-collapse text-left">
              <thead>
                <tr className="border-b border-line">
                  {(['Kind', 'Count', 'Total', 'By', 'Activity'] as const).map((name) => (
                    <th
                      key={name}
                      scope="col"
                      className={`text-small text-subtle ${CELL} ${name === 'Count' || name === 'Total' ? RIGHT : ''}`}
                    >
                      {name === 'Activity' ? <span className="sr-only">{name}</span> : name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((k) => (
                  <tr key={k.kind} className="border-b border-line last:border-0">
                    <th scope="row" className={`font-medium ${CELL}`}>
                      {MONEY_LABELS[k.kind]}
                    </th>
                    <td className={`font-mono ${CELL} ${RIGHT}`}>{k.count}</td>
                    <td className={`font-mono whitespace-nowrap ${CELL} ${RIGHT}`}>
                      {priceLabel(k.total)}
                    </td>
                    <td className={CELL}>{k.by.join(', ')}</td>
                    <td className={CELL}>
                      <Link
                        to="/l/$labSlug/settings/activity"
                        params={{ labSlug }}
                        search={{ day: check.data.day, kind: k.kind }}
                        className={textLink}
                      >
                        View <span className="sr-only">{MONEY_LABELS[k.kind]}</span>
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {past && (
        <Link to="/l/$labSlug/dashboard" params={{ labSlug }} search={{}} className={textLink}>
          Show today
        </Link>
      )}
    </Card>
  );
}
