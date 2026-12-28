// W-08: one dialog that goes through the tests of a visit, keyboard first.
// REQ-LAB-02 to 04, REQ-LAB-06, REQ-LAB-09, REQ-LAB-12, SEC-C-51.
//
// What is typed lives here, in memory, and nowhere else. On a locked shared computer
// it is all that stays: the patient and the saved results go and are loaded again.
import {
  flagOf,
  isCritical,
  numberResult,
  releaseResults,
  setResult,
  type AnswerOf,
  type ResultFlag,
} from '@labflow/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useBlocker } from '@tanstack/react-router';
import { CircleCheck } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { ageLabel, SEX_LABELS } from '../../shared/data/patients.js';
import {
  countOf,
  limitsLabel,
  momentOf,
  valueLabel,
  visitResultsQuery,
  whoLabel,
  worklistKey,
  type BenchTest,
  type VisitResults,
} from '../../shared/data/results.js';
import { call, isApiError } from '../../shared/lib/api.js';
import { useCleared } from '../../shared/lib/hooks.js';
import { dayOf, drName } from '../../shared/lib/labels.js';
import { actionError } from '../../shared/lib/step-up.js';
import { Button } from '../../shared/ui/button.js';
import { ConfirmDialog, Dialog } from '../../shared/ui/dialog.js';
import { RadioCards, TextArea } from '../../shared/ui/field.js';
import { LeaveDialog } from '../../shared/ui/form-dialog.js';
import { ErrorNote, QuietNote } from '../../shared/ui/surface.js';
import { Flag } from '../../shared/ui/flag.js';
import { toast } from '../../shared/ui/toast.js';

type SavedAnswer = AnswerOf<typeof setResult>;

interface Draft {
  readonly value: string;
  readonly note: string;
}
const draftOf = (t: BenchTest): Draft => ({ value: t.result?.value ?? '', note: t.result?.note ?? '' }); // prettier-ignore
const same = (a: Draft, b: Draft): boolean =>
  a.value.trim() === b.value.trim() && a.note.trim() === b.note.trim();

const flagFor = (t: BenchTest, value: string): ResultFlag | null => {
  const number = t.kind === 'number' ? numberResult(value) : null;
  return number !== null && t.range ? flagOf(number, t.range) : null;
};

/** Entered, and the Technician releases it (REQ-LAB-09). */
const toRelease = (t: BenchTest): boolean => t.stage === 'release';
/** Without a result, or with one that was sent back (REQ-LAB-15). */
const toDo = (t: BenchTest): boolean => t.result === null || t.stage === 'returned';
/** The first one after this to do, then from the top. null: none left. */
function nextPending(tests: readonly BenchTest[], from: string | null): BenchTest | null {
  const i = tests.findIndex((t) => t.id === from);
  return [...tests.slice(i + 1), ...tests.slice(0, i + 1)].find(toDo) ?? null;
}

