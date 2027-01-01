// W-02: finding patients. REQ-PAT-04, REQ-PAT-06, SEC-B-06, SEC-C-51.
// Last visit, balance and "Order tests" arrive with orders (P1-08).
import { PATIENTS_PER_PAGE } from '@labflow/contracts';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { useCleared, useSettled, useTitle, useWide } from '../../shared/lib/hooks.js';
import { actionError } from '../../shared/lib/step-up.js';
import { Button } from '../../shared/ui/button.js';
import { Checkbox, Field } from '../../shared/ui/field.js';
import { Badge, ErrorNote, textLink } from '../../shared/ui/surface.js';
import {
  ageLabel,
  phoneLabel,
  searchQuery,
  SEX_LABELS,
  type ActiveLab,
  type PatientRow,
} from '../../shared/data/patients.js';
import { RegisterDialog } from './patient-dialog.js';

export function PatientsPage({
  active,
  registering,
  onRegistering,
}: {
  readonly active: ActiveLab;
  /** The dialog is open. In the address, so the dashboard can link to it. */
  readonly registering: boolean;
  readonly onRegistering: (open: boolean) => void;
}) {
  useTitle('Patients');
  const { lab, permissions } = active;
  const wide = useWide();
  const cleared = useCleared();
  const [typed, setTyped] = useState('');
  const [includeDeactivated, setIncludeDeactivated] = useState(false);
  const [page, setPage] = useState(1);
  const term = useSettled(typed.trim());

  // Before the licence is checked too: the dialog then says why not yet (W-03).
  const canRegister = wide && lab.status !== 'suspended' && permissions.includes('patients.create');
  const register = canRegister
    ? () => {
        onRegistering(true);
      }
    : null;
  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-h1">Patients</h1>
          <p className="text-muted">Search by name, patient ID or phone. Newest first.</p>
        </div>
        {register && <Button onClick={register}>Register patient</Button>}
      </div>
      <section
        aria-label="Find patients"
        className="flex flex-wrap items-end gap-5 rounded-lg border border-line bg-surface p-6 shadow-sm"
      >
        <div className="min-w-[240px] flex-1">
          <Field
            label="Search patients"
            type="search"
            placeholder="Name, patient ID or phone"
            autoComplete="off"
            spellCheck={false}
            maxLength={100}
            value={typed}
            onChange={(e) => {
              setTyped(e.target.value);
              setPage(1);
            }}
          />
        </div>
        <div className="pb-2">
          <Checkbox
            label="Show deactivated"
            checked={includeDeactivated}
            onChange={(e) => {
              setIncludeDeactivated(e.target.checked);
              setPage(1);
            }}
          />
        </div>
      </section>
      {!cleared && (
        <Results
          lab={lab}
          wide={wide}
          search={{ term, includeDeactivated, page }}
          onPage={setPage}
          onRegister={register}
        />
      )}
      {registering && canRegister && (
        <RegisterDialog
          active={active}
          onClose={() => {
            onRegistering(false);
          }}
        />
      )}
    </>
  );
}

