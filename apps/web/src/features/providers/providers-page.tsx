// W-33: who pays for credit visits, and what they owe. REQ-PRV-01, REQ-PRV-07, D-36.
// The whole list is here, so searching never asks the server.
import { PROVIDER_KINDS, type labContext, type AnswerOf } from '@labflow/contracts';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { priceLabel } from '../../shared/data/catalogue.js';
import {
  providerBalancesQuery,
  type ProviderBalances,
} from '../../shared/data/provider-billing.js';
import {
  daysLabel,
  PROVIDER_LABELS,
  providersQuery,
  type ProviderRow,
} from '../../shared/data/providers.js';
import { useKept, useTitle, useWide } from '../../shared/lib/hooks.js';
import { actionError } from '../../shared/lib/step-up.js';
import { Button } from '../../shared/ui/button.js';
import { Checkbox, Field } from '../../shared/ui/field.js';
import { ErrorNote, textLink } from '../../shared/ui/surface.js';
import { Balances, PickProvider } from './balances.js';
import { KindChip, StatusChip } from './chips.js';
import { ProviderSheet } from './provider-form.js';

type ActiveLab = AnswerOf<typeof labContext>;
const KINDS = [
  { value: null, label: 'All' },
  ...PROVIDER_KINDS.map((value) => ({ value, label: PROVIDER_LABELS[value] })),
];

export function ProvidersPage({ active: { lab, permissions } }: { readonly active: ActiveLab }) {
  useTitle('Providers');
  const wide = useWide();
  const { data, error, refetch } = useQuery(providersQuery(lab.id));
  const all = useKept(data);
  const money = useQuery(providerBalancesQuery(lab.id));
  const [adding, setAdding] = useState(false);
  const [billing, setBilling] = useState(false);
  const bills =
    wide && lab.status === 'active' && permissions.includes('billing.provider_invoices.manage');
  const canEdit = wide && lab.status !== 'suspended' && permissions.includes('providers.manage');
  const add = (
    <Button
      onClick={() => {
        setAdding(true);
      }}
    >
      Add provider
    </Button>
  );
  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-h1">Providers</h1>
          <p className="text-muted">
            Insurers, hospitals, clinics and doctors who pay for credit visits.
          </p>
        </div>
        {all && all.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {bills && (
              <Button
                variant="secondary"
                onClick={() => {
                  setBilling(true);
                }}
              >
                Make provider invoice
              </Button>
            )}
            {canEdit && add}
          </div>
        )}
      </div>
      {error && !all && (
        <>
          <ErrorNote>{actionError(error)}</ErrorNote>
          <Button className="self-start" onClick={() => void refetch()}>
            Try again
          </Button>
        </>
      )}
      {!all && !error && (
        <p role="status" className="text-muted">
          Loading…
        </p>
      )}
      {all?.length === 0 && (
        <div className="flex flex-col items-start gap-4 rounded-lg border border-line bg-surface p-6 shadow-sm">
          <p role="status">
            No providers yet.{' '}
            {canEdit
              ? 'Add the insurers, hospitals, clinics and doctors who pay for credit visits.'
              : 'A Lab Admin or a Finance Officer adds them.'}
          </p>
          {canEdit && add}
        </div>
      )}
      {all && all.length > 0 && (
        <>
          {money.data && <Balances sums={money.data} />}
          {money.error && (
            <div className="flex flex-wrap items-center gap-3">
              <ErrorNote>The amounts didn't load.</ErrorNote>
              <Button variant="secondary" onClick={() => void money.refetch()}>
                Try again
              </Button>
            </div>
          )}
          <Providers all={all} labSlug={lab.slug} wide={wide} money={money.data} />
        </>
      )}
      {billing && bills && all && (
        <PickProvider
          all={all}
          labSlug={lab.slug}
          onClose={() => {
            setBilling(false);
          }}
        />
      )}
      {adding && canEdit && (
        <ProviderSheet
          labId={lab.id}
          provider={null}
          onClose={() => {
            setAdding(false);
          }}
        />
      )}
    </>
  );
}

