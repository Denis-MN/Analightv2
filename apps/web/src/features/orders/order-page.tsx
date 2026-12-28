// W-06: ordering tests for one patient. REQ-ORD-01 to 05, 07, REQ-PRV-02, 03,
// REQ-PAT-08, D-36, SEC-C-51. What is typed lives here, so it survives the lock of
// a shared computer. What was loaded does not, and nor does a photo of a request.
import { CART_MOST, createVisit, PRODUCT_NAME } from '@labflow/contracts';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useBlocker, useNavigate } from '@tanstack/react-router';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from 'react';
import {
  bookingsKey,
  dayHere,
  patientBookingsQuery,
  type Booking,
} from '../../shared/data/bookings.js';
import {
  catalogueKey,
  catalogueQuery,
  itemQuery,
  priceLabel,
} from '../../shared/data/catalogue.js';
import {
  ageLabel,
  patientQuery,
  SEX_LABELS,
  type ActiveLab,
  type Patient,
} from '../../shared/data/patients.js';
import { providersKey, providersQuery, usualProvidersQuery } from '../../shared/data/providers.js';
import { visitsKey } from '../../shared/data/visits.js';
import { call, isApiError } from '../../shared/lib/api.js';
import { useCleared, useTitle, useWide } from '../../shared/lib/hooks.js';
import { actionError } from '../../shared/lib/step-up.js';
import { Button } from '../../shared/ui/button.js';
import { LeaveDialog } from '../../shared/ui/form-dialog.js';
import { Badge, ErrorNote, InitialsTile, textLink, WarnNote } from '../../shared/ui/surface.js';
import { CartPanel } from './cart-panel.js';
import {
  cartOf,
  check,
  countOf,
  EMPTY,
  errorsFrom,
  fromBooking,
  paymentOf,
  subtotalOf,
  type OrderErrors,
  type OrderForm,
} from './cart.js';
import { CataloguePanel } from './catalogue-panel.js';
import { picked, saveForm, type PhotoState } from './request-form.js';
import { VisitDetails, type Payer } from './visit-details.js';