export function ResultEntry({
  labId,
  visitId,
  onClose,
}: {
  readonly labId: string;
  readonly visitId: string;
  readonly onClose: () => void;
}) {
  const client = useQueryClient();
  const cleared = useCleared();
  const key = visitResultsQuery(labId, visitId).queryKey;
  const query = useQuery({
    ...visitResultsQuery(labId, visitId),
    enabled: !cleared,
    // Fresh when it opens. After that a save puts its own result in here, because
    // every load is a recorded look.
    staleTime: Infinity,
    refetchOnMount: 'always',
  });
  const visit = cleared ? undefined : query.data;
  const [drafts, setDrafts] = useState<Readonly<Record<string, Draft>>>({});
  /** null: not chosen yet, so the first one to do. 'done': nothing left. */
  const [place, setPlace] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);

  const current =
    place === 'done' || !visit
      ? undefined
      : (visit.tests.find((t) => t.id === place) ?? nextPending(visit.tests, null) ?? visit.tests[0]); // prettier-ignore
  // From here on only the person moves it, whatever a later load brings.
  if (place === null && visit && current) {
    // Everything is in and only has to be released: straight to that.
    const last = !visit.tests.some(toDo) && visit.tests.some(toRelease);
    setPlace(last ? 'done' : current.id);
  }
  const unsaved = (t: BenchTest): boolean => {
    const draft = drafts[t.id];
    // Approved in the meantime: there is nothing left to save.
    if (t.stage === 'released') return false;
    return draft !== undefined && !same(draft, draftOf(t));
  };
  // While the saved results are away nobody can tell, so anything typed counts.
  const dirty = visit ? visit.tests.some(unsaved) : Object.keys(drafts).length > 0;
  const leaving = useBlocker({
    shouldBlockFn: ({ next }) => dirty && !next.pathname.startsWith('/login'),
    enableBeforeUnload: () => dirty,
    withResolver: true,
  });
  const close = (): void => {
    void client.invalidateQueries({ queryKey: worklistKey(labId) });
    onClose();
  };
  const forget = (id: string): void => {
    setDrafts((all) => Object.fromEntries(Object.entries(all).filter(([k]) => k !== id)));
  };

  const saved = (
    test: BenchTest,
    value: string,
    note: string | null,
    { stage, ...answer }: SavedAnswer,
  ): void => {
    // prettier-ignore
    const result = {
      ...answer,
      value,
      note,
      reason: null,
      range: answer.flag === null ? null : test.range,
      enteredBy: null,
      enteredAt: new Date().toISOString(),
      steps: [],
    };
    const put = (v: VisitResults): VisitResults => ({
      ...v,
      tests: v.tests.map((t) => (t.id === test.id ? { ...t, stage, result } : t)),
    });
    client.setQueryData(key, (now) => now && put(now));
    forget(test.id);
    if (visit) setPlace(nextPending(put(visit).tests, test.id)?.id ?? 'done');
  };

  const title = current ? `Enter results · ${current.package ?? current.name}` : 'Enter results';
  const at = visit && current ? visit.tests.indexOf(current) : -1;
  return (
    <Dialog
      title={title}
      place="entry"
      description={
        visit
          ? `${visit.patient.fullName}, ${visit.patient.patientNumber} · ${SEX_LABELS[visit.patient.sex]}, ${ageLabel(visit.patient.age)}${current ? ` · ${current.specimen}` : ''}`
          : 'The patient comes back when the results are loaded.'
      }
      onClose={() => {
        if (dirty) setAsking(true);
        else close();
      }}
    >
      {!visit ? (
        query.error && !cleared ? (
          <>
            <ErrorNote>{actionError(query.error)}</ErrorNote>
            <Button className="self-start" onClick={() => void query.refetch()}>
              Try again
            </Button>
          </>
        ) : (
          <p role="status" className="text-muted">
            Loading results…
          </p>
        )
      ) : (
        <div className="grid gap-5 md:grid-cols-[220px_minmax(0,1fr)]">
          <nav aria-label="Tests" className="max-h-[460px] overflow-y-auto max-md:hidden">
            <ol className="flex flex-col gap-1 p-0.5">
              {visit.tests.map((t) => (
                <li key={t.id}>
                  <button
                    type="button"
                    aria-current={t === current ? 'step' : undefined}
                    onClick={() => {
                      setPlace(t.id);
                    }}
                    className="flex w-full items-center justify-between gap-2 rounded-sm px-3 py-2 text-left hover:bg-sunken aria-[current=step]:bg-primary-subtle aria-[current=step]:font-medium aria-[current=step]:text-primary-strong"
                  >
                    <span className="min-w-0 break-words">{t.name}</span>
                    <span className="text-small shrink-0 text-muted">
                      {unsaved(t)
                        ? 'Not saved'
                        : t.stage === 'returned'
                          ? 'Returned'
                          : t.stage === 'released'
                            ? 'Released'
                            : t.stage === 'release'
                              ? 'To release'
                              : t.result && (t.result.version > 1 ? 'Edited' : 'Saved')}
                    </span>
                  </button>
                </li>
              ))}
            </ol>
          </nav>
          {current?.stage === 'released' ? (
            <Released
              key={current.id}
              test={current}
              position={`Test ${String(at + 1)} of ${String(visit.tests.length)}`}
              onNext={() => {
                setPlace(nextPending(visit.tests, current.id)?.id ?? 'done');
              }}
            />
          ) : current ? (
            <Entry
              key={current.id}
              labId={labId}
              test={current}
              position={`Test ${String(at + 1)} of ${String(visit.tests.length)}`}
              draft={drafts[current.id] ?? draftOf(current)}
              last={at === visit.tests.length - 1}
              onDraft={(d) => {
                setDrafts((all) => ({ ...all, [current.id]: d }));
              }}
              onSaved={(...with_) => {
                saved(current, ...with_);
              }}
              onSame={() => {
                forget(current.id);
                setPlace(nextPending(visit.tests, current.id)?.id ?? 'done');
              }}
              onConflict={() => void query.refetch()}
              onBack={
                at > 0
                  ? () => {
                      setPlace(visit.tests[at - 1]?.id ?? null);
                    }
                  : null
              }
              onSkip={() => {
                setPlace(visit.tests[at + 1]?.id ?? null);
              }}
            />
          ) : visit.tests.some(toRelease) ? (
            <Release
              labId={labId}
              visit={visit}
              left={visit.tests.filter(unsaved).length}
              onChanged={() => void query.refetch()}
              onReleased={(n) => {
                toast(`${countOf(n, 'result')} released`);
                void client.invalidateQueries({ queryKey: key, refetchType: 'none' });
                if (dirty) setAsking(true);
                else close();
              }}
              onClose={() => {
                if (dirty) setAsking(true);
                else close();
              }}
            />
          ) : (
            <Finished
              left={visit.tests.filter(unsaved).length}
              tests={visit.tests}
              onClose={() => {
                if (dirty) setAsking(true);
                else close();
              }}
            />
          )}
        </div>
      )}
      {asking && (
        <LeaveDialog
          onLeave={close}
          onStay={() => {
            setAsking(false);
          }}
        />
      )}
      {leaving.status === 'blocked' && (
        <LeaveDialog onLeave={leaving.proceed} onStay={leaving.reset} />
      )}
    </Dialog>
  );
}

