// W-09: what waits for a check or an approval, by visit. REQ-SET-09, REQ-LAB-07,
// REQ-LAB-08, REQ-LAB-15, REQ-ACC-16, SEC-C-51, D-36. Names and results, so never
// useKept(). The API decides who may do what.
import { roleLabel, type ApprovalStep, type LocalRoleNames } from '@labflow/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight } from 'lucide-react';
import { useId, useRef, useState, type ReactNode } from 'react';
import type { ActiveLab } from '../../shared/data/catalogue.js';
import { ageLabel, SEX_LABELS } from '../../shared/data/patients.js';
import {
  approvalsKey,
  approvalsQuery,
  countOf,
  momentOf,
  visitResultsQuery,
  waited,
  type QueueList,
  type Waiting,
} from '../../shared/data/results.js';
import { useCleared, useTitle, useWide } from '../../shared/lib/hooks.js';
import { actionError } from '../../shared/lib/step-up.js';
import { Button } from '../../shared/ui/button.js';
import { Flag } from '../../shared/ui/flag.js';
import { ErrorNote, QuietNote } from '../../shared/ui/surface.js';
import { toast } from '../../shared/ui/toast.js';
import { APPROVAL_LISTS } from './lists.js';
import { SendBackDialog } from './send-back.js';
import { VisitPanel } from './visit-panel.js';

const LABELS: Readonly<Record<QueueList, string>> = {
  check: 'To check',
  approve: 'To approve',
  returned: 'Sent back',
  approved: 'Approved today',
};
const EMPTY: Readonly<Record<QueueList, string>> = {
  check: 'Nothing waiting for approval.',
  approve: 'Nothing waiting for approval.',
  returned: 'Nothing is waiting to be entered again.',
  approved: 'Nothing was approved today.',
};
export const isStep = (list: QueueList): list is ApprovalStep =>
  list === 'check' || list === 'approve';

