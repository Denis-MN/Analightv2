// W-04: one patient. REQ-PAT-03 to 06, SEC-C-51.
// Tiles and tabs arrive with reports and billing (P1-11, P1-12).
import {
  deactivatePatient,
  reactivatePatient,
  type DEACTIVATION_REASONS,
} from '@labflow/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ChevronDown } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { useMemo, useState, type ReactNode, type SyntheticEvent } from 'react';
import { call, isApiError } from '../../shared/lib/api.js';
import { useCleared, useTitle, useWide } from '../../shared/lib/hooks.js';
import { downloadLabels, qrOf } from '../../shared/lib/label.js';
import { dayOf } from '../../shared/lib/labels.js';
import { actionError } from '../../shared/lib/step-up.js';
import { Button, buttonClass, LinkButton } from '../../shared/ui/button.js';
import { ConfirmDialog, Dialog } from '../../shared/ui/dialog.js';
import { Field, SelectField } from '../../shared/ui/field.js';
import { usePortal } from '../../shared/ui/portal.js';
import { Card, ErrorNote, InitialsTile, textLink } from '../../shared/ui/surface.js';
import { toast } from '../../shared/ui/toast.js';
import {
  ageLabel,
  dayLabel,
  ID_LABELS,
  optionsOf,
  patientQuery,
  patientsKey,
  phoneLabel,
  REASON_LABELS,
  RELATION_LABELS,
  SEX_LABELS,
  type ActiveLab,
  type Patient,
} from '../../shared/data/patients.js';
import { EditDialog } from './patient-dialog.js';
import { StatusChip } from './patients-page.js';

type Open = 'edit' | 'deactivate' | 'reactivate' | null;

export function PatientPage({
  active,
  patientId,
  below,
}: {
  readonly active: ActiveLab;
  readonly patientId: string;
  /** What other features know about this patient. The router puts them together. */
  readonly below: ReactNode;
}) {
  // Never the name: titles stay in the browser's history.
  useTitle('Patient');
  const cleared = useCleared();
  const [open, setOpen] = useState<Open>(null);
  // Only here, so nothing but what was typed outlives a lock.
  const [reason, setReason] = useState<Why>({ reason: '', note: '' });
  const { data, error, refetch } = useQuery({
    ...patientQuery(active.lab.id, patientId),
    enabled: !cleared,
  });
  const patient = cleared ? undefined : data;
  const close = (): void => {
    setOpen(null);
    setReason({ reason: '', note: '' });
  };
  const { lab } = active;
  return (
    <>
      <nav aria-label="Breadcrumb">
        <Link to="/l/$labSlug/patients" params={{ labSlug: lab.slug }} className={textLink}>
          Patients
        </Link>
        {patient && <span className="text-muted"> / {patient.fullName}</span>}
      </nav>
      {patient ? (
        <Profile active={active} patient={patient} below={below} onOpen={setOpen} />
      ) : error && !cleared ? (
        isApiError(error, 'NOT_FOUND') ? (
          <h1 className="text-h1">We can't find that patient</h1>
        ) : (
          <>
            <ErrorNote>{actionError(error)}</ErrorNote>
            <Button className="self-start" onClick={() => void refetch()}>
              Try again
            </Button>
          </>
        )
      ) : (
        <p role="status" className="text-muted">
          Loading patient…
        </p>
      )}
      {open === 'edit' && <EditDialog lab={lab} patient={patient} onClose={close} />}
      {open === 'deactivate' && patient && (
        <Deactivate
          labId={lab.id}
          patient={patient}
          why={reason}
          onWhy={setReason}
          onClose={close}
        />
      )}
      {open === 'reactivate' && patient && (
        <Reactivate labId={lab.id} patient={patient} onClose={close} />
      )}
    </>
  );
}

const ITEM =
  'cursor-pointer rounded-sm px-3 py-2 outline-none data-highlighted:bg-sunken data-highlighted:text-ink';

