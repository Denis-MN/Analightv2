// One patient's visits, on their page (W-04). REQ-PAT-03, SEC-C-51.
// Each visit opens its own page, where its report is.
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { priceLabel } from '../../shared/data/catalogue.js';
import { INVOICE_STATUS, patientVisitsQuery } from '../../shared/data/visits.js';
import { useCleared } from '../../shared/lib/hooks.js';
import { dayOf } from '../../shared/lib/labels.js';
import { actionError } from '../../shared/lib/step-up.js';
import { LinkButton } from '../../shared/ui/button.js';
import { Badge, Card, ErrorNote, textLink } from '../../shared/ui/surface.js';

export function PatientVisits({
  labId,
  labSlug,
  patientId,
}: {
  readonly labId: string;
  readonly labSlug: string;
  readonly patientId: string;
}) {
  const cleared = useCleared();
  const query = useQuery({ ...patientVisitsQuery(labId, patientId), enabled: !cleared });
  const visits = cleared ? undefined : query.data;
  return (
    <Card title="Visits">
      {visits ? (
        visits.length === 0 ? (
          <p className="text-muted">No visits yet.</p>
        ) : (
          <ul className="flex flex-col">
            {visits.map((v) => {
              const status = INVOICE_STATUS[v.invoice.status];
              return (
                <li
                  key={v.id}
                  className="flex flex-wrap items-start justify-between gap-x-5 gap-y-2 border-b border-line py-3 first:pt-0 last:border-0 last:pb-0"
                >
                  <div className="flex min-w-0 flex-1 basis-52 flex-col items-start gap-1">
                    <span>
                      {dayOf(v.collected.date)},{' '}
                      <span className="font-mono">{v.collected.time}</span>
                    </span>
                    <span className="text-small text-muted">
                      <Link
                        to="/l/$labSlug/visits/$visitId"
                        params={{ labSlug, visitId: v.id }}
                        className={`font-mono ${textLink}`}
                      >
                        {v.visitNumber}
                      </Link>{' '}
                      · <span className="font-mono">{v.invoice.invoiceNumber}</span>
                    </span>
                    <ul aria-label="Tests" className="flex flex-wrap gap-1">
                      {v.orders.map((o) => (
                        <li
                          key={o.id}
                          className="text-small max-w-full rounded-full bg-sunken px-2 py-1 break-words"
                        >
                          {o.cancelled ? <s>{o.name}</s> : o.name}
                          {o.cancelled && ' (cancelled)'}
                        </li>
                      ))}
                    </ul>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="font-mono">{priceLabel(v.invoice.total)}</span>
                    <Badge tone={status.tone}>{status.label}</Badge>
                  </div>
                </li>
              );
            })}
          </ul>
        )
      ) : query.error && !cleared ? (
        <div className="flex flex-col items-start gap-3">
          <ErrorNote>{actionError(query.error)}</ErrorNote>
          <LinkButton onClick={() => void query.refetch()}>Try again</LinkButton>
        </div>
      ) : (
        <p role="status" className="text-muted">
          Loading visits…
        </p>
      )}
    </Card>
  );
}
