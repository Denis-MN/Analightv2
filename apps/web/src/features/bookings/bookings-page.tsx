// W-05: bookings by day or week. REQ-PAT-07, REQ-PAT-08, SEC-C-51.
import {
  arriveBooking,
  BOOKING_STATUSES,
  cancelBooking,
  createBooking,
  updateBooking,
} from '@labflow/contracts';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useBlocker, useNavigate } from '@tanstack/react-router';
import { ChevronLeft, ChevronRight, Ellipsis } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { useRef, useState } from 'react';
import { call, isApiError } from '../../shared/lib/api.js';
import { useCleared, useTitle, useWide } from '../../shared/lib/hooks.js';
import { actionError } from '../../shared/lib/step-up.js';
import { Button, buttonClass } from '../../shared/ui/button.js';
import { Field } from '../../shared/ui/field.js';
import { ConfirmDialog } from '../../shared/ui/dialog.js';
import { FormDialog, LeaveDialog } from '../../shared/ui/form-dialog.js';
import { usePortal } from '../../shared/ui/portal.js';
import { Badge, ErrorNote, textLink } from '../../shared/ui/surface.js';
import { toast } from '../../shared/ui/toast.js';
import type { ActiveLab } from '../../shared/data/patients.js';
import {
  BookingCard,
  check,
  EMPTY,
  errorsFrom,
  type BookingErrors,
  type BookingForm,
} from './booking-form.js';
import {
  addDays,
  bookingsKey,
  bookingsQuery,
  dayHere,
  dayTitle,
  shortDay,
  STATUS,
  weekOf,
  type Booking,
} from '../../shared/data/bookings.js';

type View = 'day' | 'week';

const formOf = (b: Booking): BookingForm => ({
  patientId: b.patient.id,
  date: b.date,
  time: b.time,
  tests: b.tests.map((t) => t.id),
  notes: b.notes ?? '',
});
const same = (a: BookingForm, b: BookingForm): boolean => JSON.stringify(a) === JSON.stringify(b);