/** What happens next, under the steps these results were entered with (W-08, W-36). */
const nextStep = (tests: readonly BenchTest[]): string =>
  tests.some((t) => t.stage === 'check')
    ? "They're waiting to be checked. You can change them until they're approved."
    : tests.some((t) => t.stage === 'approve')
      ? "They're waiting for approval. You can change them until they're approved."
      : 'They are released.';

/**
 * The last step in a lab without a separate approval (W-08, REQ-LAB-09). It can't be
 * undone, so what goes out is listed, and Enter after the last result doesn't do it.
 */
function Release({
  labId,
  visit,
  left,
  onChanged,
  onReleased,
  onClose,
}: {
  readonly labId: string;
  readonly visit: VisitResults;
  readonly left: number;
  readonly onChanged: () => void;
  readonly onReleased: (n: number) => void;
  readonly onClose: () => void;
}) {
  const heading = useRef<HTMLParagraphElement>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const going = visit.tests.filter(toRelease);
  const others = visit.tests.filter((t) => t.stage === 'check' || t.stage === 'approve').length;
  useEffect(() => {
    heading.current?.focus();
  }, []);
  const release = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      await call(releaseResults, {
        params: { labId, visitId: visit.visitId },
        body: { tests: going.map((t) => ({ id: t.id, version: t.result?.version ?? 0 })) },
      });
      onReleased(going.length);
    } catch (e) {
      setBusy(false);
      if (isApiError(e, 'VERSION_CONFLICT', 'RESULT_STEP_CONFLICT', 'NOT_FOUND')) {
        setProblem(
          'Something changed in the meantime, so nothing was released. Look at the results again.',
        );
        onChanged();
        return;
      }
      setProblem(actionError(e));
    }
  };
  return (
    <div className="flex min-w-0 flex-col items-start gap-4">
      <p ref={heading} tabIndex={-1} role="status" className="text-h3 outline-none">
        All results entered.
      </p>
      <p className="text-muted">
        {visit.doctor === null
          ? 'Check them once more.'
          : `These results go on the report under ${drName(visit.doctor)}.`}{' '}
        After releasing you can't change them here.
      </p>
      <ul aria-label="To release" className="flex w-full flex-col gap-2 rounded-md bg-bg px-4 py-3">
        {going.map((t) => (
          <li key={t.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="min-w-0 flex-1 basis-40 break-words text-muted">{t.name}</span>
            <span className="line-clamp-4 min-w-0 break-words whitespace-pre-line">
              {t.result && valueLabel(t.result.value, t.kind, t.unit)}
            </span>
            {t.result?.flag && <Flag flag={t.result.flag} />}
          </li>
        ))}
      </ul>
      {others > 0 && (
        <QuietNote>
          {countOf(others, 'result')} of this visit {others === 1 ? 'waits' : 'wait'} for an
          approval. {others === 1 ? 'It was' : 'They were'} entered before your lab changed how it
          approves results.
        </QuietNote>
      )}
      {left > 0 && (
        <ErrorNote>
          Some changes are not saved yet. Save them first. They are marked in the list.
        </ErrorNote>
      )}
      {problem && <ErrorNote>{problem}</ErrorNote>}
      <div className="flex w-full flex-wrap justify-end gap-2">
        <Button variant="secondary" disabled={busy} onClick={onClose}>
          Not now
        </Button>
        <Button busy={busy} disabled={left > 0} onClick={() => void release()}>
          Release results
        </Button>
      </div>
    </div>
  );
}