function Profile({
  active: { lab, permissions },
  patient: p,
  below,
  onOpen,
}: {
  readonly active: ActiveLab;
  readonly patient: Patient;
  readonly below: ReactNode;
  readonly onOpen: (open: Open) => void;
}) {
  const portal = usePortal();
  const canChange = useWide() && lab.status === 'active';
  const canEdit = canChange && permissions.includes('patients.update') && !p.deactivated;
  const label = (): void => {
    downloadLabels(p.id, [p.patientNumber]).catch(() => {
      toast("We couldn't make the label. Try again.");
    });
  };
  return (
    <>
      {p.deactivated && (
        <p role="status" className="rounded-md bg-sunken px-4 py-3">
          Deactivated on {dayLabel(p.deactivated.at)}: {REASON_LABELS[p.deactivated.reason]}
          {p.deactivated.note && `, ${p.deactivated.note}`}.{' '}
          {canChange && permissions.includes('patients.merge') && (
            <LinkButton
              onClick={() => {
                onOpen('reactivate');
              }}
            >
              Bring back
            </LinkButton>
          )}
        </p>
      )}
      <section className="flex flex-wrap items-center gap-4 rounded-lg border border-line bg-surface p-6 shadow-sm">
        <InitialsTile name={p.fullName} round size="size-14" />
        <div className="min-w-0 flex-1">
          <h1 className="text-h1 break-words">{p.fullName}</h1>
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted">
            <span className="font-mono font-semibold text-ink">{p.patientNumber}</span>
            <span>
              {ageLabel(p.age)} · {SEX_LABELS[p.sex]}
            </span>
            <span className="font-mono">{phoneLabel(p.phone)}</span>
            <span className="min-w-0 break-words">
              {p.usualPayer ? `Credit: ${p.usualPayer.name}` : 'Cash patient'}
            </span>
            <StatusChip active={!p.deactivated} />
          </p>
        </div>
        {canChange && permissions.includes('orders.create') && !p.deactivated && (
          <Link
            to="/l/$labSlug/patients/$patientId/order"
            params={{ labSlug: lab.slug, patientId: p.id }}
            className={buttonClass('primary')}
          >
            Order tests
          </Link>
        )}
        {canChange && permissions.includes('bookings.manage') && !p.deactivated && (
          <Link
            to="/l/$labSlug/bookings"
            params={{ labSlug: lab.slug }}
            search={{ patient: p.id }}
            className={buttonClass('secondary')}
          >
            Book a visit
          </Link>
        )}
        <DropdownMenu.Root modal={false}>
          <DropdownMenu.Trigger className={`${buttonClass('secondary')} max-md:hidden`}>
            More <ChevronDown aria-hidden className="size-4" />
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal container={portal}>
            <DropdownMenu.Content
              align="end"
              sideOffset={6}
              className="z-20 w-[240px] rounded-lg border border-line bg-surface p-2 shadow-md"
            >
              {canEdit && (
                <DropdownMenu.Item
                  className={ITEM}
                  onSelect={() => {
                    onOpen('edit');
                  }}
                >
                  Edit details
                </DropdownMenu.Item>
              )}
              <DropdownMenu.Item className={ITEM} onSelect={label}>
                Download QR label
              </DropdownMenu.Item>
              {canEdit && (
                <DropdownMenu.Item
                  className={`${ITEM} text-danger data-highlighted:text-danger`}
                  onSelect={() => {
                    onOpen('deactivate');
                  }}
                >
                  Deactivate patient
                </DropdownMenu.Item>
              )}
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </section>
      <div className="grid items-start gap-[22px] lg:grid-cols-[2fr_1fr]">
        <Card title="Details">
          <Details patient={p} />
        </Card>
        <Card title="QR label">
          <Qr id={p.id} />
          <p className="text-center font-mono font-semibold">{p.patientNumber}</p>
          <Button variant="secondary" className="max-md:hidden" onClick={label}>
            Download label
          </Button>
        </Card>
      </div>
      {below}
    </>
  );
}

function Qr({ id }: { readonly id: string }) {
  const { size, path } = useMemo(() => qrOf(id), [id]);
  return (
    <svg
      role="img"
      aria-label="QR code of this patient"
      viewBox={`0 0 ${String(size)} ${String(size)}`}
      shapeRendering="crispEdges"
      className="mx-auto w-40 max-w-full bg-surface text-ink"
    >
      <path d={path} fill="currentColor" />
    </svg>
  );
}