export function BookingsPage({
  active: { lab, permissions },
  patientId,
  onPatientUsed,
}: {
  readonly active: ActiveLab;
  /** From "Book a visit" on a patient's page. */
  readonly patientId: string | null;
  readonly onPatientUsed: () => void;
}) {
  useTitle('Bookings');
  const client = useQueryClient();
  const wide = useWide();
  const cleared = useCleared();
  const navigate = useNavigate();
  const may = wide && lab.status !== 'suspended' && permissions.includes('bookings.manage');
  const orders = wide && lab.status === 'active' && permissions.includes('orders.create');

  // The day ------------------------------------------------------------------------------------
  const [picked, setPicked] = useState<string | null>(null);
  const [chosenView, setView] = useState<View>('day');
  const view = wide ? chosenView : 'day';
  const [labDay, setLabDay] = useState(dayHere);
  const day = picked ?? labDay;
  const week = weekOf(day);
  const [from, to] = view === 'day' ? [day, day] : [week[0] ?? day, week[6] ?? day];
  const query = useQuery({
    ...bookingsQuery(lab.id, from, to),
    enabled: !cleared,
    placeholderData: keepPreviousData,
  });
  const data = cleared ? undefined : query.data;
  // The lab's own today, which this computer may not agree with.
  if (data && data.today !== labDay) setLabDay(data.today);
  const shown = data?.data.filter((b) => b.date >= from && b.date <= to);

  // The form -----------------------------------------------------------------------------------
  const start: BookingForm = { ...EMPTY, patientId };
  const [saved, setSaved] = useState(start);
  const [form, setForm] = useState(start);
  const [changing, setChanging] = useState<{ id: string; version: number } | null>(null);
  const [errors, setErrors] = useState<BookingErrors>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** What to do if they say yes to losing what they typed. */
  const [losing, setLosing] = useState<(() => void) | null>(null);
  const card = useRef<HTMLFormElement>(null);
  const last = useRef({ body: '', key: '' });
  const dirty = !same(form, saved);
  const load = (next: BookingForm, booking: Booking | null): void => {
    setSaved(next);
    setForm(next);
    setChanging(booking && { id: booking.id, version: booking.version });
    setErrors({});
    setProblem(null);
  };
  // A booking that was loaded to be changed goes with the rest of what was loaded.
  if (cleared && changing) load(EMPTY, null);
  const leaving = useBlocker({
    shouldBlockFn: ({ current, next }) =>
      dirty && next.pathname !== current.pathname && !next.pathname.startsWith('/login'),
    enableBeforeUnload: () => dirty,
    withResolver: true,
  });
  const toForm = (): void => {
    card.current?.querySelector<HTMLElement>('input:not(:disabled)')?.focus();
  };
  const clear = (): void => {
    load(EMPTY, null);
    onPatientUsed();
  };
  const change = (b: Booking): void => {
    const open = (): void => {
      load(formOf(b), b);
      setLosing(null);
      toForm();
    };
    if (dirty) setLosing(() => open);
    else open();
  };
  const refresh = () => client.invalidateQueries({ queryKey: bookingsKey(lab.id) });

  const send = async (): Promise<void> => {
    const checked = check(form);
    setProblem(null);
    setErrors(checked.ok ? {} : checked.errors);
    if (!checked.ok) return;
    const { body } = checked;
    setBusy(true);
    try {
      if (changing) {
        await call(updateBooking, {
          params: { labId: lab.id, bookingId: changing.id },
          // Not whose it is: that never changes.
          body: {
            date: body.date,
            time: body.time,
            tests: body.tests,
            notes: body.notes,
            version: changing.version,
          },
        });
        toast('Booking changed');
      } else {
        // The same booking sent again is one booking, so a lost answer can't make two.
        const text = JSON.stringify(body);
        if (last.current.body !== text) last.current = { body: text, key: crypto.randomUUID() };
        await call(createBooking, {
          params: { labId: lab.id },
          body,
          idempotencyKey: last.current.key,
        });
        last.current = { body: '', key: '' };
        toast('Booking saved');
      }
      setPicked(body.date);
      clear();
      void refresh();
    } catch (error) {
      const refused = isApiError(error, 'VALIDATION_FAILED') ? errorsFrom(error.fields) : {};
      if (Object.keys(refused).length > 0) setErrors(refused);
      else setProblem(actionError(error));
      if (isApiError(error, 'VERSION_CONFLICT', 'BOOKING_STATE_CONFLICT')) void refresh();
    } finally {
      setBusy(false);
    }
  };

  // The row actions ------------------------------------------------------------------------------
  const [arriving, setArriving] = useState<string | null>(null);
  /** Another day's booking, asked about first. Its id only, so the name goes with the list. */
  const [asking, setAsking] = useState<string | null>(null);
  const asked = shown?.find((b) => b.id === asking && b.status === 'scheduled');
  const [cancelling, setCancelling] = useState<string | null>(null);
  const [rowProblem, setRowProblem] = useState<string | null>(null);
  const arrive = async (b: Booking): Promise<void> => {
    setArriving(b.id);
    setRowProblem(null);
    try {
      await call(arriveBooking, { params: { labId: lab.id, bookingId: b.id }, body: {} });
      if (changing?.id === b.id) clear();
      toast('Marked as arrived');
      void refresh();
      if (orders) {
        // Their visit, with the booked tests in the cart (REQ-PAT-08).
        await navigate({
          to: '/l/$labSlug/patients/$patientId/order',
          params: { labSlug: lab.slug, patientId: b.patient.id },
          search: { booking: b.id },
        });
      }
    } catch (error) {
      setRowProblem(actionError(error));
    }
    await refresh();
    setArriving(null);
  };

  const step = view === 'day' ? 1 : 7;
  const word = view === 'day' ? 'day' : 'week';
  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-h1">Bookings</h1>
          <p className="text-muted">
            {!may
              ? 'Who is coming, by time.'
              : orders
                ? 'Mark a patient as arrived to open their visit with the booked tests in the cart.'
                : 'Mark a patient as arrived when they come in.'}
          </p>
        </div>
        {may && <Button onClick={toForm}>New booking</Button>}
      </div>
      <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {BOOKING_STATUSES.map((s) => (
          <div
            key={s}
            className="flex flex-col-reverse rounded-lg border border-line bg-surface px-5 py-4 shadow-sm"
          >
            <dt className="text-muted">{STATUS[s].label}</dt>
            <dd className="text-h1">{shown?.filter((b) => b.status === s).length ?? '–'}</dd>
          </div>
        ))}
      </dl>
      <div
        className={
          may
            ? `grid items-start gap-[22px] ${view === 'day' ? 'xl:grid-cols-[minmax(0,1fr)_380px]' : 'min-[1440px]:grid-cols-[minmax(0,1fr)_380px]'}`
            : ''
        }
      >
        <section
          aria-label={view === 'day' ? 'Bookings of the day' : 'Bookings of the week'}
          aria-busy={!data || query.isPlaceholderData}
          className="flex min-w-0 flex-col gap-4 rounded-lg border border-line bg-surface p-6 shadow-sm max-md:p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Step
                label={`Previous ${word}`}
                icon={ChevronLeft}
                onClick={() => {
                  setPicked(addDays(day, -step));
                }}
              />
              <h2 aria-live="polite" className="text-h3 min-w-40 text-center">
                {view === 'day'
                  ? dayTitle(day, labDay)
                  : `${shortDay(week[0] ?? day)} to ${dayTitle(week[6] ?? day, labDay)}`}
              </h2>
              <Step
                label={`Next ${word}`}
                icon={ChevronRight}
                onClick={() => {
                  setPicked(addDays(day, step));
                }}
              />
              {day !== labDay && (
                <Button
                  variant="secondary"
                  onClick={() => {
                    setPicked(null);
                  }}
                >
                  Today
                </Button>
              )}
            </div>
            {wide && (
              <div role="group" aria-label="Show" className="flex rounded-md bg-sunken p-1">
                {(['day', 'week'] as const).map((v) => (
                  <button
                    key={v}
                    type="button"
                    aria-pressed={view === v}
                    onClick={() => {
                      setView(v);
                    }}
                    className="h-8 rounded-sm px-4 font-medium text-muted aria-pressed:bg-surface aria-pressed:text-ink aria-pressed:shadow-sm"
                  >
                    {v === 'day' ? 'Day' : 'Week'}
                  </button>
                ))}
              </div>
            )}
          </div>
          {rowProblem && <ErrorNote>{rowProblem}</ErrorNote>}
          {query.error && !query.data ? (
            <>
              <ErrorNote>{actionError(query.error)}</ErrorNote>
              <Button className="self-start" onClick={() => void query.refetch()}>
                Try again
              </Button>
            </>
          ) : !shown || (query.isPlaceholderData && shown.length === 0) ? (
            <p role="status" className="text-muted">
              Loading bookings…
            </p>
          ) : view === 'week' ? (
            <Week
              days={week}
              today={labDay}
              bookings={shown}
              onDay={(d) => {
                setPicked(d);
                setView('day');
              }}
            />
          ) : shown.length === 0 ? (
            <div className="flex flex-col items-start gap-4">
              <p role="status">No bookings for this day.</p>
              {may && (
                <Button variant="secondary" onClick={toForm}>
                  New booking
                </Button>
              )}
            </div>
          ) : (
            <ul className="flex flex-col">
              {shown.map((b) => (
                <DayRow
                  key={b.id}
                  labSlug={lab.slug}
                  booking={b}
                  may={may}
                  orders={orders}
                  sees={permissions.includes('orders.read')}
                  arriving={arriving === b.id}
                  onArrive={() => {
                    if (b.date === labDay) void arrive(b);
                    else setAsking(b.id);
                  }}
                  onChange={() => {
                    change(b);
                  }}
                  onCancel={() => {
                    setCancelling(b.id);
                  }}
                />
              ))}
            </ul>
          )}
        </section>
        {may && (
          <BookingCard
            // New for each booking, so words typed to find a test don't stay.
            key={changing?.id ?? 'new'}
            lab={lab}
            form={form}
            errors={errors}
            changing={changing !== null}
            busy={busy}
            problem={problem}
            today={labDay}
            cardRef={card}
            onChange={(c) => {
              setForm((now) => ({ ...now, ...c }));
              setErrors((now) =>
                Object.fromEntries(Object.entries(now).filter(([name]) => !(name in c))),
              );
            }}
            onSubmit={() => void send()}
            onClear={clear}
          />
        )}
      </div>
      {asked && (
        <ConfirmDialog
          title={`This booking is for ${dayTitle(asked.date, labDay)}.`}
          text={`Mark ${asked.patient.fullName} as arrived today?`}
          confirm="Mark as arrived"
          cancel="Not now"
          onConfirm={() => {
            setAsking(null);
            void arrive(asked);
          }}
          onCancel={() => {
            setAsking(null);
          }}
        />
      )}
      {cancelling && (
        <CancelDialog
          labId={lab.id}
          bookingId={cancelling}
          onClose={(done) => {
            if (done && changing?.id === cancelling) clear();
            setCancelling(null);
            void refresh();
          }}
        />
      )}
      {losing && (
        <LeaveDialog
          onLeave={losing}
          onStay={() => {
            setLosing(null);
          }}
        />
      )}
      {leaving.status === 'blocked' && (
        <LeaveDialog onLeave={leaving.proceed} onStay={leaving.reset} />
      )}
    </>
  );
}

