// Erases a photo of another patient's request form for good (W-06, D-116, SEC-C-78).
// A Lab Admin's own part of the visit page: what was here before, and who erased it.
// "Remove" is another thing: that photo is kept.
import { eraseRequestForm, listRequestForms, type AnswerOf } from '@labflow/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { visitsKey } from '../../shared/data/visits.js';
import { call, isApiError } from '../../shared/lib/api.js';
import { actionError, withFreshCode } from '../../shared/lib/step-up.js';
import { LinkButton } from '../../shared/ui/button.js';
import { Field } from '../../shared/ui/field.js';
import { FormDialog } from '../../shared/ui/form-dialog.js';
import { ErrorNote } from '../../shared/ui/surface.js';
import { toast } from '../../shared/ui/toast.js';

type Form = AnswerOf<typeof listRequestForms>['data'][number];
const moment = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
const when = (at: string, by: string | null): string =>
  `${moment.format(Date.parse(at))}${by === null ? '' : ` by ${by}`}`;

export function PastForms({
  labId,
  visitId,
  mayErase,
}: {
  readonly labId: string;
  readonly visitId: string;
  /** Not on phones, or while the lab is suspended. */
  readonly mayErase: boolean;
}) {
  const [erasing, setErasing] = useState<string | null>(null);
  const { data, error, refetch } = useQuery({
    queryKey: [...visitsKey(labId), 'request-forms', visitId],
    queryFn: async () => (await call(listRequestForms, { params: { labId, visitId } })).data,
  });
  if (error && !data) {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <ErrorNote>{actionError(error)}</ErrorNote>
        <LinkButton onClick={() => void refetch()}>Try again</LinkButton>
      </div>
    );
  }
  if (!data || data.length === 0) return null;
  const words = (f: Form): string | null =>
    f.erased
      ? `Photo erased ${when(f.erased.at, f.erased.by)}: ${f.erased.reason}`
      : f.removedAt === null
        ? null
        : `Taken off ${moment.format(Date.parse(f.removedAt))}, still kept. Added ${when(f.addedAt, f.addedBy)}.`;
  return (
    <>
      <ul className="flex min-w-0 flex-col gap-2">
        {data.map((f) => (
          <li key={f.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 empty:hidden">
            {words(f) !== null && (
              <span className="min-w-0 break-words text-muted">{words(f)}</span>
            )}
            {mayErase && f.erased === null && (
              <LinkButton
                danger
                aria-label={
                  f.removedAt === null
                    ? 'Wrong patient? Erase photo'
                    : `Wrong patient? Erase the photo added ${when(f.addedAt, f.addedBy)}`
                }
                onClick={() => {
                  setErasing(f.id);
                }}
              >
                Wrong patient? Erase photo
              </LinkButton>
            )}
          </li>
        ))}
      </ul>
      {erasing !== null && (
        <EraseDialog
          labId={labId}
          formId={erasing}
          onClose={() => {
            setErasing(null);
          }}
        />
      )}
    </>
  );
}

function EraseDialog({
  labId,
  formId,
  onClose,
}: {
  readonly labId: string;
  readonly formId: string;
  readonly onClose: () => void;
}) {
  const client = useQueryClient();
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
      await withFreshCode('Erasing a photo needs a fresh code from your authenticator app.', () =>
        call(eraseRequestForm, { params: { labId, formId }, body: { reason } }),
      );
      await client.invalidateQueries({ queryKey: visitsKey(labId) });
      toast('Photo erased');
      onClose();
    } catch (error) {
      if (isApiError(error, 'VALIDATION_FAILED')) setErrors({ reason: 'Check the reason.' });
      else setProblem(actionError(error));
      setBusy(false);
    }
  };
  return (
    <FormDialog
      title="Erase this photo for good?"
      description="Only for a photo of another patient's request form. Removed now. Fully deleted within an hour. Backup copies expire within 12 months. The note that a photo was here, who erased it and why, stays on the visit."
      place="small"
      dirty={false}
      busy={busy}
      problem={problem}
      submitLabel="Erase photo"
      danger
      closeLabel="Keep it"
      errors={errors}
      onSubmit={() => void submit()}
      onClose={onClose}
    >
      <Field
        label="Why?"
        hint="For example: Belongs to another patient. Don't write a patient's name."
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