/** An approved result, to look at only. */
function Released({
  test: t,
  position,
  onNext,
}: {
  readonly test: BenchTest;
  readonly position: string;
  readonly onNext: () => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    button.current?.focus();
  }, []);
  return (
    <div className="flex min-w-0 flex-col gap-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-h2 break-words">{t.name}</h3>
          <p className="font-mono text-muted">{t.code}</p>
        </div>
        <p className="text-muted">{position}</p>
      </div>
      <p className="break-words whitespace-pre-line">
        {t.result && valueLabel(t.result.value, t.kind, t.unit)}{' '}
        {t.result?.flag && <Flag flag={t.result.flag} />}
      </p>
      <Reference test={t} changed={false} />
      <QuietNote>
        This result is {t.result?.steps.at(-1)?.step === 'release' ? 'released' : 'approved'}, so it
        can&apos;t be changed here.
      </QuietNote>
      <Button ref={button} className="self-end" onClick={onNext}>
        Next
      </Button>
    </div>
  );
}

function Finished({
  left,
  tests,
  onClose,
}: {
  readonly left: number;
  readonly tests: readonly BenchTest[];
  readonly onClose: () => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    button.current?.focus();
  }, []);
  return (
    <div className="flex flex-col items-start gap-4 py-4">
      <span className="grid size-12 place-items-center rounded-full bg-badge-green-bg text-badge-green-fg">
        <CircleCheck aria-hidden className="size-7" />
      </span>
      <p role="status" className="text-h3">
        All results entered.
      </p>
      <p className="text-muted">
        {left > 0
          ? 'Some changes are not saved yet. They are marked in the list.'
          : `${nextStep(tests)} Every change is kept in the history.`}
      </p>
      <Button ref={button} onClick={onClose}>
        Close
      </Button>
    </div>
  );
}

