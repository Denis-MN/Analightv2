// The history of a visit's results, one test at a time (W-10). REQ-LAB-06.
// REQ-LAB-07, REQ-LAB-15. Amending adds its entries later.
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { ageLabel, SEX_LABELS } from '../../shared/data/patients.js';
import {
  momentOf,
  valueLabel,
  versionsQuery,
  visitResultsQuery,
  type BenchTest,
  type ResultVersion,
} from '../../shared/data/results.js';
import { useCleared } from '../../shared/lib/hooks.js';
import { drName } from '../../shared/lib/labels.js';
import { actionError } from '../../shared/lib/step-up.js';
import { Button } from '../../shared/ui/button.js';
import { Dialog } from '../../shared/ui/dialog.js';
import { SelectField } from '../../shared/ui/field.js';
import { Badge, ErrorNote } from '../../shared/ui/surface.js';
import { Flag } from '../../shared/ui/flag.js';

const DONE = {
  check: 'Checked',
  approve: 'Approved',
  release: 'Released',
  return: 'Sent back',
  withdraw: 'Withdrawn',
} as const;
/** Where a version got to. An older one was replaced, or sent back. */
function Status({
  version: { steps },
  newest,
}: {
  readonly version: ResultVersion;
  readonly newest: boolean;
}) {
  const last = steps.at(-1)?.step;
  if (last === 'return') return <Badge tone="red">Sent back</Badge>;
  if (last === 'approve' || last === 'release') return <Badge tone="green">Released</Badge>;
  if (!newest) return <Badge tone="neutral">Replaced</Badge>;
  return last === 'check' ? (
    <Badge tone="violet">Checked</Badge>
  ) : (
    <Badge tone="blue">Entered</Badge>
  );
}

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
            <Status version={v} newest={i === 0} />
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
            {momentOf(v.enteredAt)}
            {v.enteredBy !== null && ` by ${v.enteredBy}`}
            {i > 0 && v.steps.at(-1)?.step !== 'return' && ', edited before approval'}
          </p>
          {v.steps.map((s) => (
            <div key={s.step} className="max-w-full break-words text-muted">
              <p>
                {DONE[s.step]} {momentOf(s.at)}
                {s.by !== null && ` by ${s.by}`}
                {s.doctor !== null && `. Designated Doctor: ${drName(s.doctor)}`}
              </p>
              {s.comment !== null && <p className="whitespace-pre-line text-ink">“{s.comment}”</p>}
            </div>
          ))}
        </li>
      ))}
    </ol>
  );
}
