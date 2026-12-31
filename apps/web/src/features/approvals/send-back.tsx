// Sends results back to the Technician with a note (W-09, REQ-LAB-15). It keeps what
// was typed when a shared computer locks. The names and results load again after.
import { returnResults } from '@labflow/contracts';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import {
  countOf,
  valueLabel,
  visitResultsQuery,
  type QueueList,
} from '../../shared/data/results.js';
import { call, isApiError } from '../../shared/lib/api.js';
import { useCleared } from '../../shared/lib/hooks.js';
import { actionError } from '../../shared/lib/step-up.js';
import { Checkbox, TextArea } from '../../shared/ui/field.js';
import { FormDialog } from '../../shared/ui/form-dialog.js';
import { inList } from './visit-panel.js';

export function SendBackDialog({
  labId,
  visitId,
  step,
  start,
  onClose,
  onChanged,
  onSent,
}: {
  readonly labId: string;
  readonly visitId: string;
  readonly step: QueueList;
  /** Ticked when it opens. */
  readonly start: readonly string[];
  readonly onClose: () => void;
  readonly onChanged: () => Promise<void>;
  readonly onSent: (count: number) => Promise<void>;
}) {
  const cleared = useCleared();
  // The same as behind the dialog, so it isn't another look.
  const query = useQuery({
    ...visitResultsQuery(labId, visitId),
    enabled: !cleared,
    staleTime: Infinity,
  });
  const visit = cleared ? undefined : query.data;
  const tests = visit && inList(visit.tests, step);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set(start));
  const [comment, setComment] = useState('');
  const [errors, setErrors] = useState<{
    tests?: string | undefined;
    comment?: string | undefined;
  }>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const chosen = tests?.filter((t) => picked.has(t.id)) ?? [];
  const every = chosen.length === tests?.length;

  const submit = async (): Promise<void> => {
    if (!tests) return;
    const wrong = {
      ...(chosen.length === 0 ? { tests: 'Tick at least one result.' } : {}),
      ...(comment.trim() === '' ? { comment: 'Say what the Technician should do.' } : {}),
    };
    setErrors(wrong);
    if (Object.keys(wrong).length > 0) return;
    setBusy(true);
    setProblem(null);
    try {
      await call(returnResults, {
        params: { labId, visitId },
        body: { comment, tests: chosen.map((t) => ({ id: t.id, version: t.result.version })) },
      });
      await onSent(chosen.length);
    } catch (e) {
      if (isApiError(e, 'VALIDATION_FAILED')) {
        setErrors({ comment: 'Check the note. It can have 20 lines and 1,000 characters.' });
      } else if (isApiError(e, 'VERSION_CONFLICT', 'RESULT_STEP_CONFLICT')) {
        setProblem('One of these results changed in the meantime. Nothing was sent back. Check the list and try again.'); // prettier-ignore
        await onChanged();
      } else setProblem(actionError(e));
      setBusy(false);
    }
  };
  const pick = (ids: readonly string[], on: boolean): void => {
    const next = new Set(picked);
    for (const id of ids) {
      if (on) next.add(id);
      else next.delete(id);
    }
    setPicked(next);
    setErrors({ ...errors, tests: undefined });
  };
  return (
    <FormDialog
      title="Send back for correction"
      description={
        visit
          ? `${visit.patient.fullName}, ${visit.patient.patientNumber}`
          : 'The patient comes back when the results are loaded.'
      }
      dirty={comment.trim() !== ''}
      busy={busy}
      problem={problem ?? (query.error && !cleared && !visit ? actionError(query.error) : null)}
      submitLabel="Send back"
      errors={errors}
      onSubmit={() => void submit()}
      onClose={onClose}
    >
      {tests ? (
        <fieldset
          data-wrong={errors.tests ? true : undefined}
          tabIndex={-1}
          aria-describedby={errors.tests ? 'send-back-tests' : undefined}
          className="flex flex-col gap-3 outline-none"
        >
          <legend className="mb-2 font-medium text-muted">Which results</legend>
          {tests.length > 1 && (
            <Checkbox
              label={`All ${countOf(tests.length, 'result')}`}
              checked={every}
              onChange={(e) => {
                pick(tests.map((t) => t.id), e.target.checked); // prettier-ignore
              }}
            />
          )}
          <div className="flex max-h-60 flex-col gap-3 overflow-y-auto p-0.5">
            {tests.map((t) => (
              <Checkbox
                key={t.id}
                label={t.name}
                hint={shortValue(valueLabel(t.result.value, t.kind, t.unit))}
                checked={picked.has(t.id)}
                onChange={(e) => {
                  pick([t.id], e.target.checked);
                }}
              />
            ))}
          </div>
          {errors.tests && (
            <p id="send-back-tests" className="text-danger">
              {errors.tests}
            </p>
          )}
        </fieldset>
      ) : (
        <p role="status" className="text-muted">
          Loading results…
        </p>
      )}
      <TextArea
        label="Note for the Technician"
        rows={3}
        maxLength={1000}
        value={comment}
        error={errors.comment}
        onChange={(e) => {
          setComment(e.target.value);
          setErrors({ ...errors, comment: undefined });
        }}
      />
      <p className="text-muted">
        The rest of the visit stays in your queue. Sent back results go to the Technician&apos;s
        Returned tab and can&apos;t be released until re-entered.
        {chosen.some((t) => t.amends !== null) &&
          ' An amendment can be changed or withdrawn by whoever may amend results. The released result stays until then.'}
      </p>
    </FormDialog>
  );
}
const shortValue = (text: string): string => (text.length > 120 ? `${text.slice(0, 120)}…` : text);