function Details({ patient: p }: { readonly patient: Patient }) {
  const none = <span className="text-subtle">None</span>;
  const rows: readonly (readonly [string, ReactNode])[] = [
    ['Date of birth', p.dateOfBirth === null ? 'Not known' : dayOf(p.dateOfBirth)],
    ['Email', p.email ?? none],
    ['Residence', p.residence],
    [
      'Next of kin',
      p.nextOfKin ? (
        <>
          {p.nextOfKin.name}, {RELATION_LABELS[p.nextOfKin.relation].toLowerCase()}
          {p.nextOfKin.phone && (
            <span className="block font-mono">{phoneLabel(p.nextOfKin.phone)}</span>
          )}
        </>
      ) : (
        none
      ),
    ],
    [
      'ID',
      p.identity ? (
        <>
          {ID_LABELS[p.identity.type]} <span className="font-mono">{p.identity.number}</span>
        </>
      ) : (
        'None shown'
      ),
    ],
    [
      'Usually pays',
      p.usualPayer ? (
        <>
          Credit, {p.usualPayer.name}
          {!p.usualPayer.active && ' (inactive)'}
          {p.usualPayer.memberNumber && (
            <span className="block font-mono">{p.usualPayer.memberNumber}</span>
          )}
        </>
      ) : (
        'Cash'
      ),
    ],
    ['Registered', `${dayLabel(p.registeredAt)}${p.registeredBy ? ` by ${p.registeredBy}` : ''}`],
    [
      'Privacy notice',
      `Version ${String(p.privacyNotice.number)}, ${dayLabel(p.privacyNotice.givenAt)}`,
    ],
  ];
  return (
    <dl className="grid gap-x-5 gap-y-3 sm:grid-cols-[160px_1fr]">
      {rows.map(([name, value]) => (
        <div key={name} className="contents">
          <dt className="text-muted">{name}</dt>
          <dd className="min-w-0 break-words max-sm:mb-2">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

interface Why {
  readonly reason: '' | (typeof DEACTIVATION_REASONS)[number];
  readonly note: string;
}
const REASONS = [{ value: '', label: 'Pick a reason' }, ...optionsOf(REASON_LABELS)];

/** Runs a change of the whole record and keeps what the API answers. */
function useChange(labId: string, patientId: string, onClose: () => void) {
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (send: () => Promise<Patient>, done: string): Promise<void> => {
    setBusy(true);
    setError(null);
    const { queryKey } = patientQuery(labId, patientId);
    try {
      client.setQueryData(queryKey, await send());
      void client.invalidateQueries({ queryKey: [...patientsKey(labId), 'search'] });
      toast(done);
      onClose();
    } catch (e) {
      if (isApiError(e, 'PATIENT_STATE_CONFLICT')) {
        void client.invalidateQueries({ queryKey, exact: true });
      }
      setError(actionError(e));
      setBusy(false);
    }
  };
  return { busy, error, run };
}

function Deactivate({
  labId,
  patient,
  why,
  onWhy,
  onClose,
}: {
  readonly labId: string;
  readonly patient: Patient;
  readonly why: Why;
  readonly onWhy: (why: Why) => void;
  readonly onClose: () => void;
}) {
  const { busy, error, run } = useChange(labId, patient.id, onClose);
  const [tried, setTried] = useState(false);
  const { reason } = why;
  const note = why.note.trim();
  const noteMissing = reason === 'other' && note.length < 3;
  const submit = (event: SyntheticEvent): void => {
    event.preventDefault();
    setTried(true);
    if (busy || reason === '' || noteMissing) return;
    void run(
      () =>
        call(deactivatePatient, {
          params: { labId, patientId: patient.id },
          body: { reason, ...(reason === 'other' ? { note } : {}) },
        }),
      'Patient deactivated',
    );
  };
  return (
    <Dialog
      title="Deactivate patient"
      description="They no longer show in lists or searches. Their records stay, and a Lab Admin can bring them back."
      onClose={onClose}
    >
      <form noValidate className="flex flex-col gap-5" onSubmit={submit}>
        <SelectField
          label="Reason"
          options={REASONS}
          value={reason}
          error={tried && reason === '' ? 'Pick a reason' : null}
          onChange={(e) => {
            onWhy({ ...why, reason: e.target.value as Why['reason'] });
          }}
        />
        {reason === 'other' && (
          <Field
            label="Say why"
            autoComplete="off"
            maxLength={200}
            value={why.note}
            error={tried && noteMissing ? 'Say why, in a few words' : null}
            onChange={(e) => {
              onWhy({ ...why, note: e.target.value });
            }}
          />
        )}
        {error && <ErrorNote>{error}</ErrorNote>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="danger" busy={busy}>
            Deactivate
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function Reactivate({
  labId,
  patient,
  onClose,
}: {
  readonly labId: string;
  readonly patient: Patient;
  readonly onClose: () => void;
}) {
  const { busy, error, run } = useChange(labId, patient.id, onClose);
  return (
    <ConfirmDialog
      title="Bring this patient back?"
      text="They show in lists and searches again, and staff can order tests for them."
      confirm="Bring back"
      busy={busy}
      error={error}
      onConfirm={() =>
        void run(
          () => call(reactivatePatient, { params: { labId, patientId: patient.id }, body: {} }),
          'Patient is active again',
        )
      }
      onCancel={onClose}
    />
  );
}
