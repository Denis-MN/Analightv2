// W-07: what waits at the bench, by visit. REQ-LAB-01, REQ-LAB-05, REQ-ORD-06,
// REQ-LAB-15, SEC-C-51.
import type { BenchStatus } from '@labflow/contracts';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ArrowRight, Ellipsis, TriangleAlert } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { useState, type ReactNode } from 'react';
import { catalogueQuery, type ActiveLab } from '../../shared/data/catalogue.js';
import { ageLabel, SEX_LABELS } from '../../shared/data/patients.js';
import {
  countOf,
  momentOf,
  waited,
  worklistQuery,
  type BenchVisit,
} from '../../shared/data/results.js';
import { useCleared, useTitle, useWide } from '../../shared/lib/hooks.js';
import { actionError } from '../../shared/lib/step-up.js';
import { Button } from '../../shared/ui/button.js';
import { Field, SelectField } from '../../shared/ui/field.js';
import { usePortal } from '../../shared/ui/portal.js';
import { Badge, ErrorNote, InitialsTile, QuietNote } from '../../shared/ui/surface.js';
import { HistoryDrawer } from './history.js';
import { ResultEntry } from './result-entry.js';

export const SHOWS = ['pending', 'returned', 'completed', 'all'] as const;
export type Show = (typeof SHOWS)[number];
/** In the address, so they are still there after a look at something else. Never the words typed (SEC-B-06). */
export interface Filters {
  readonly show?: Show;
  readonly day?: string;
  readonly category?: string;
}
type Order = BenchVisit['orders'][number];
export interface Cancelling {
  readonly order: Order;
  readonly last: boolean;
  readonly onClose: () => void;
}

const long = new Intl.DateTimeFormat('en-GB', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  timeZone: 'UTC',
});
/** "Today · Monday 7 December", with the year when it is another one. */
const heading = (day: string, today: string): string =>
  `${day === today ? 'Today · ' : ''}${long.format(Date.parse(`${day}T00:00:00Z`)).replace(',', '')}${day.slice(0, 4) === today.slice(0, 4) ? '' : ` ${day.slice(0, 4)}`}`;