function Providers({
  all,
  labSlug,
  wide,
  money,
}: {
  readonly all: readonly ProviderRow[];
  readonly labSlug: string;
  readonly wide: boolean;
  /** undefined: not loaded. */
  readonly money: ProviderBalances | undefined;
}) {
  const owes = money && new Map(money.providers.map((b) => [b.providerId, b]));
  const [typed, setTyped] = useState('');
  const [kind, setKind] = useState<ProviderRow['kind'] | null>(null);
  const [inactive, setInactive] = useState(false);
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
  const rows = all.filter(
    (p) =>
      (inactive || p.active) &&
      (kind === null || p.kind === kind) &&
      words.every((w) => p.name.toLowerCase().includes(w)),
  );
  const List = wide ? ProviderTable : Cards;
  return (
    <>
      <section
        aria-label="Find providers"
        className="flex flex-wrap items-end gap-5 rounded-lg border border-line bg-surface p-6 shadow-sm"
      >
        <div className="min-w-[200px] flex-1">
          <Field
            label="Search providers"
            type="search"
            placeholder="Name"
            autoComplete="off"
            spellCheck={false}
            maxLength={100}
            value={typed}
            onChange={(e) => {
              setTyped(e.target.value);
            }}
          />
        </div>
        <div role="group" aria-label="Type" className="flex flex-wrap gap-2">
          {KINDS.map((k) => (
            <button
              key={k.label}
              type="button"
              aria-pressed={kind === k.value}
              onClick={() => {
                setKind(k.value);
              }}
              className="rounded-full border border-line-strong bg-surface px-3 py-1.5 font-medium hover:bg-sunken aria-pressed:border-primary aria-pressed:bg-primary-subtle aria-pressed:text-primary-strong"
            >
              {k.label}
            </button>
          ))}
        </div>
        <div className="pb-2">
          <Checkbox
            label="Show inactive"
            checked={inactive}
            onChange={(e) => {
              setInactive(e.target.checked);
            }}
          />
        </div>
      </section>
      <section
        aria-label="Providers"
        className="flex flex-col gap-4 rounded-lg border border-line bg-surface p-6 shadow-sm"
      >
        {rows.length > 0 && <List rows={rows} labSlug={labSlug} owes={owes} />}
        <p role="status" className="break-words text-muted">
          {rows.length > 0
            ? `Showing ${String(rows.length)} of ${String(all.length)} ${all.length === 1 ? 'provider' : 'providers'}`
            : words.length > 0
              ? `No provider matches "${typed.trim()}". Check the spelling, or show inactive providers.`
              : 'No providers here.'}
        </p>
      </section>
    </>
  );
}

interface ListProps {
  readonly rows: readonly ProviderRow[];
  readonly labSlug: string;
  readonly owes: ReadonlyMap<string, ProviderBalances['providers'][number]> | undefined;
}
const NUMBERS = ['Patients this month', 'Owed to us', 'Overdue'];
const red = (money: string): string => (Number(money) > 0 ? 'font-medium text-danger' : '');
const CELL = 'px-3 py-3 first:pl-0 last:pr-0';
/** Reaches over the whole row, so a click anywhere on it opens the provider. */
const Name = ({ row, labSlug }: { readonly row: ProviderRow; readonly labSlug: string }) => (
  <Link
    to="/l/$labSlug/finance/providers/$providerId"
    params={{ labSlug, providerId: row.id }}
    className={`${textLink} break-words after:absolute after:inset-0`}
  >
    {row.name}
  </Link>
);

function ProviderTable({ rows, labSlug, owes }: ListProps) {
  return (
    <div className="relative overflow-x-auto">
      <table
        className={`w-full border-collapse text-left ${owes ? 'min-w-[860px]' : 'min-w-[540px]'}`}
      >
        <thead>
          <tr className="border-b border-line">
            {['Provider', 'Type', 'Pays in', ...(owes ? NUMBERS : []), 'Status'].map((name) => (
              <th
                key={name}
                scope="col"
                className={`text-small text-subtle ${CELL} ${NUMBERS.includes(name) ? 'text-right' : ''}`}
              >
                {name}
              </th>
            ))}
            <td />
          </tr>
        </thead>
        <tbody>
          {rows.map((p) => (
            <tr key={p.id} className="relative border-b border-line last:border-0 hover:bg-sunken">
              <td className={CELL}>
                <Name row={p} labSlug={labSlug} />
              </td>
              <td className={CELL}>
                <KindChip kind={p.kind} />
              </td>
              <td className={`whitespace-nowrap ${CELL}`}>{daysLabel(p.termsDays)}</td>
              {owes && (
                <>
                  <td className={`text-right font-mono ${CELL}`}>
                    {owes.get(p.id)?.patientsThisMonth ?? 0}
                  </td>
                  <td className={`text-right font-mono whitespace-nowrap ${CELL}`}>
                    {priceLabel(owes.get(p.id)?.owed ?? '0.00')}
                  </td>
                  <td
                    className={`text-right font-mono whitespace-nowrap ${CELL} ${red(owes.get(p.id)?.overdue ?? '0')}`}
                  >
                    {priceLabel(owes.get(p.id)?.overdue ?? '0.00')}
                  </td>
                </>
              )}
              <td className={CELL}>
                <StatusChip active={p.active} />
              </td>
              <td className={`w-5 text-subtle ${CELL}`}>
                <ChevronRight aria-hidden className="size-5" />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Cards({ rows, labSlug, owes }: ListProps) {
  return (
    <ul className="flex flex-col">
      {rows.map((p) => (
        <li
          key={p.id}
          className="relative flex items-start justify-between gap-3 border-b border-line py-3 last:border-0"
        >
          <span className="min-w-0">
            <Name row={p} labSlug={labSlug} />
            <span className="block text-muted">Pays in {daysLabel(p.termsDays)}</span>
            {owes && (
              <span className="block">
                Owes <span className="font-mono">{priceLabel(owes.get(p.id)?.owed ?? '0.00')}</span>
                {Number(owes.get(p.id)?.overdue ?? 0) > 0 && (
                  <span className="text-danger">
                    , {priceLabel(owes.get(p.id)?.overdue ?? '0.00')} overdue
                  </span>
                )}
              </span>
            )}
          </span>
          <span className="flex shrink-0 flex-col items-end gap-1">
            <KindChip kind={p.kind} />
            {!p.active && <StatusChip active={false} />}
          </span>
        </li>
      ))}
    </ul>
  );
}
