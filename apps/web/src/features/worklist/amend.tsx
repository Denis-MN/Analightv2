// Amending a released result (W-10). REQ-LAB-10, REQ-LAB-11, REQ-ACC-16, SEC-C-51.
//
// What is typed lives here, in memory. When a shared computer locks it is all that
// stays: the patient and the results go, and are loaded again.
import {
  amendResult,
  isCritical,
  REASON_MOST,
  withdrawAmendment,
  type AnswerOf,
} from '@labflow/contracts';
import { useState } from 'react';
import {
  dateOf,
  limitsLabel,
  outStep,
  valueLabel,
  type BenchTest,
  type ResultVersion,
} from '../../shared/data/results.js';
import { call, isApiError } from '../../shared/lib/api.js';
import { actionError, withFreshCode } from '../../shared/lib/step-up.js';
import { ConfirmDialog } from '../../shared/ui/dialog.js';
import { TextArea } from '../../shared/ui/field.js';
import { Flag } from '../../shared/ui/flag.js';
import { FormDialog } from '../../shared/ui/form-dialog.js';
import { checkedResult, CriticalDialog, flagFor, ResultField } from './result-field.js';

type Stage = AnswerOf<typeof amendResult>['stage'];
/** A test that was released, with or without an amendment on its way. */
export type Amendable = BenchTest & {
  readonly result: ResultVersion;
  readonly amending: NonNullable<BenchTest['amending']>;
};
export const isAmendable = (t: BenchTest): t is Amendable =>
  t.result !== null && t.amending !== null;

export interface Opened {
  readonly id: string;
  readonly version: number;
}

const CODE = 'Amending a result needs a fresh code from your authenticator app.';

interface Draft {
  readonly value: string;
  readonly note: string;
  readonly reason: string;
}
const NOTHING: Draft = { value: '', note: '', reason: '' };
const startOf = (t: Amendable): Draft => ({
  // Words are corrected. A number is typed again, so nobody sends the old one by habit.
  value: t.amends !== null || t.kind === 'text' ? t.result.value : '',
  note: t.result.note ?? '',
  reason: t.amends === null ? '' : (t.result.reason ?? ''),
});