export function ApprovalsPage({
  active: { lab, permissions, roleNames },
  show,
  onShow,
}: {
  readonly active: ActiveLab;
  readonly show: QueueList | undefined;
  readonly onShow: (list: QueueList) => void;
}) {
  useTitle('Approvals');
  const client = useQueryClient();
  const wide = useWide();
  const cleared = useCleared();
  const heading = useRef<HTMLHeadingElement>(null);
  const approves = permissions.includes('results.approve');
  const checks = permissions.includes('results.check');
  // Its answer says which steps the lab has, and so which lists this person needs.
  const first = useQuery({ ...approvalsQuery(lab.id, 'approve'), enabled: !cleared });
  const mode = first.data?.mode;
  const counts = cleared ? undefined : first.data?.counts;
  const lists = APPROVAL_LISTS.filter(
    (l) =>
      !isStep(l) ||
      // Results keep their steps, so there can be some of the other kind left.
      (counts?.[l] ?? 0) > 0 ||
      (l === 'check' ? checks && mode === 'two_step' : approves || mode === 'single'),
  );
  const list: QueueList | undefined =
    mode === undefined
      ? undefined
      : show !== undefined && lists.includes(show)
        ? show
        : approves
          ? 'approve'
          : lists[0];
  const other = useQuery({
    ...approvalsQuery(lab.id, list ?? 'approve'),
    enabled: !cleared && list !== undefined && list !== 'approve',
  });
  const query = list === 'approve' ? first : other;
  const failed = first.error ?? query.error;
  const data = cleared || list === undefined ? undefined : query.data;

  /** Ids only, so the names go with the list. */
  const [open, setOpen] = useState<string | null>(null);
  const [sending, setSending] = useState<{
    visitId: string;
    /** Kept, so what was typed stays when the list is away (SEC-C-51). */
    step: ApprovalStep;
    picked: readonly string[];
  } | null>(null);
  const [problem, setProblem] = useState<{ visitId: string; text: string } | null>(null);

  /** The list first: a visit that left it isn't looked at again, and each look is recorded. */
  const refresh = async (visitId: string): Promise<void> => {
    await client.invalidateQueries({ queryKey: approvalsKey(lab.id) });
    const now = list && client.getQueryData(approvalsQuery(lab.id, list).queryKey);
    const here = now?.data.some((v) => v.visitId === visitId) ?? false;
    await client.invalidateQueries({
      queryKey: visitResultsQuery(lab.id, visitId).queryKey,
      refetchType: here ? 'active' : 'none',
    });
  };
  const done = async (visitId: string, words: string): Promise<void> => {
    await refresh(visitId);
    toast(words);
    heading.current?.focus();
  };
  const acts = lab.status === 'active' && wide;
  const gone = problem && data && !data.data.some((v) => v.visitId === problem.visitId);
  return (
    <>
      <div>
        <h1 ref={heading} tabIndex={-1} className="text-h1 outline-none">
          Approvals
        </h1>
        <p className="text-muted">Oldest first. Abnormal results are shown first in each visit.</p>
      </div>
      {mode === 'two_step' && !cleared && (
        <TwoStep names={roleNames} list={list} checks={checks} approves={approves} />
      )}
      {counts && (
        <div
          role="group"
          aria-label="Show"
          className="flex flex-wrap gap-1 self-start rounded-lg bg-sunken p-1"
        >
          {lists.map((l) => (
            <button
              key={l}
              type="button"
              aria-pressed={list === l}
              onClick={() => {
                setOpen(null);
                setProblem(null);
                onShow(l);
              }}
              className="h-8 rounded-full px-4 font-medium text-muted aria-pressed:bg-surface aria-pressed:text-ink aria-pressed:shadow-sm pointer-coarse:h-11"
            >
              {LABELS[l]} · {counts[l]}
            </button>
          ))}
        </div>
      )}
      {gone && <ErrorNote>{problem.text}</ErrorNote>}
      {!data || list === undefined ? (
        failed && !cleared ? (
          <>
            <ErrorNote>{actionError(failed)}</ErrorNote>
            <Button
              className="self-start"
              onClick={() => {
                void (first.error ? first : query).refetch();
              }}
            >
              Try again
            </Button>
          </>
        ) : (
          <p role="status" className="text-muted">
            Loading approvals…
          </p>
        )
      ) : (
        <>
          {data.more && (
            <QuietNote>
              Only the {list === 'approved' ? 'newest' : 'oldest'} {data.data.length} visits are
              shown.{list !== 'approved' && ' The others appear as these are done.'}
            </QuietNote>
          )}
          {data.data.length === 0 ? (
            <p role="status">{EMPTY[list]}</p>
          ) : (
            <ul className="flex flex-col gap-3">
              {data.data.map((v) => (
                <Row
                  key={v.visitId}
                  visit={v}
                  list={list}
                  now={query.dataUpdatedAt}
                  open={open === v.visitId}
                  onToggle={() => {
                    setOpen(open === v.visitId ? null : v.visitId);
                    setProblem(null);
                  }}
                >
                  <VisitPanel
                    labId={lab.id}
                    row={v}
                    list={list}
                    queue={data}
                    names={roleNames}
                    acts={acts}
                    problem={problem?.visitId === v.visitId ? problem.text : null}
                    onProblem={(text) => {
                      setProblem(text === null ? null : { visitId: v.visitId, text });
                    }}
                    onChanged={() => refresh(v.visitId)}
                    onDone={(words) => done(v.visitId, words)}
                    onSendBack={(picked) => {
                      if (isStep(list)) setSending({ visitId: v.visitId, step: list, picked });
                    }}
                  />
                </Row>
              ))}
            </ul>
          )}
        </>
      )}
      {sending && (
        <SendBackDialog
          labId={lab.id}
          visitId={sending.visitId}
          step={sending.step}
          start={sending.picked}
          onClose={() => {
            setSending(null);
          }}
          onChanged={() => refresh(sending.visitId)}
          onSent={async (n) => {
            await done(
              sending.visitId,
              `Sent back. ${countOf(n, 'result')} in the Technician's Returned tab.`,
            );
            setSending(null);
          }}
        />
      )}
    </>
  );
}

