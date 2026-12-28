// The history of a visit's results, one test at a time (W-10). REQ-LAB-06.
// Approving and amending add their entries with P1-10.
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { ageLabel, SEX_LABELS } from '../../shared/data/patients.js';
import {
  valueLabel,
  versionsQuery,
  visitResultsQuery,
  type BenchTest,
} from '../../shared/data/results.js';
import { useCleared } from '../../shared/lib/hooks.js';
import { actionError } from '../../shared/lib/step-up.js';
import { Button } from '../../shared/ui/button.js';
import { Dialog } from '../../shared/ui/dialog.js';
import { SelectField } from '../../shared/ui/field.js';
import { Badge, ErrorNote } from '../../shared/ui/surface.js';
import { Flag } from './flag.js';

const moment = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' });

export function HistoryDrawer({
  labId,
  visitId,
  onClose,
}: {
  readonly labId: string;
  readonly visitId: string;
  readonly onClose: () => void;
}) {
  const cleared = useCleared();
  const query = useQuery({ ...visitResultsQuery(labId, visitId), enabled: !cleared });
  const visit = cleared ? undefined : query.data;
  const entered = visit?.tests.filter((t) => t.result !== null) ?? [];
  const [picked, setPicked] = useState<string | null>(null);
  const test = entered.find((t) => t.id === picked) ?? entered[0];
  return (
    <Dialog
      title={test ? `${test.name} · history` : 'Result history'}
      place="side"
      description={
        visit
          ? `${visit.patient.fullName}, ${visit.patient.patientNumber}, ${SEX_LABELS[visit.patient.sex]}, ${ageLabel(visit.patient.age)}. Newest first.`
          : 'Newest first.'
      }
      onClose={onClose}
    >
      {query.error && !visit && !cleared ? (
        <>
          <ErrorNote>{actionError(query.error)}</ErrorNote>
          <Button className="self-start" onClick={() => void query.refetch()}>
            Try again
          </Button>
        </>
      ) : !visit ? (
        <p role="status" className="text-muted">
          Loading history…
        </p>
      ) : (
        <>
          {entered.length > 1 && test && (
            <SelectField
              label="Test"
              value={test.id}
              options={entered.map((t) => ({ value: t.id, label: t.name }))}
              onChange={(e) => {
                setPicked(e.target.value);
              }}
            />
          )}
          {test ? <Versions labId={labId} test={test} /> : <p>No results yet.</p>}
        </>
      )}
    </Dialog>
  );
}

function Versions({ labId, test }: { readonly labId: string; readonly test: BenchTest }) {
  const { data, error, refetch } = useQuery(versionsQuery(labId, test.id));
  if (!data) {
    return error ? (
      <>
        <ErrorNote>{actionError(error)}</ErrorNote>
        <Button className="self-start" onClick={() => void refetch()}>
          Try again
        </Button>
      </>
    ) : (
      <p role="status" className="text-muted">
        Loading history…
      </p>
    );
  }
  return (
    <ol className="flex flex-col">
      {data.map((v, i) => (
        <li
          key={v.version}
          className="flex flex-col items-start gap-1 border-b border-line py-4 first:pt-0 last:border-0"
        >
          <div className="flex w-full flex-wrap items-center gap-2">
            <span className="font-mono text-muted">v{v.version}</span>
            <Badge tone={i === 0 ? 'blue' : 'neutral'}>{i === 0 ? 'Entered' : 'Replaced'}</Badge>
            {v.flag && <Flag flag={v.flag} />}
          </div>
          <p
            className={`max-w-full break-words whitespace-pre-line ${test.kind === 'number' ? 'font-mono' : ''} ${i === 0 ? 'font-medium' : 'text-muted'}`}
          >
            {valueLabel(v.value, test.kind, test.unit)}
          </p>
          {v.note !== null && (
            <p className="max-w-full break-words whitespace-pre-line">Note: {v.note}</p>
          )}
          <p className="text-muted">
            {moment.format(Date.parse(v.enteredAt))}
            {v.enteredBy !== null && ` by ${v.enteredBy}`}
            {i > 0 && ', edited before approval'}
          </p>
        </li>
      ))}
    </ol>
  );
}