export function AmendDialog({
  labId,
  opened,
  test,
  noApproval,
  onChanged,
  onDone,
  onClose,
}: {
  readonly labId: string;
  /** The test, and the version this person saw when it opened. */
  readonly opened: Opened;
  /** Goes when a shared computer locks, and is loaded again. */
  readonly test: Amendable | undefined;
  /** The lab releases without a separate approval (REQ-LAB-09). */
  readonly noApproval: boolean;
  readonly onChanged: () => Promise<unknown>;
  readonly onDone: (stage: Stage) => Promise<unknown>;
  readonly onClose: () => void;
}) {
  /** Only what the person typed. The rest is the lab's, and goes with the result. */
  const [typed, setTyped] = useState<Partial<Draft>>({});
  const start = test ? startOf(test) : NOTHING;
  const draft: Draft = { ...start, ...typed };
  const [errors, setErrors] = useState<Partial<Record<keyof Draft, string>>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  const edit = (change: Partial<Draft>): void => {
    setTyped({ ...typed, ...change });
    const left = Object.entries(errors).filter(([field]) => !(field in change));
    setErrors(Object.fromEntries(left));
    setProblem(null);
  };
  const released = test && (test.amends ?? test.result);
  const out = released && outStep(released);

  const submit = async (confirmed: boolean): Promise<void> => {
    if (!test || busy) return;
    const found = checkedResult(test, draft.value);
    const wrong = {
      ...('wrong' in found ? { value: found.wrong } : {}),
      ...(draft.reason.trim() === '' ? { reason: 'Say why the result changes.' } : {}),
    };
    setErrors(wrong);
    if ('wrong' in found || Object.keys(wrong).length > 0) return;
    const { value } = found;
    if (isCritical(flagFor(test, value)) && !confirmed) {
      setChecking(true);
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      const body = {
        // The one this person saw first, so nobody else's amendment is lost.
        version: opened.version,
        value,
        note: draft.note.trim() === '' ? null : draft.note.trim(),
        reason: draft.reason.trim(),
        confirmed,
      };
      const { stage } = await withFreshCode(CODE, () =>
        call(amendResult, { params: { labId, orderTestId: opened.id }, body }),
      );
      await onDone(stage);
    } catch (e) {
      setBusy(false);
      if (isApiError(e, 'VALIDATION_FAILED')) {
        const at = (field: string) => e.fields.find((f) => f.pointer === `/body/${field}`);
        const about = at('value');
        setErrors({
          ...(about?.code === 'unchanged'
            ? { value: 'This is what the released result says. Change the result or the note.' }
            : about
              ? { value: 'Check the result. It is plain text, without hidden characters.' }
              : {}),
          ...(at('note')
            ? { note: 'Check the note. It can have 20 lines and 1,000 characters.' }
            : {}),
          ...(at('reason')
            ? { reason: 'Check the reason. It can have 20 lines and 1,000 characters.' }
            : {}),
        });
      } else if (isApiError(e, 'VERSION_CONFLICT')) {
        setProblem(
          "Someone else changed this amendment in the meantime. Yours isn't saved. Close this and look at theirs first.",
        );
        await onChanged();
      } else setProblem(actionError(e));
    }
  };
  return (
    <FormDialog
      title={test ? `Amend ${test.name}` : 'Amend result'}
      description={
        test
          ? `${out ? `Released ${dateOf(out.at)}${out.by === null ? '' : ` by ${out.by}`}. ` : ''}Amendments ${test.amending.open ? 'close' : 'closed'} on ${dateOf(test.amending.until)}.`
          : 'The result comes back when it is loaded.'
      }
      place="amend"
      dirty={(['value', 'note', 'reason'] as const).some((k) => draft[k] !== start[k])}
      busy={busy}
      problem={problem}
      submitLabel="Submit amendment"
      errors={errors}
      onSubmit={() => void submit(false)}
      onClose={onClose}
    >
      {test && released ? (
        <div className="grid gap-5 sm:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-1">
            <p className="font-medium text-muted">Current result</p>
            <div className="flex min-h-11 flex-wrap items-center gap-3">
              <s
                className={`max-w-full text-muted break-words whitespace-pre-line ${test.kind === 'number' ? 'font-mono text-[18px]' : ''}`}
              >
                {valueLabel(released.value, test.kind, test.unit)}
              </s>
              {released.flag && <Flag flag={released.flag} />}
            </div>
            {released.range && (
              <p className="text-muted">
                Reference {limitsLabel(released.range)}
                {test.unit !== null && ` ${test.unit}`}
              </p>
            )}
          </div>
          <div className="min-w-0">
            <ResultField
              test={test}
              label="New result"
              value={draft.value}
              error={errors.value ?? null}
              onChange={(value) => {
                edit({ value });
              }}
            />
          </div>
        </div>
      ) : (
        <p role="status" className="text-muted">
          Loading the result…
        </p>
      )}
      <TextArea
        label="Reason"
        rows={3}
        maxLength={REASON_MOST}
        value={draft.reason}
        error={errors.reason}
        hint="Prints on the amended report."
        onChange={(e) => {
          edit({ reason: e.target.value });
        }}
      />
      <TextArea
        label="Note (optional)"
        rows={2}
        maxLength={1000}
        value={draft.note}
        error={errors.note}
        hint="Prints on the report, under the result."
        onChange={(e) => {
          edit({ note: e.target.value });
        }}
      />
      <p className="rounded-sm bg-badge-blue-bg px-3 py-2 text-badge-blue-fg">
        {noApproval
          ? 'This waits on the Workbench to be released again. Once released,'
          : 'This goes back to Approvals. Once approved,'}{' '}
        the report is re-issued marked AMENDED. The old report stays in history, and its QR check
        will say &quot;Amended on&quot; the new date.
      </p>
      {checking && test && (
        <CriticalDialog
          test={test}
          value={draft.value}
          onConfirm={() => {
            setChecking(false);
            void submit(true);
          }}
          onCancel={() => {
            setChecking(false);
          }}
        />
      )}
    </FormDialog>
  );
}

export function WithdrawDialog({
  labId,
  test,
  onChanged,
  onDone,
  onClose,
}: {
  readonly labId: string;
  readonly test: Amendable;
  readonly onChanged: () => Promise<unknown>;
  readonly onDone: () => Promise<unknown>;
  readonly onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const withdraw = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await withFreshCode(
        'Withdrawing an amendment needs a fresh code from your authenticator app.',
        () =>
          call(withdrawAmendment, {
            params: { labId, orderTestId: test.id },
            body: { version: test.result.version },
          }),
      );
      await onDone();
    } catch (e) {
      setBusy(false);
      if (isApiError(e, 'VERSION_CONFLICT', 'RESULT_STEP_CONFLICT')) {
        setError('Someone else dealt with this amendment in the meantime. Nothing was withdrawn.');
        await onChanged();
      } else setError(actionError(e));
    }
  };
  return (
    <ConfirmDialog
      title="Withdraw this amendment?"
      text={`The released result of ${test.name} stays as it is. The history keeps both.`}
      confirm="Withdraw amendment"
      cancel="Keep it"
      danger
      busy={busy}
      error={error}
      onConfirm={() => void withdraw()}
      onCancel={onClose}
    />
  );
}
