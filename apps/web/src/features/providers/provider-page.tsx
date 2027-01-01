// W-34: one provider's account. REQ-PRV-01. Its money is the children, which belong to
// billing. Figures and aging come later in P1-13, the agreement in Phase 3.
import type { AnswerOf, labContext } from '@labflow/contracts';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState, type ReactNode } from 'react';
import { daysLabel, providerQuery } from '../../shared/data/providers.js';
import { isApiError } from '../../shared/lib/api.js';
import { useKept, useTitle, useWide } from '../../shared/lib/hooks.js';
import { actionError } from '../../shared/lib/step-up.js';
import { Button } from '../../shared/ui/button.js';
import { ErrorNote, textLink } from '../../shared/ui/surface.js';
import { KindChip, StatusChip } from './chips.js';
import { ProviderSheet } from './provider-form.js';

const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

export function ProviderPage({
  active: { lab, permissions },
  providerId,
  children,
}: {
  readonly active: AnswerOf<typeof labContext>;
  readonly providerId: string;
  readonly children?: ReactNode;
}) {
  // Never the name: a doctor is a person, and titles stay in the browser's history.
  useTitle('Provider');
  const { data, error, refetch } = useQuery(providerQuery(lab.id, providerId));
  const p = useKept(data);
  const [editing, setEditing] = useState(false);
  const wide = useWide();
  const canEdit = wide && lab.status !== 'suspended' && permissions.includes('providers.manage');
  return (
    <>
      <nav aria-label="Breadcrumb">
        <Link
          to="/l/$labSlug/finance/providers"
          params={{ labSlug: lab.slug }}
          className={textLink}
        >
          Providers
        </Link>
        {p && <span className="text-muted"> / {p.name}</span>}
      </nav>
      {!p && !error && (
        <p role="status" className="text-muted">
          Loading…
        </p>
      )}
      {!p && error && isApiError(error, 'NOT_FOUND') && (
        <h1 className="text-h1">We can't find that provider</h1>
      )}
      {!p && error && !isApiError(error, 'NOT_FOUND') && (
        <>
          <ErrorNote>{actionError(error)}</ErrorNote>
          <Button className="self-start" onClick={() => void refetch()}>
            Try again
          </Button>
        </>
      )}
      {p?.inactive && (
        <p role="status" className="rounded-md bg-sunken px-4 py-3 break-words">
          Inactive since {day.format(new Date(p.inactive.since))}: {p.inactive.reason}
        </p>
      )}
      {p && (
        <section className="flex flex-wrap items-start justify-between gap-4 rounded-lg border border-line bg-surface p-6 shadow-sm">
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="text-h1 min-w-0 break-words">{p.name}</h1>
              <KindChip kind={p.kind} />
              <StatusChip active={p.inactive === null} />
            </div>
            <p className="flex flex-wrap gap-x-5 gap-y-1 text-muted">
              <span>
                Pays in <strong className="text-ink">{daysLabel(p.termsDays)}</strong>
              </span>
              {p.contactName && <span className="min-w-0 break-words">{p.contactName}</span>}
              {p.contactPhone && <span className="font-mono">{p.contactPhone}</span>}
              <span className="min-w-0 break-words">
                {p.billingEmail ? `Statements to ${p.billingEmail}` : 'No billing email yet'}
              </span>
            </p>
            {p.address && <p className="break-words text-muted">{p.address}</p>}
          </div>
          {canEdit && (
            <Button
              variant="secondary"
              onClick={() => {
                setEditing(true);
              }}
            >
              Edit provider
            </Button>
          )}
        </section>
      )}
      {p && children}
      {editing && canEdit && p && (
        <ProviderSheet
          labId={lab.id}
          provider={p}
          onClose={() => {
            setEditing(false);
          }}
        />
      )}
    </>
  );
}
