// One patient's bookings, on their page (W-04). REQ-PAT-07, SEC-C-51.
import { useQuery } from '@tanstack/react-query';
import { useCleared } from '../../shared/lib/hooks.js';
import { dayOf } from '../../shared/lib/labels.js';
import { actionError } from '../../shared/lib/step-up.js';
import { LinkButton } from '../../shared/ui/button.js';
import { Badge, Card, ErrorNote } from '../../shared/ui/surface.js';
import { BookedTests } from './bookings-page.js';
import { dayTitle, nextBooking, patientBookingsQuery, STATUS } from '../../shared/data/bookings.js';

export function PatientBookings({
  labId,
  patientId,
}: {
  readonly labId: string;
  readonly patientId: string;
}) {
  const cleared = useCleared();
  const query = useQuery({ ...patientBookingsQuery(labId, patientId), enabled: !cleared });
  const found = cleared ? undefined : query.data;
  const next = found && nextBooking(found);
  return (
    <Card
      title="Bookings"
      end={
        found && (
          <p>
            <span className="text-muted">Next booking: </span>
            <span className="font-semibold">
              {next ? `${dayTitle(next.date, found.today)}, ${next.time}` : 'None'}
            </span>
          </p>
        )
      }
    >
      {found ? (
        found.data.length === 0 ? (
          <p className="text-muted">No bookings yet.</p>
        ) : (
          <ul className="flex flex-col">
            {found.data.map((b) => (
              <li
                key={b.id}
                className="flex flex-wrap items-start justify-between gap-x-5 gap-y-2 border-b border-line py-3 first:pt-0 last:border-0 last:pb-0"
              >
                <div className="flex min-w-0 flex-1 basis-52 flex-col items-start gap-1">
                  <span>
                    {dayOf(b.date)}, <span className="font-mono">{b.time}</span>
                  </span>
                  <BookedTests tests={b.tests} />
                  {b.notes && (
                    <p className="max-w-full break-words whitespace-pre-line">{b.notes}</p>
                  )}
                  {b.cancelReason && (
                    <p className="max-w-full break-words text-muted">Cancelled: {b.cancelReason}</p>
                  )}
                </div>
                <Badge tone={STATUS[b.status].tone}>{STATUS[b.status].label}</Badge>
              </li>
            ))}
          </ul>
        )
      ) : query.error && !cleared ? (
        <div className="flex flex-col items-start gap-3">
          <ErrorNote>{actionError(query.error)}</ErrorNote>
          <LinkButton onClick={() => void query.refetch()}>Try again</LinkButton>
        </div>
      ) : (
        <p role="status" className="text-muted">
          Loading bookings…
        </p>
      )}
    </Card>
  );
}