const timeHere = (now = new Date()): string =>
  `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

export function OrderPage({
  active,
  patientId,
  bookingId,
}: {
  readonly active: ActiveLab;
  readonly patientId: string;
  readonly bookingId: string | null;
}) {
  // Never the name: titles stay in the browser's history.
  useTitle('Order tests');
  const { lab } = active;
  const wide = useWide();
  // Here, so a failed load or a turned tablet can't lose any of it. Least of all
  // the key: without it, trying again could save the order twice.
  const [form, setForm] = useState<OrderForm>(EMPTY);
  const [errors, setErrors] = useState<OrderErrors>({});
  const [problem, setProblem] = useState<string | null>(null);
  const last = useRef({ body: '', key: '' });
  const cleared = useCleared();
  // Another person's form, so it isn't like typed text: it goes with a lock.
  const [photo, setPhoto] = useState<PhotoState>(null);
  if (cleared && picked(photo)) setPhoto('dropped');
  const patientFound = useQuery({ ...patientQuery(lab.id, patientId), enabled: !cleared });
  const patient = cleared ? undefined : patientFound.data;
  const bookingsFound = useQuery({ ...patientBookingsQuery(lab.id, patientId), enabled: !cleared });
  const loaded = cleared ? undefined : bookingsFound.data;
  const found = loaded?.data.find((b) => b.id === bookingId) ?? null;
  // It may have been marked as arrived a moment ago. Then what was loaded before
  // doesn't know, so wait for the new answer.
  const waiting = bookingId !== null && found?.status !== 'arrived' && bookingsFound.isFetching;
  const bookings = waiting ? undefined : loaded;
  const booking = waiting ? null : found;
  const error = patientFound.error ?? bookingsFound.error;

  const place = { labSlug: lab.slug, patientId };
  const top = (
    <>
      <nav aria-label="Breadcrumb">
        <Link to="/l/$labSlug/patients" params={{ labSlug: lab.slug }} className={textLink}>
          Patients
        </Link>
        <span className="text-muted"> / </span>
        <Link to="/l/$labSlug/patients/$patientId" params={place} className={textLink}>
          {patient?.fullName ?? 'Patient'}
        </Link>
        <span className="text-muted"> / Order tests</span>
      </nav>
      <div>
        <h1 className="text-h1">Order tests</h1>
        {booking && <p className="text-muted">Visit opened from booking at {booking.time}</p>}
      </div>
    </>
  );
  const why =
    lab.status !== 'active'
      ? "This lab can't take orders now."
      : !wide
        ? 'Ordering tests needs a bigger screen. Use a tablet or a computer.'
        : patient?.deactivated
          ? 'This patient is deactivated. A Lab Admin can bring them back.'
          : bookings && bookingId !== null && !booking
            ? "We can't find that booking for this patient."
            : null;
  if (why !== null) {
    return (
      <>
        {top}
        <p role="status" className="rounded-md bg-sunken px-4 py-3">
          {why}
        </p>
      </>
    );
  }
  if (error && !cleared && !(patient && bookings)) {
    return (
      <>
        {top}
        <ErrorNote>{actionError(error)}</ErrorNote>
        <Button
          className="self-start"
          onClick={() => {
            void patientFound.refetch();
            void bookingsFound.refetch();
          }}
        >
          Try again
        </Button>
      </>
    );
  }
  if (booking && (booking.visitId !== null || booking.status !== 'arrived')) {
    return (
      <>
        {top}
        <p role="status" className="rounded-md bg-sunken px-4 py-3">
          {booking.visitId !== null ? (
            <>
              This booking already has a visit.{' '}
              <Link
                to="/l/$labSlug/visits/$visitId"
                params={{ labSlug: lab.slug, visitId: booking.visitId }}
                className={textLink}
              >
                Open it
              </Link>
            </>
          ) : (
            <>
              This booking isn't marked as arrived.{' '}
              <Link to="/l/$labSlug/bookings" params={{ labSlug: lab.slug }} className={textLink}>
                Go to Bookings
              </Link>
            </>
          )}
        </p>
      </>
    );
  }
  return (
    <>
      {top}
      <Order
        active={active}
        form={form}
        setForm={setForm}
        errors={errors}
        setErrors={setErrors}
        problem={problem}
        setProblem={setProblem}
        last={last}
        photo={photo}
        setPhoto={setPhoto}
        patient={patient}
        bookingId={bookingId}
        booking={booking}
        now={bookings ? { date: bookings.today, time: bookings.now } : null}
      />
    </>
  );
}

function Strip({
  patient: p,
  booking,
}: {
  readonly patient: Patient | undefined;
  readonly booking: Booking | null;
}) {
  return (
    <section
      aria-label="Patient"
      className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-line bg-surface px-6 py-4 shadow-sm"
    >
      {p ? (
        <>
          <InitialsTile name={p.fullName} round size="size-11" />
          <div className="min-w-0 flex-1 basis-52">
            <p className="text-h3 break-words">{p.fullName}</p>
            <p className="text-muted">
              <span className="font-mono">{p.patientNumber}</span> · {SEX_LABELS[p.sex]} ·{' '}
              {ageLabel(p.age)}
            </p>
          </div>
          {booking && <Badge tone="violet">Booked {booking.time}, arrived</Badge>}
          <p className="min-w-0 break-words text-muted">
            Usually pays: {p.usualPayer ? `Credit, ${p.usualPayer.name}` : 'Cash'}
          </p>
        </>
      ) : (
        <p role="status" className="text-muted">
          Loading patient…
        </p>
      )}
    </section>
  );
}

function Order({
  active,
  form,
  setForm,
  errors,
  setErrors,
  problem,
  setProblem,
  last,
  photo,
  setPhoto,
  patient,
  bookingId,
  booking,
  now,
}: {
  readonly active: ActiveLab;
  readonly form: OrderForm;
  readonly setForm: Dispatch<SetStateAction<OrderForm>>;
  readonly errors: OrderErrors;
  readonly setErrors: Dispatch<SetStateAction<OrderErrors>>;
  readonly problem: string | null;
  readonly setProblem: (problem: string | null) => void;
  /** What was sent last, and the key it went with. */
  readonly last: RefObject<{ body: string; key: string }>;
  readonly photo: PhotoState;
  readonly setPhoto: (photo: PhotoState) => void;
  readonly patient: Patient | undefined;
  readonly bookingId: string | null;
  readonly booking: Booking | null;
  /** The lab's clock. This computer may not agree with it. */
  readonly now: { readonly date: string; readonly time: string } | null;
}) {
  const { lab, permissions } = active;
  const client = useQueryClient();
  const navigate = useNavigate();

  const catalogueFound = useQuery(catalogueQuery(lab.id));
  const catalogue = catalogueFound.data;
  const items = useMemo(() => catalogue?.items ?? [], [catalogue]);
  // With how soon they pay, for those who may know.
  const seesProviders = permissions.includes('providers.read');
  const all = useQuery({ ...providersQuery(lab.id), enabled: seesProviders });
  const usual = useQuery({ ...usualProvidersQuery(lab.id), enabled: !seesProviders });
  const providersFound = seesProviders ? all : usual;
  const providers: readonly Payer[] =
    (seesProviders ? all.data?.filter((p) => p.active) : usual.data) ?? [];

  const [busy, setBusy] = useState(false);
  const page = useRef<HTMLDivElement>(null);
  const cartPanel = useRef<HTMLElement>(null);
  const change = (c: Partial<OrderForm>): void => {
    setForm((f) => ({ ...f, ...c }));
    setErrors((e) =>
      Object.fromEntries(
        Object.entries(e).filter(
          ([name]) =>
            !(name in c) &&
            !(name === 'requester' && ('self' in c || 'requesterId' in c)) &&
            !(name === 'billTo' && 'mode' in c),
        ),
      ),
    );
  };

  // The cart ------------------------------------------------------------------------------------
  const booked = useMemo(() => fromBooking(booking, items), [booking, items]);
  const lines = form.lines ?? booked.lines;
  const packageIds = lines
    .map((l) => l.itemId)
    .filter((id) => items.some((i) => i.id === id && i.kind === 'package'));
  const packages = useQueries({
    queries: packageIds.map((id) => itemQuery(lab.id, id)),
    combine: (found) => ({
      loaded: new Map(found.flatMap((q) => (q.data ? [[q.data.id, q.data] as const] : []))),
      error: found.find((q) => q.error && !q.data)?.error ?? null,
    }),
  });
  const cart = cartOf(lines, items, packages.loaded);
  const setLines = (next: typeof lines): void => {
    setForm((f) => ({ ...f, lines: next }));
  };
  const when = {
    date: form.date ?? now?.date ?? dayHere(),
    time: form.time ?? now?.time ?? timeHere(),
  };
  const pay = paymentOf(form, patient?.usualPayer ?? null);
  const billedTo =
    pay.mode === 'credit' ? (providers.find((p) => p.id === pay.billTo)?.name ?? '…') : null;

  // To the first field that needs work, once for each try.
  const tried = useRef(false);
  useEffect(() => {
    if (!tried.current) return;
    const wrong = page.current?.querySelector<HTMLElement>('[aria-invalid=true]');
    if (!wrong) return;
    tried.current = false;
    wrong.focus();
  }, [errors]);

  // Typed or picked here. What came with the booking is not lost by leaving.
  const done = useRef(false);
  const dirty = photo !== null || JSON.stringify(form) !== JSON.stringify(EMPTY);
  const leaving = useBlocker({
    shouldBlockFn: ({ next }) => dirty && !done.current && !next.pathname.startsWith('/login'),
    enableBeforeUnload: () => dirty && !done.current,
    withResolver: true,
  });

  const confirm = async (): Promise<void> => {
    if (!patient) return;
    setProblem(null);
    tried.current = true;
    const checked = check(form, patient, bookingId, when, cart);
    setErrors(checked.ok ? {} : checked.errors);
    if (!checked.ok) return;
    const { body } = checked;
    // From here nothing moves by itself: the clock and the prices stay as they were
    // sent. So trying again sends the same, and a lost answer can't make two visits.
    setForm((f) => ({
      ...f,
      ...when,
      lines: lines.map((l) => ({ ...l, seen: cart.find((c) => c.itemId === l.itemId)?.price ?? l.seen })), // prettier-ignore
    }));
    setBusy(true);
    try {
      const text = JSON.stringify(body);
      if (last.current.body !== text) last.current = { body: text, key: crypto.randomUUID() };
      const { id } = await call(createVisit, {
        params: { labId: lab.id },
        body,
        idempotencyKey: last.current.key,
      });
      // The order is safe now. If the photo fails, the visit page says so.
      const form = picked(photo);
      const formFailed =
        form !== null &&
        (await saveForm(lab.id, id, form).then(
          () => false,
          () => true,
        ));
      done.current = true;
      await navigate({
        to: '/l/$labSlug/visits/$visitId',
        params: { labSlug: lab.slug, visitId: id },
        // Back goes to the patient, not to a cart that was ordered.
        replace: true,
        state: { confirmed: true, formFailed },
      });
      void client.invalidateQueries({ queryKey: visitsKey(lab.id) });
      void client.invalidateQueries({ queryKey: bookingsKey(lab.id) });
      return;
    } catch (e) {
      const refused = isApiError(e, 'VALIDATION_FAILED') ? errorsFrom(e.fields, body) : {};
      if (isApiError(e, 'ORDER_CHANGED', 'VALIDATION_FAILED')) {
        // Fresh prices, tests and providers first, so the page shows them with the reason.
        await Promise.all([
          client.invalidateQueries({ queryKey: catalogueKey(lab.id) }),
          client.invalidateQueries({ queryKey: providersKey(lab.id) }),
        ]);
      }
      if (isApiError(e, 'VISIT_BOOKING_CONFLICT')) {
        void client.invalidateQueries({ queryKey: bookingsKey(lab.id) });
      }
      tried.current = true;
      setErrors(refused);
      if (Object.keys(refused).length > 0) setProblem(null);
      else if (isApiError(e, 'NETWORK')) {
        setProblem(
          `We couldn't reach ${PRODUCT_NAME}, so we don't know if the order was saved. Try again: it can't be saved twice.`,
        );
      } else if (
        isApiError(e, 'ORDER_CHANGED', 'VISIT_BOOKING_CONFLICT', 'PATIENT_DEACTIVATED', 'FORBIDDEN')
      ) {
        setProblem(actionError(e));
      } else setProblem("We couldn't confirm the order. Nothing was saved. Try again.");
    }
    setBusy(false);
  };

  const failed =
    (catalogueFound.data ? null : catalogueFound.error) ??
    (providersFound.data ? null : providersFound.error) ??
    packages.error;
  if (failed) {
    return (
      <>
        <ErrorNote>{actionError(failed)}</ErrorNote>
        <Button
          className="self-start"
          onClick={() => {
            void client.invalidateQueries({ queryKey: catalogueKey(lab.id) });
            void client.invalidateQueries({ queryKey: providersKey(lab.id) });
          }}
        >
          Try again
        </Button>
      </>
    );
  }
  return (
    <div ref={page} className="flex flex-col gap-[22px]">
      <Strip patient={patient} booking={booking} />
      <VisitDetails
        form={form}
        errors={errors}
        patient={patient}
        when={when}
        today={now?.date ?? dayHere()}
        providers={providers}
        photo={photo}
        onPhoto={setPhoto}
        onChange={change}
      />
      {form.lines === null && catalogue && booked.left.length > 0 && (
        <WarnNote>Booked, but it can't be ordered now: {booked.left.join(', ')}.</WarnNote>
      )}
      <div className="grid items-start gap-[22px] min-[1100px]:grid-cols-[minmax(0,1fr)_340px]">
        {catalogue ? (
          <CataloguePanel
            active={active}
            catalogue={catalogue}
            added={new Set(lines.map((l) => l.itemId))}
            full={lines.length >= CART_MOST}
            onAdd={(i) => {
              setLines([...lines, { itemId: i.id, seen: i.price ?? '0.00', specimens: {} }]);
            }}
          />
        ) : (
          <p role="status" className="text-muted">
            Loading tests…
          </p>
        )}
        <CartPanel
          panelRef={cartPanel}
          cart={cart}
          specimens={catalogue?.specimens ?? []}
          errors={errors.lines ?? {}}
          billedTo={billedTo}
          problem={problem === null ? null : <ErrorNote>{problem}</ErrorNote>}
          busy={busy}
          ready={
            patient !== undefined &&
            // With it comes the booking.
            now !== null &&
            photo !== 'reading' &&
            catalogue !== undefined &&
            providersFound.data !== undefined &&
            cart.every((l) => l.gone || l.tests !== null)
          }
          onSpecimen={(itemId, testIds, specimen) => {
            setLines(
              lines.map((l) =>
                l.itemId === itemId
                  ? {
                      ...l,
                      specimens: {
                        ...l.specimens,
                        ...Object.fromEntries(testIds.map((t) => [t, specimen])),
                      },
                    }
                  : l,
              ),
            );
            setErrors((e) => ({ ...e, lines: {} }));
          }}
          onRemove={(itemId) => {
            setLines(lines.filter((l) => l.itemId !== itemId));
          }}
          onConfirm={() => void confirm()}
        />
      </div>
      {cart.length > 0 && (
        // Under the catalogue the cart is out of sight, so its sum stays in view.
        <div className="sticky bottom-0 -mx-8 flex items-center justify-between gap-3 border-t border-line bg-surface px-8 py-3 shadow-lg min-[1100px]:hidden">
          <p>
            {countOf(cart.length, 'item')} ·{' '}
            <span className="font-mono font-semibold">{priceLabel(subtotalOf(cart))}</span>
          </p>
          <Button
            variant="secondary"
            onClick={() => {
              cartPanel.current?.scrollIntoView({ block: 'start' });
            }}
          >
            See cart
          </Button>
        </div>
      )}
      {leaving.status === 'blocked' && (
        <LeaveDialog onLeave={leaving.proceed} onStay={leaving.reset} />
      )}
    </div>
  );
}