function Step({
  label,
  icon: Icon,
  onClick,
}: {
  readonly label: string;
  readonly icon: typeof ChevronLeft;
  readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className="grid size-9 shrink-0 place-items-center rounded-sm border border-line hover:bg-sunken pointer-coarse:size-11"
    >
      <Icon aria-hidden className="size-5" />
    </button>
  );
}

const ITEM =
  'cursor-pointer rounded-sm px-3 py-2 outline-none data-highlighted:bg-sunken data-highlighted:text-ink';

export const BookedTests = ({ tests }: Pick<Booking, 'tests'>) =>
  tests.length > 0 && (
    <ul aria-label="Tests" className="flex flex-wrap gap-1">
      {tests.map((t) => (
        <li
          key={t.id}
          className="text-small max-w-full rounded-full bg-sunken px-2 py-1 break-words"
        >
          {t.name}
        </li>
      ))}
    </ul>
  );

function DayRow({
  labSlug,
  booking: b,
  may,
  orders,
  sees,
  arriving,
  onArrive,
  onChange,
  onCancel,
}: {
  readonly labSlug: string;
  readonly booking: Booking;
  readonly may: boolean;
  /** May open a visit. */
  readonly orders: boolean;
  /** May look at one. */
  readonly sees: boolean;
  readonly arriving: boolean;
  readonly onArrive: () => void;
  readonly onChange: () => void;
  readonly onCancel: () => void;
}) {
  const portal = usePortal();
  // Quieter by colour and not by opacity, so it can still be read.
  const over = b.status === 'completed' || b.status === 'cancelled';
  return (
    <li
      className={`flex flex-wrap items-start gap-x-5 gap-y-2 border-b border-line py-3 last:border-0 ${over ? 'text-muted' : ''}`}
    >
      <span className="w-12 pt-px font-mono font-semibold">{b.time}</span>
      <div className="flex min-w-0 flex-1 basis-52 flex-col items-start gap-1">
        <Link
          to="/l/$labSlug/patients/$patientId"
          params={{ labSlug, patientId: b.patient.id }}
          className={`${textLink} max-w-full break-words`}
        >
          {b.patient.fullName}
        </Link>
        <span className="text-small font-mono text-muted">{b.patient.patientNumber}</span>
        {!b.patient.active && <Badge tone="neutral">Deactivated patient</Badge>}
        <BookedTests tests={b.tests} />
        {b.notes && <p className="max-w-full break-words whitespace-pre-line">{b.notes}</p>}
        {b.cancelReason && <p className="max-w-full break-words">Cancelled: {b.cancelReason}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={STATUS[b.status].tone}>{STATUS[b.status].label}</Badge>
        {b.visitId !== null
          ? sees && (
              <Link
                to="/l/$labSlug/visits/$visitId"
                params={{ labSlug, visitId: b.visitId }}
                aria-label={`Open visit of ${b.patient.fullName}, ${b.time}`}
                className={buttonClass('secondary')}
              >
                Open visit
              </Link>
            )
          : orders &&
            b.status === 'arrived' &&
            b.patient.active && (
              <Link
                to="/l/$labSlug/patients/$patientId/order"
                params={{ labSlug, patientId: b.patient.id }}
                search={{ booking: b.id }}
                aria-label={`Open visit of ${b.patient.fullName}, ${b.time}`}
                className={buttonClass('secondary')}
              >
                Open visit
              </Link>
            )}
        {may && b.status === 'scheduled' && (
          <>
            <Button busy={arriving} onClick={onArrive}>
              Mark as arrived
            </Button>
            <DropdownMenu.Root modal={false}>
              <DropdownMenu.Trigger
                aria-label={`More for ${b.patient.fullName}, ${b.time}`}
                className="grid size-9 place-items-center rounded-sm text-muted hover:bg-sunken pointer-coarse:size-11"
              >
                <Ellipsis aria-hidden className="size-5" />
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal container={portal}>
                <DropdownMenu.Content
                  align="end"
                  sideOffset={6}
                  // The item says where the focus goes next: the form, or the dialog.
                  onCloseAutoFocus={(e) => {
                    e.preventDefault();
                  }}
                  className="z-20 w-[200px] rounded-lg border border-line bg-surface p-2 shadow-md"
                >
                  <DropdownMenu.Item className={ITEM} onSelect={onChange}>
                    Change
                  </DropdownMenu.Item>
                  <DropdownMenu.Item
                    className={`${ITEM} text-danger data-highlighted:text-danger`}
                    onSelect={onCancel}
                  >
                    Cancel booking
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          </>
        )}
      </div>
    </li>
  );
}

/** Who is still expected or came. Cancelled ones are left out. */
function Week({
  days,
  today,
  bookings,
  onDay,
}: {
  readonly days: readonly string[];
  readonly today: string;
  readonly bookings: readonly Booking[];
  readonly onDay: (day: string) => void;
}) {
  return (
    <div className="relative overflow-x-auto">
      <ul className="grid min-w-[560px] grid-cols-7 gap-2">
        {days.map((d) => {
          const times = bookings.filter((b) => b.date === d && b.status !== 'cancelled');
          return (
            <li key={d}>
              <button
                type="button"
                aria-current={d === today ? 'date' : undefined}
                onClick={() => {
                  onDay(d);
                }}
                className="flex h-full min-h-32 w-full flex-col gap-1 rounded-md border border-line p-2 text-left hover:bg-sunken aria-[current=date]:border-primary"
              >
                <span className="font-semibold">{shortDay(d)}</span>
                <span className="text-small text-muted">
                  {times.length === 0
                    ? 'None'
                    : `${String(times.length)} ${times.length === 1 ? 'booking' : 'bookings'}`}
                </span>
                {times.map((b) => (
                  <span key={b.id} className="font-mono">
                    {b.time}
                  </span>
                ))}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function CancelDialog({
  labId,
  bookingId,
  onClose,
}: {
  readonly labId: string;
  readonly bookingId: string;
  readonly onClose: (done: boolean) => void;
}) {
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<{ reason?: string }>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (): Promise<void> => {
    const short = reason.trim().length < 3;
    setErrors(short ? { reason: 'Say why, in a few words.' } : {});
    if (short) return;
    setBusy(true);
    setProblem(null);
    try {
      await call(cancelBooking, { params: { labId, bookingId }, body: { reason } });
      toast('Booking cancelled');
      onClose(true);
    } catch (error) {
      if (isApiError(error, 'VALIDATION_FAILED')) setErrors({ reason: 'Check the reason.' });
      else setProblem(actionError(error));
      setBusy(false);
    }
  };
  return (
    <FormDialog
      title="Cancel this booking?"
      description="It stays in the list, with your reason under it."
      place="small"
      dirty={false}
      busy={busy}
      problem={problem}
      submitLabel="Cancel booking"
      closeLabel="Keep it"
      errors={errors}
      onSubmit={() => void submit()}
      onClose={() => {
        onClose(false);
      }}
    >
      <Field
        label="Reason"
        maxLength={200}
        value={reason}
        error={errors.reason}
        onChange={(e) => {
          setReason(e.target.value);
          setErrors({});
        }}
      />
    </FormDialog>
  );
}