/** The two steps of the lab, with its own names for the roles (W-37). */
function TwoStep({
  names,
  list,
  checks,
  approves,
}: {
  readonly names: LocalRoleNames;
  readonly list: QueueList | undefined;
  readonly checks: boolean;
  readonly approves: boolean;
}) {
  const manager = roleLabel('lab_manager', names);
  const doctor = roleLabel('pathologist', names);
  const steps = [
    { list: 'check', text: `${manager} checks`, you: checks },
    { list: 'approve', text: `${doctor} approves`, you: approves },
  ] as const;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-line bg-surface px-5 py-3">
      <p className="font-medium">Your lab uses Two-step approval.</p>
      <ol className="flex flex-wrap gap-2">
        {steps.map((s, i) => (
          <li
            key={s.list}
            aria-current={s.list === list ? 'step' : undefined}
            className="rounded-full bg-sunken px-3 py-1 aria-[current=step]:bg-primary aria-[current=step]:text-on-primary"
          >
            {i + 1} {s.text}
            {s.you && ' (you)'}
          </li>
        ))}
      </ol>
      <p className="text-muted">
        {list === 'check'
          ? `What you check goes to the ${doctor}.`
          : `The ${doctor} sees results the ${manager} has checked.`}
      </p>
    </div>
  );
}

function Row({
  visit: v,
  list,
  now,
  open,
  onToggle,
  children,
}: {
  readonly visit: Waiting;
  readonly list: QueueList;
  readonly now: number;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly children: ReactNode;
}) {
  const id = useId();
  const flags = [...new Set(v.tests.flatMap((t) => (t.flag && t.flag !== 'normal' ? t.flag : [])))];
  const { patient: p } = v;
  const amended = v.tests.filter((t) => t.amends).length;
  return (
    <li
      aria-label={`${p.fullName}, ${v.visitNumber}`}
      className="rounded-lg border border-line bg-surface shadow-sm"
    >
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={onToggle}
        className="flex w-full flex-wrap items-center gap-x-5 gap-y-2 rounded-lg p-5 text-left hover:bg-sunken max-md:p-4"
      >
        <span className="flex min-w-0 flex-1 basis-64 items-center gap-3">
          <ChevronRight
            aria-hidden
            className={`size-5 shrink-0 text-muted ${open ? 'rotate-90' : ''}`}
          />
          <span className="min-w-0">
            <span className="block text-[16px] leading-6 font-semibold break-words">
              {p.fullName}
            </span>
            <span className="block break-words text-muted">
              <span className="font-mono">{p.patientNumber}</span> · {SEX_LABELS[p.sex]},{' '}
              {ageLabel(p.age)}
            </span>
          </span>
        </span>
        <span className="min-w-0 flex-1 basis-56">
          <span className="line-clamp-2 break-words">{v.tests.map((t) => t.name).join(', ')}</span>
          <span className="block text-muted">{countOf(v.tests.length, 'result')}</span>
          {amended > 0 && list !== 'approved' && (
            <span className="text-small mt-1 inline-block rounded-full bg-badge-blue-bg px-2 py-0.5 text-badge-blue-fg">
              {countOf(amended, 'amendment')}
            </span>
          )}
          {isStep(list) && v.unfinished > 0 && (
            <span className="text-small block text-muted">
              {countOf(v.unfinished, 'test')} not entered yet
            </span>
          )}
        </span>
        <span className="flex flex-wrap gap-1">
          {flags.map((f) => (
            <Flag key={f} flag={f} />
          ))}
        </span>
        <span className="text-muted">
          {list === 'approved'
            ? momentOf(v.since)
            : `${list === 'returned' ? 'Sent back' : 'Waiting'} ${waited(v.since, now)}${list === 'returned' ? ' ago' : ''}`}
        </span>
      </button>
      {open && (
        <div id={id} className="flex flex-col gap-4 border-t border-line p-5 max-md:p-4">
          {children}
        </div>
      )}
    </li>
  );
}