function Entry({
  labId,
  test: t,
  position,
  draft,
  last,
  onDraft,
  onSaved,
  onSame,
  onConflict,
  onBack,
  onSkip,
}: {
  readonly labId: string;
  readonly test: BenchTest;
  readonly position: string;
  readonly draft: Draft;
  readonly last: boolean;
  readonly onDraft: (draft: Draft) => void;
  readonly onSaved: (value: string, note: string | null, answer: SavedAnswer) => void;
  /** Enter on a result nobody changed. */
  readonly onSame: () => void;
  readonly onConflict: () => void;
  readonly onBack: (() => void) | null;
  readonly onSkip: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [noteError, setNoteError] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  // Straight into the result, for every test (REQ-LAB-04).
  const toField = (): void => {
    form.current
      ?.querySelector<HTMLElement>('input:checked, input:not([type=radio]), input, textarea')
      ?.focus();
  };
  useEffect(toField, []);
  const flag = flagFor(t, draft.value);
  const critical = isCritical(flag);
  const edit = (change: Partial<Draft>): void => {
    onDraft({ ...draft, ...change });
    if (change.value !== undefined) setError(null);
    if (change.note !== undefined) setNoteError(null);
    setProblem(null);
  };
  const wrong = (text: string): void => {
    setError(text);
    toField();
  };

  const save = async (confirmed: boolean): Promise<void> => {
    if (busy) return;
    setProblem(null);
    const typed = draft.value.trim();
    if (typed === '') {
      wrong(t.kind === 'binary' ? 'Choose Positive or Negative.' : 'Type the result first.');
      return;
    }
    const value = t.kind === 'number' ? numberResult(typed) : typed;
    if (value === null) {
      wrong('Type a number, for example 4.5.');
      return;
    }
    // A result that was sent back needs a new version, even when it was right.
    if (t.stage !== 'returned' && t.result && same({ ...draft, value }, draftOf(t))) {
      onSame();
      return;
    }
    if (critical && !confirmed) {
      setChecking(true);
      return;
    }
    const note = draft.note.trim() === '' ? null : draft.note.trim();
    setBusy(true);
    try {
      const answer = await call(setResult, {
        params: { labId, orderTestId: t.id },
        body: { version: t.result?.version ?? 0, value, note, confirmed },
      });
      onSaved(value, note, answer);
    } catch (e) {
      setBusy(false);
      if (isApiError(e, 'VALIDATION_FAILED')) {
        const about = e.fields.find((f) => f.pointer === '/body/note');
        if (about) setNoteError('Check the note. It can have 20 lines and 1,000 characters.');
        else wrong('Check the result. It is plain text, without hidden characters.');
        return;
      }
      if (isApiError(e, 'RESULT_RELEASED')) onConflict();
      if (isApiError(e, 'VERSION_CONFLICT')) {
        setProblem(
          "Someone else saved this result in the meantime. What you typed isn't saved. Check theirs first.",
        );
        onConflict();
        return;
      }
      setProblem(actionError(e));
    }
  };
  const keys = (e: KeyboardEvent): void => {
    if (e.key !== 'Enter') return;
    const words = e.target instanceof HTMLTextAreaElement;
    if (e.shiftKey && !words) {
      e.preventDefault();
      onBack?.();
    } else if (words && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      void save(false);
    }
  };
  const changed = t.result !== null && !same(draft, draftOf(t));
  const sentBack = t.stage === 'returned' ? t.result?.steps.findLast((s) => s.step === 'return') : undefined; // prettier-ignore
  return (
    <form
      ref={form}
      noValidate
      aria-label={t.name}
      className="flex min-w-0 flex-col gap-5"
      onKeyDown={keys}
      onSubmit={(e) => {
        e.preventDefault();
        void save(false);
      }}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-h2 break-words">{t.name}</h3>
          <p className="font-mono text-muted">{t.code}</p>
        </div>
        <p className="text-muted">{position}</p>
      </div>
      {sentBack && (
        <div className="flex flex-col gap-1 rounded-sm bg-badge-amber-bg px-3 py-2 break-words text-badge-amber-fg">
          <p className="font-medium">
            Sent back{sentBack.by !== null && ` by ${sentBack.by}`}, {momentOf(sentBack.at)}
          </p>
          <p className="whitespace-pre-line">{sentBack.comment}</p>
        </div>
      )}
      {t.kind === 'number' ? (
        <Result
          value={draft.value}
          unit={t.unit}
          error={error}
          flag={flag}
          warn={critical ? 'Check this value.' : null}
          onChange={(value) => {
            edit({ value });
          }}
        />
      ) : t.kind === 'binary' ? (
        <RadioCards
          legend="Result"
          className="sm:grid-cols-2"
          options={[
            { value: 'positive', label: 'Positive' },
            { value: 'negative', label: 'Negative' },
          ]}
          value={draft.value}
          error={error}
          onChange={(value) => {
            edit({ value });
          }}
        />
      ) : (
        <TextArea
          label="Result"
          rows={6}
          maxLength={4000}
          value={draft.value}
          error={error}
          hint="Plain text."
          onChange={(e) => {
            edit({ value: e.target.value });
          }}
        />
      )}
      <Reference test={t} changed={changed} />
      <TextArea
        label="Note (optional)"
        rows={2}
        maxLength={1000}
        value={draft.note}
        error={noteError}
        hint="Prints on the report, under the result."
        onChange={(e) => {
          edit({ note: e.target.value });
        }}
      />
      {problem && <ErrorNote>{problem}</ErrorNote>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <p className="w-full text-muted">
          {t.kind === 'text'
            ? 'Ctrl or ⌘ + Enter saves and moves on.'
            : 'Enter saves and moves on. Shift + Enter goes back.'}
        </p>
        <Button variant="secondary" disabled={busy || onBack === null} onClick={() => onBack?.()}>
          Back
        </Button>
        {!last && (
          <Button variant="secondary" disabled={busy} onClick={onSkip}>
            Skip for now
          </Button>
        )}
        <Button type="submit" busy={busy}>
          Save and next
        </Button>
      </div>
      {checking && flag && t.range && (
        <ConfirmDialog
          title="Check this value"
          text={`${valueLabel(numberResult(draft.value) ?? '', t.kind, t.unit)} is ${
            flag === 'critical_low'
              ? `below the critical limit of ${valueLabel(t.range.veryLow ?? '', t.kind, t.unit)}`
              : `above the critical limit of ${valueLabel(t.range.veryHigh ?? '', t.kind, t.unit)}`
          }. Save it only if it is right.`}
          confirm="It's right, save"
          cancel="Change it"
          onConfirm={() => {
            setChecking(false);
            void save(true);
          }}
          onCancel={() => {
            setChecking(false);
            // After the dialog has given the focus back.
            setTimeout(toField, 0);
          }}
        />
      )}
    </form>
  );
}

function Result({
  value,
  unit,
  error,
  flag,
  warn,
  onChange,
}: {
  readonly value: string;
  readonly unit: string | null;
  readonly error: string | null;
  readonly flag: ResultFlag | null;
  readonly warn: string | null;
  readonly onChange: (value: string) => void;
}) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor="bench-result" className="font-medium text-muted">
        Result
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <input
          id="bench-result"
          inputMode="decimal"
          autoComplete="off"
          maxLength={24}
          value={value}
          aria-invalid={error ? true : undefined}
          aria-describedby="bench-result-unit bench-result-says"
          onChange={(e) => {
            onChange(e.target.value);
          }}
          className={`h-11 w-44 rounded-sm border bg-surface px-3 font-mono text-[18px] ${error ? 'border-danger' : 'border-line-strong'}`}
        />
        <span id="bench-result-unit" className="font-mono text-muted">
          {unit}
        </span>
        <span aria-live="polite">{flag && <Flag flag={flag} />}</span>
      </div>
      <p id="bench-result-says" aria-live="polite" className="text-danger empty:hidden">
        {error ?? warn}
      </p>
    </div>
  );
}

function Reference({ test: t, changed }: { readonly test: BenchTest; readonly changed: boolean }) {
  const rows: [string, string][] = [];
  if (t.range) rows.push(['Reference', `${limitsLabel(t.range)}${t.unit === null ? '' : ` ${t.unit}`}`], ['Range used', whoLabel(t.range)]); // prettier-ignore
  if (t.previous) {
    const { value, unit, collectedOn } = t.previous;
    rows.push(['Result before', `${valueLabel(value, t.kind, unit)}, ${dayOf(collectedOn)}`]);
  }
  if (changed && t.result) rows.push(['Saved now', valueLabel(t.result.value, t.kind, t.unit)]);
  const none = t.kind === 'number' && t.range === null;
  if (rows.length === 0 && !none) return null;
  return (
    <div className="flex flex-col gap-2 rounded-md bg-bg px-4 py-3">
      {none && <p>No reference range. Result shows without a flag.</p>}
      {rows.length > 0 && (
        <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[120px_minmax(0,1fr)]">
          {rows.map(([name, value]) => (
            <div key={name} className="contents">
              <dt className="text-muted">{name}</dt>
              <dd className="line-clamp-4 break-words">{value}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}