/** Taken off the page while a shared computer is locked, so nothing found stays. */
function Results({
  lab,
  wide,
  search,
  onPage,
  onRegister,
}: {
  readonly lab: ActiveLab['lab'];
  readonly wide: boolean;
  readonly search: {
    readonly term: string;
    readonly includeDeactivated: boolean;
    readonly page: number;
  };
  readonly onPage: (page: number) => void;
  readonly onRegister: (() => void) | null;
}) {
  const { data, error, isPlaceholderData, refetch } = useQuery({
    ...searchQuery(lab.id, search),
    placeholderData: keepPreviousData,
  });
  if (error) {
    return (
      <>
        <ErrorNote>{actionError(error)}</ErrorNote>
        <Button className="self-start" onClick={() => void refetch()}>
          Try again
        </Button>
      </>
    );
  }
  if (data?.total === 0) {
    const none = search.term === '';
    return (
      <div className="flex flex-col items-start gap-4 rounded-lg border border-line bg-surface p-6 shadow-sm">
        <p role="status" className="break-words">
          {none
            ? 'No patients yet. Register your first patient to start taking orders.'
            : `No patient matches "${search.term}". Check the spelling or search by phone.`}
        </p>
        {onRegister && (
          <Button variant={none ? 'primary' : 'secondary'} onClick={onRegister}>
            {none ? 'Register patient' : 'Register a new patient'}
          </Button>
        )}
      </div>
    );
  }
  const first = (search.page - 1) * PATIENTS_PER_PAGE + 1;
  const total = data?.total ?? 0;
  return (
    <section
      aria-label="Patients found"
      aria-busy={!data || isPlaceholderData}
      className="flex flex-col gap-4 rounded-lg border border-line bg-surface p-6 shadow-sm aria-busy:opacity-70"
    >
      {wide ? (
        <PatientTable lab={lab} found={data?.data} />
      ) : (
        <Cards lab={lab} found={data?.data} />
      )}
      {data && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p role="status" className="text-muted">
            {data.data.length === 0
              ? `Nothing on this page. ${String(total)} patients in all`
              : `Showing ${String(first)} to ${String(first + data.data.length - 1)} of ${String(total)} ${total === 1 ? 'patient' : 'patients'}`}
          </p>
          <div className="flex gap-2">
            <Button
              variant="secondary"
              disabled={search.page === 1 || isPlaceholderData}
              onClick={() => {
                onPage(search.page - 1);
              }}
            >
              Previous
            </Button>
            <Button
              variant="secondary"
              disabled={search.page * PATIENTS_PER_PAGE >= total || isPlaceholderData}
              onClick={() => {
                onPage(search.page + 1);
              }}
            >
              Next
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}

interface FoundProps {
  readonly lab: ActiveLab['lab'];
  /** undefined while the first answer loads. */
  readonly found: readonly PatientRow[] | undefined;
}
const SKELETON = Array.from({ length: 8 }, (_, i) => i);
const Bar = () => (
  <span aria-hidden className="block h-4 rounded-sm bg-sunken motion-safe:animate-pulse" />
);
const CELL = 'px-3 py-2 first:pl-0 last:pr-0';

const NameLink = ({ lab, p }: { readonly lab: ActiveLab['lab']; readonly p: PatientRow }) => (
  <Link
    to="/l/$labSlug/patients/$patientId"
    params={{ labSlug: lab.slug, patientId: p.id }}
    className={`${textLink} break-words`}
  >
    {p.fullName}
  </Link>
);
export const StatusChip = ({ active }: { readonly active: boolean }) =>
  active ? <Badge tone="green">Active</Badge> : <Badge tone="neutral">Deactivated</Badge>;

function PatientTable({ lab, found }: FoundProps) {
  return (
    <div className="relative overflow-x-auto">
      <table className="w-full min-w-[560px] border-collapse text-left">
        <thead>
          <tr className="border-b border-line">
            {['Patient', 'Age · sex', 'Phone', 'Status', ''].map((name) => (
              <th key={name} scope="col" className={`text-small text-subtle ${CELL}`}>
                {name || <span className="sr-only">Open</span>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {found
            ? found.map((p) => (
                <tr key={p.id} className="border-b border-line last:border-0">
                  <td className={CELL}>
                    <NameLink lab={lab} p={p} />
                    <span className="text-small block font-mono text-muted">{p.patientNumber}</span>
                  </td>
                  <td className={`whitespace-nowrap ${CELL}`}>
                    {ageLabel(p.age)} · {SEX_LABELS[p.sex]}
                  </td>
                  <td className={`font-mono whitespace-nowrap ${CELL}`}>{phoneLabel(p.phone)}</td>
                  <td className={CELL}>
                    <StatusChip active={p.active} />
                  </td>
                  <td className={`w-10 ${CELL}`}>
                    <Link
                      to="/l/$labSlug/patients/$patientId"
                      params={{ labSlug: lab.slug, patientId: p.id }}
                      aria-label={`Open ${p.fullName}`}
                      className="grid size-9 place-items-center rounded-sm text-muted hover:bg-sunken"
                    >
                      <ChevronRight aria-hidden className="size-5" />
                    </Link>
                  </td>
                </tr>
              ))
            : SKELETON.map((i) => (
                <tr key={i} className="h-14 border-b border-line last:border-0">
                  <td colSpan={5} className={CELL}>
                    <Bar />
                  </td>
                </tr>
              ))}
        </tbody>
      </table>
      {!found && (
        <p role="status" className="sr-only">
          Loading patients…
        </p>
      )}
    </div>
  );
}

function Cards({ lab, found }: FoundProps) {
  if (!found) return <Bar />;
  return (
    <ul className="flex flex-col">
      {found.map((p) => (
        <li
          key={p.id}
          className="flex items-start justify-between gap-3 border-b border-line py-3 last:border-0"
        >
          <span className="min-w-0">
            <NameLink lab={lab} p={p} />
            <span className="text-small block font-mono text-muted">{p.patientNumber}</span>
            <span className="block text-muted">
              {ageLabel(p.age)} · {SEX_LABELS[p.sex]}
            </span>
          </span>
          {!p.active && <StatusChip active={false} />}
        </li>
      ))}
    </ul>
  );
}