export function WorkbenchPage({
  active: { lab, permissions, roleNames },
  filters,
  onFilters,
  cancelDialog,
}: {
  readonly active: ActiveLab;
  readonly filters: Filters;
  readonly onFilters: (filters: Filters) => void;
  /** The same as on the visit page (W-06). It belongs to orders, so the router brings it. */
  readonly cancelDialog: (cancelling: Cancelling) => ReactNode;
}) {
  useTitle('Workbench');
  const wide = useWide();
  const cleared = useCleared();
  const enters = lab.status === 'active' && wide && permissions.includes('results.enter');
  const amends = lab.status === 'active' && wide && permissions.includes('results.amend');
  const cancels = lab.status === 'active' && wide && permissions.includes('orders.cancel');
  const show = filters.show ?? (permissions.includes('results.enter') ? 'pending' : 'all');
  // The lab's own today comes with every answer. Until then nobody has to know it.
  const pending = useQuery({ ...worklistQuery(lab.id, { status: 'pending' }), enabled: !cleared });
  const today = pending.data?.today;
  const day = filters.day ?? today;
  /** These two show every day. */
  const everyDay = show === 'pending' || show === 'returned';
  const other = useQuery({
    ...worklistQuery(
      lab.id,
      everyDay ? { status: 'returned' } : { status: show, from: day ?? '', to: day ?? '' },
    ),
    enabled: !cleared && show !== 'pending' && (everyDay || day !== undefined),
    placeholderData: keepPreviousData,
  });
  const query = show === 'pending' ? pending : other;
  const failed = pending.error ?? query.error;
  const data = cleared ? undefined : query.data;
  const counts = cleared ? undefined : pending.data?.counts;
  const categories = useQuery({
    ...catalogueQuery(lab.id),
    enabled: permissions.includes('catalog.read'),
  }).data?.categories;

  const [words, setWords] = useState('');
  const [entering, setEntering] = useState<string | null>(null);
  const [looking, setLooking] = useState<string | null>(null);
  /** Ids only, so the names go with the list. */
  const [cancelling, setCancelling] = useState<string | null>(null);

  const parts = words.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = data?.data.filter((v) => {
    const text = `${v.patient.fullName} ${v.patient.patientNumber}`.toLowerCase();
    return (
      parts.every((p) => text.includes(p)) &&
      (filters.category === undefined ||
        v.orders.some((o) => o.tests.some((t) => t.categoryId === filters.category)))
    );
  });
  const narrowed = parts.length > 0 || filters.category !== undefined;
  const days = [...new Set(shown?.map((v) => v.ordered.date))];
  const visit = data?.data.find((v) => v.orders.some((o) => o.id === cancelling));
  const order = visit?.orders.find((o) => o.id === cancelling);
  const set = (change: { [K in keyof Filters]: Filters[K] | undefined }): void => {
    const all = Object.entries({ ...filters, ...change }).filter(([, v]) => v !== undefined);
    onFilters(Object.fromEntries(all));
  };
  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-h1">Workbench</h1>
          <p className="text-muted">Tests grouped by visit, oldest first</p>
        </div>
        <div role="group" aria-label="Show" className="flex rounded-full bg-sunken p-1">
          {SHOWS.map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={show === s}
              onClick={() => {
                set({
                  show: s,
                  ...(s === 'pending' || s === 'returned' ? { day: undefined } : {}),
                });
              }}
              className="h-8 rounded-full px-4 font-medium text-muted aria-pressed:bg-surface aria-pressed:text-ink aria-pressed:shadow-sm pointer-coarse:h-11"
            >
              {s === 'pending'
                ? `Pending${counts ? ` · ${String(counts.pending)}` : ''}`
                : s === 'returned'
                  ? `Returned${counts ? ` · ${String(counts.returned)}` : ''}`
                  : s === 'completed'
                    ? 'Completed'
                    : 'All'}
            </button>
          ))}
        </div>
      </div>
      <dl className="grid grid-cols-2 gap-3 md:grid-cols-3">
        <Tile name="Waiting at the bench" count={counts?.pending}>
          {counts?.oldest && (
            <span className="text-small rounded-full bg-badge-amber-bg px-2 py-1 text-badge-amber-fg">
              Oldest {waited(counts.oldest, pending.dataUpdatedAt)}
            </span>
          )}
        </Tile>
        <Tile name="Returned to you" count={counts?.returned}>
          {counts !== undefined && counts.returned > 0 && <Badge tone="red">To enter again</Badge>}
        </Tile>
        <Tile name="Completed today" count={counts?.completedToday} />
      </dl>
      <div className="grid items-end gap-3 md:grid-cols-[minmax(0,1fr)_220px_180px]">
        <Field
          label="Patient name or ID"
          type="search"
          autoComplete="off"
          value={words}
          onChange={(e) => {
            setWords(e.target.value);
          }}
        />
        <SelectField
          label="Category"
          value={filters.category ?? ''}
          options={[
            { value: '', label: 'All categories' },
            ...(categories ?? []).map((c) => ({ value: c.id, label: c.name })),
          ]}
          onChange={(e) => {
            set({ category: e.target.value === '' ? undefined : e.target.value });
          }}
        />
        {!everyDay && day !== undefined && today !== undefined && (
          <DayField
            // New for another day, so what was half typed doesn't stay.
            key={day}
            label={show === 'completed' ? 'Completed on' : 'Ordered on'}
            day={day}
            today={today}
            onDay={(picked) => {
              set({ day: picked === today ? undefined : picked });
            }}
          />
        )}
      </div>
      {!shown ? (
        failed && !cleared ? (
          <>
            <ErrorNote>{actionError(failed)}</ErrorNote>
            <Button
              className="self-start"
              onClick={() => {
                void (pending.error ? pending : query).refetch();
              }}
            >
              Try again
            </Button>
          </>
        ) : (
          <p role="status" className="text-muted">
            Loading the workbench…
          </p>
        )
      ) : (
        <div aria-busy={query.isPlaceholderData} className="flex flex-col gap-6">
          {data?.more && (
            <QuietNote>
              Only the oldest {data.data.length} visits are shown. The others appear as these are
              done.
            </QuietNote>
          )}
          {shown.length === 0 && (
            <p role="status">
              {narrowed
                ? 'No visit here matches. Change the search or the category.'
                : show === 'pending'
                  ? 'Nothing waiting. New orders appear here as reception confirms them.'
                  : show === 'returned'
                    ? 'Nothing was sent back.'
                    : show === 'completed'
                      ? 'No visit was completed on this day.'
                      : 'Nothing was ordered on this day.'}
            </p>
          )}
          {days.map((d) => {
            const of = shown.filter((v) => v.ordered.date === d);
            return (
              <section key={d} aria-label={heading(d, today ?? d)} className="flex flex-col gap-3">
                <div className="flex items-center gap-3 text-muted">
                  <h2 className="text-[12px] font-semibold tracking-[0.08em] uppercase">
                    {heading(d, today ?? d)}
                  </h2>
                  <span aria-hidden className="h-px flex-1 bg-line" />
                  <span>{countOf(of.length, 'visit')}</span>
                </div>
                <ul className="flex flex-col gap-3">
                  {of.map((v) => (
                    <VisitCard
                      key={v.visitId}
                      visit={v}
                      oldest={show === 'pending' && v === data?.data[0]}
                      enters={enters}
                      cancels={cancels}
                      amends={amends}
                      onEnter={() => {
                        setEntering(v.visitId);
                      }}
                      onHistory={() => {
                        setLooking(v.visitId);
                      }}
                      onCancel={setCancelling}
                    />
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      )}
      {entering !== null && (
        <ResultEntry
          labId={lab.id}
          visitId={entering}
          onClose={() => {
            setEntering(null);
          }}
        />
      )}
      {looking !== null && (
        <HistoryDrawer
          labId={lab.id}
          visitId={looking}
          amends={amends}
          names={roleNames}
          onClose={() => {
            setLooking(null);
          }}
        />
      )}
      {order &&
        visit &&
        cancelDialog({
          order,
          last: visit.orders.length === 1,
          onClose: () => {
            setCancelling(null);
          },
        })}
    </>
  );
}

/**
 * A date typed by hand passes through years like 0002 on its way. Only a day that can
 * be meant is asked for: each look at an old day is recorded and counted (SEC-C-74).
 */
function DayField({
  label,
  day,
  today,
  onDay,
}: {
  readonly label: string;
  readonly day: string;
  readonly today: string;
  readonly onDay: (day: string) => void;
}) {
  const [typed, setTyped] = useState(day);
  return (
    <Field
      label={label}
      type="date"
      min="2000-01-01"
      max={today}
      value={typed}
      onChange={(e) => {
        const picked = e.target.value;
        setTyped(picked);
        if (picked >= '2000-01-01' && picked <= today && picked !== day) onDay(picked);
      }}
      onBlur={() => {
        setTyped(day);
      }}
    />
  );
}

function Tile({
  name,
  count,
  children,
}: {
  readonly name: string;
  readonly count: number | undefined;
  readonly children?: ReactNode;
}) {
  return (
    <div className="flex flex-col-reverse justify-end rounded-lg border border-line bg-surface px-5 py-4 shadow-sm">
      <dt className="text-muted">{name}</dt>
      <dd className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-[28px] leading-9 font-bold tabular-nums">{count ?? '–'}</span>
        {children}
      </dd>
    </div>
  );
}

const ITEM =
  'cursor-default rounded-sm px-3 py-2 break-words outline-none data-highlighted:bg-sunken';

function VisitCard({
  visit: v,
  oldest,
  enters,
  cancels,
  amends,
  onEnter,
  onHistory,
  onCancel,
}: {
  readonly visit: BenchVisit;
  readonly oldest: boolean;
  readonly enters: boolean;
  readonly cancels: boolean;
  readonly amends: boolean;
  readonly onEnter: () => void;
  readonly onHistory: () => void;
  readonly onCancel: (orderId: string) => void;
}) {
  const portal = usePortal();
  const tests = v.orders.flatMap((o) => o.tests);
  const done = tests.filter((t) => t.amending || !TO_DO.has(t.status)).length;
  const sentBack = tests.filter((t) => t.status === 'returned');
  // An amendment isn't entered again. Whoever may amend changes or withdraws it (W-10).
  const returned = sentBack.filter((t) => !t.amending);
  const amendment = sentBack.length > returned.length;
  const seen = tests.some((t) => t.status !== 'pending');
  // A released result can't be changed here (REQ-LAB-10).
  const open = tests.some((t) =>
    t.amending ? t.status === 'to_release' : t.status !== 'released',
  );
  const label =
    returned.length > 0
      ? 'Re-enter'
      : done < tests.length
        ? 'Enter results'
        : tests.some((t) => t.status === 'to_release')
          ? 'Release results'
          : 'Change results';
  const name = v.patient.fullName;
  const untouched = cancels
    ? v.orders.filter((o) => o.tests.every((t) => t.status === 'pending'))
    : [];
  return (
    <li
      aria-label={`${name}, ${v.visitNumber}`}
      className={`flex flex-col gap-3 rounded-lg border bg-surface p-5 shadow-sm max-md:p-4 ${oldest ? 'border-primary/40' : 'border-line'}`}
    >
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
        <div className="flex min-w-0 flex-1 basis-72 items-center gap-3">
          <InitialsTile name={name} round size="size-11" />
          <div className="min-w-0">
            <p className="text-[16px] leading-6 font-semibold break-words">{name}</p>
            <p className="break-words text-muted">
              <span className="font-mono">{v.patient.patientNumber}</span> ·{' '}
              {SEX_LABELS[v.patient.sex]}, {ageLabel(v.patient.age)} · Referred by{' '}
              {v.requestedBy ?? 'Self'} · {[...new Set(tests.map((t) => t.specimen))].join(', ')}
            </p>
          </div>
        </div>
        <p className="text-muted">
          Ordered <span className="font-mono text-ink">{v.ordered.time}</span>
        </p>
        <div className="w-40">
          <p className="text-muted">
            {done} of {tests.length} entered
          </p>
          <div aria-hidden className="mt-1 h-1.5 overflow-hidden rounded-full bg-sunken">
            {/* A step of 5%, as a class: our CSP allows no style on an element. */}
            <div className={`h-full rounded-full bg-primary ${barOf(done, tests.length)}`} />
          </div>
        </div>
        <div className="flex items-center gap-1">
          {enters && open && (
            <Button
              variant={label === 'Change results' ? 'secondary' : 'primary'}
              aria-label={`${label === 'Re-enter' ? 'Re-enter results' : label} of ${name}, ${v.visitNumber}`}
              onClick={onEnter}
            >
              <span className="flex items-center gap-2">
                {label}
                <ArrowRight aria-hidden className="size-4" />
              </span>
            </Button>
          )}
          {amends && amendment && (
            <Button
              variant="secondary"
              aria-label={`Open amendment of ${name}, ${v.visitNumber}`}
              onClick={onHistory}
            >
              Open amendment
            </Button>
          )}
          {(seen || untouched.length > 0) && (
            <DropdownMenu.Root modal={false}>
              <DropdownMenu.Trigger
                aria-label={`More for ${name}, ${v.visitNumber}`}
                className="grid size-9 place-items-center rounded-sm text-muted hover:bg-sunken pointer-coarse:size-11"
              >
                <Ellipsis aria-hidden className="size-5" />
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal container={portal}>
                <DropdownMenu.Content
                  align="end"
                  sideOffset={6}
                  // Each opens a dialog, which takes the focus.
                  onCloseAutoFocus={(e) => {
                    e.preventDefault();
                  }}
                  className="z-20 max-h-80 w-[240px] overflow-y-auto rounded-lg border border-line bg-surface p-2 shadow-md"
                >
                  {seen && (
                    <DropdownMenu.Item className={ITEM} onSelect={onHistory}>
                      View history
                    </DropdownMenu.Item>
                  )}
                  {untouched.map((o) => (
                    <DropdownMenu.Item
                      key={o.id}
                      className={`${ITEM} text-danger`}
                      onSelect={() => {
                        onCancel(o.id);
                      }}
                    >
                      {v.orders.length === 1 ? 'Cancel order' : `Cancel ${o.name}`}
                    </DropdownMenu.Item>
                  ))}
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          )}
        </div>
      </div>
      {sentBack.length > 0 && <SentBack tests={sentBack} />}
      <ul aria-label="Tests" className="flex flex-wrap gap-2 md:pl-14">
        {v.orders.map((o) => (
          <Chip key={o.id} order={o} />
        ))}
      </ul>
    </li>
  );
}

/** What each approver asked for. One note can be about several tests. */
function SentBack({ tests }: { readonly tests: Order['tests'] }) {
  const notes = new Map<string, Order['tests']>();
  for (const t of tests) {
    const key = `${t.sentBack?.at ?? ''} ${t.sentBack?.comment ?? ''}`;
    notes.set(key, [...(notes.get(key) ?? []), t]);
  }
  return (
    <ul aria-label="Sent back" className="flex flex-col gap-2 md:pl-14">
      {[...notes].map(([key, of]) => {
        const note = of[0]?.sentBack;
        return (
          note && (
            <li
              key={key}
              className="flex gap-3 rounded-sm bg-badge-amber-bg px-3 py-2 text-badge-amber-fg"
            >
              <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
              <div className="min-w-0 break-words">
                <p className="font-medium">
                  {of.map((t) => (t.amending ? `${t.name} (amendment)` : t.name)).join(', ')}
                </p>
                <p className="whitespace-pre-line">“{note.comment}”</p>
                <p>
                  Sent back{note.by !== null && ` by ${note.by}`}, {momentOf(note.at)}
                </p>
              </div>
            </li>
          )
        );
      })}
    </ul>
  );
}

const BARS = [
  'w-0', 'w-[5%]', 'w-[10%]', 'w-[15%]', 'w-[20%]', 'w-[25%]', 'w-[30%]', 'w-[35%]', 'w-[40%]',
  'w-[45%]', 'w-[50%]', 'w-[55%]', 'w-[60%]', 'w-[65%]', 'w-[70%]', 'w-[75%]', 'w-[80%]',
  'w-[85%]', 'w-[90%]', 'w-[95%]', 'w-full',
] as const; // prettier-ignore
/** Never empty once one is in, never full while one is left. */
function barOf(done: number, all: number): string {
  if (done === 0) return BARS[0];
  if (done === all) return 'w-full';
  return BARS[Math.min(19, Math.max(1, Math.round((done / all) * 20)))] ?? BARS[0];
}

const TO_DO: ReadonlySet<BenchStatus> = new Set(['pending', 'returned']);
/** The furthest from done comes first, and is what the order says. */
const STATES = [
  ['returned', 'Returned', 'bg-badge-red-fg'],
  ['pending', 'Pending', 'bg-badge-amber-fg'],
  ['to_release', 'To release', 'bg-badge-teal-fg'],
  ['entered', 'Entered', 'bg-badge-blue-fg'],
  ['checked', 'Checked', 'bg-badge-violet-fg'],
  ['released', 'Released', 'bg-badge-green-fg'],
] as const satisfies readonly (readonly [BenchStatus, string, string])[];

/** The same for a result that was released before. */
const AMENDMENT: Readonly<Record<string, string>> = {
  Returned: 'Amendment sent back',
  'To release': 'Amendment to release',
  Entered: 'Amendment waiting',
  Checked: 'Amendment checked',
};

function Chip({ order: o }: { readonly order: Order }) {
  const [state, label, dot] =
    STATES.find(([s]) => o.tests.some((t) => t.status === s)) ?? STATES[1];
  const same = o.tests.filter((t) => t.status === state);
  const n = same.length;
  const words = same.some((t) => t.amending) ? (AMENDMENT[label] ?? label) : label;
  return (
    <li className="flex max-w-full items-center gap-2 rounded-full border border-line px-3 py-1">
      <span aria-hidden className={`size-2 shrink-0 rounded-full ${dot}`} />
      <span className="min-w-0 break-words">
        {o.name}
        {o.isPackage && ` · ${String(o.tests.length)}`}
      </span>
      <span className="text-small shrink-0 text-muted">
        {n < o.tests.length ? `${String(n)} ${words.toLowerCase()}` : words}
      </span>
    </li>
  );
}
