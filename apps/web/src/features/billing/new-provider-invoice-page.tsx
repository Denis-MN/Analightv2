// W-35, making one: pick the days, untick what waits, create. REQ-PRV-05, D-02, SEC-C-51.
import { createProviderInvoice } from '@labflow/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import { plusDays } from '../../shared/data/billing.js';
import { priceLabel, type ActiveLab } from '../../shared/data/catalogue.js';
import {
  billableQuery,
  centsOf,
  moneyOf,
  pickedKey,
  visitsLabel,
} from '../../shared/data/provider-billing.js';
import { daysLabel, providerQuery } from '../../shared/data/providers.js';
import { call } from '../../shared/lib/api.js';
import { isDay, lastMonth, todayHere } from '../../shared/lib/days.js';
import { useCleared, useTitle, useWide } from '../../shared/lib/hooks.js';
import { dayOf } from '../../shared/lib/labels.js';
import { actionError } from '../../shared/lib/step-up.js';
import { Button } from '../../shared/ui/button.js';
import { Field } from '../../shared/ui/field.js';
import { Card, ErrorNote, QuietNote, textLink, WarnNote } from '../../shared/ui/surface.js';
import { useChange } from './change.js';
import { VisitsToBill } from './provider-visits.js';

export function NewProviderInvoicePage({
  active: { lab },
  providerId,
}: {
  readonly active: ActiveLab;
  readonly providerId: string;
}) {
  useTitle('New provider invoice');
  const wide = useWide();
  const cleared = useCleared();
  const client = useQueryClient();
  const navigate = useNavigate();
  const { busy, problem, run } = useChange(lab.id);
  // Ticked on the provider's page: those visits, whatever their day.
  const [picked] = useState(
    () => client.getQueryData<readonly string[]>(pickedKey(lab.id, providerId)) ?? null,
  );
  const [days, setDays] = useState(() => (picked ? { from: '', to: '' } : lastMonth()));
  const [unticked, setUnticked] = useState<ReadonlySet<string> | null>(null);
  const last = useRef({ sent: '', key: '' });
  const wrongOrder = isDay(days.from) && isDay(days.to) && days.from > days.to;
  const asks = {
    ...(isDay(days.from) ? { from: days.from } : {}),
    ...(isDay(days.to) ? { to: days.to } : {}),
  };
  const provider = useQuery(providerQuery(lab.id, providerId));
  const query = useQuery({
    ...billableQuery(lab.id, providerId, asks),
    enabled: !cleared && wide && !wrongOrder && lab.status === 'active',
  });
  const found = cleared || wrongOrder ? undefined : query.data;
  const visits = found?.data ?? [];
  const off =
    unticked ??
    new Set(picked ? visits.map((v) => v.invoiceId).filter((id) => !picked.includes(id)) : []);
  const chosen = visits.filter((v) => !off.has(v.invoiceId));
  const total = moneyOf(chosen.reduce((sum, v) => sum + centsOf(v.total), 0));
  const terms = provider.data?.termsDays;
  const create = async (): Promise<void> => {
    const body = {
      providerId,
      invoiceIds: chosen.map((v) => v.invoiceId),
      expectedTotal: total,
    };
    const sent = JSON.stringify(body);
    if (last.current.sent !== sent) last.current = { sent, key: crypto.randomUUID() };
    let made = '';
    const saved = await run(
      async () => {
        const { id } = await call(createProviderInvoice, {
          params: { labId: lab.id },
          body,
          idempotencyKey: last.current.key,
        });
        made = id;
        client.removeQueries({ queryKey: pickedKey(lab.id, providerId) });
      },
      'Provider invoice created',
      () => undefined,
    );
    if (!saved) return;
    await navigate({
      to: '/l/$labSlug/finance/providers/$providerId/invoices/$prvId',
      params: { labSlug: lab.slug, providerId, prvId: made },
      replace: true,
    });
  };
  const pick = (field: 'from' | 'to') => (e: { target: { value: string } }) => {
    setDays({ ...days, [field]: e.target.value });
    setUnticked(null);
  };
  return (
    <>
      <nav aria-label="Breadcrumb" className="break-words text-muted">
        <Link
          to="/l/$labSlug/finance/providers"
          params={{ labSlug: lab.slug }}
          className={textLink}
        >
          Providers
        </Link>{' '}
        /{' '}
        <Link
          to="/l/$labSlug/finance/providers/$providerId"
          params={{ labSlug: lab.slug, providerId }}
          className={textLink}
        >
          {provider.data?.name ?? 'Provider'}
        </Link>{' '}
        / New invoice
      </nav>
      <h1 className="text-h1 break-words">
        New invoice{provider.data ? ` for ${provider.data.name}` : ''}
      </h1>
      {provider.error && <ErrorNote>{actionError(provider.error)}</ErrorNote>}
      {lab.status === 'pending_review' ? (
        <QuietNote>Provider invoices can't be made until your lab is verified.</QuietNote>
      ) : lab.status !== 'active' ? (
        <QuietNote>Your lab is read only, so no invoices can be made.</QuietNote>
      ) : !wide ? (
        <QuietNote>Use a computer to make a provider invoice.</QuietNote>
      ) : (
        <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
          <Card title="Visits not billed yet">
            <div className="flex flex-wrap gap-4">
              <Field label="From" type="date" value={days.from} onChange={pick('from')} />
              <Field
                label="To"
                type="date"
                value={days.to}
                error={wrongOrder ? 'Choose a day after From.' : null}
                onChange={pick('to')}
              />
            </div>
            {query.error && !cleared && (
              <>
                <ErrorNote>{actionError(query.error)}</ErrorNote>
                <Button className="self-start" onClick={() => void query.refetch()}>
                  Try again
                </Button>
              </>
            )}
            {!found && !query.error && !wrongOrder && (
              <p role="status" className="text-muted">
                Loading visits…
              </p>
            )}
            {found?.more && (
              <WarnNote>
                Only the first {visits.length} visits are here. Pick fewer days for the rest.
              </WarnNote>
            )}
            {found && visits.length === 0 && <p role="status">No visits to bill in these days.</p>}
            {visits.length > 0 && (
              <VisitsToBill visits={visits} unticked={off} onChange={setUnticked} />
            )}
          </Card>
          <Card title="Summary">
            <dl className="flex flex-col gap-2">
              <div className="flex justify-between gap-4">
                <dt className="text-muted">Visits</dt>
                <dd>{visitsLabel(chosen.length)}</dd>
              </div>
              <div className="flex justify-between gap-4 font-semibold">
                <dt>Total</dt>
                <dd className="font-mono">{priceLabel(total)}</dd>
              </div>
            </dl>
            {terms !== undefined && (
              <p className="text-muted">
                Due {dayOf(plusDays(todayHere(), terms))}, pays in {daysLabel(terms)}
              </p>
            )}
            <p className="text-muted">The prices of these visits are locked once it is created.</p>
            {problem && <ErrorNote>{problem}</ErrorNote>}
            <Button
              busy={busy}
              disabled={chosen.length === 0 || query.isFetching}
              onClick={() => void create()}
            >
              Create provider invoice
            </Button>
          </Card>
        </div>
      )}
    </>
  );
}
