// One visit of the queue, opened: its results, and the step they wait for (W-09).
// REQ-LAB-07, REQ-LAB-08, REQ-ACC-16.
import { approveResults, isCritical, roleLabel, type LocalRoleNames } from '@labflow/contracts';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Ellipsis } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { useState, type ReactNode } from 'react';
import {
  clockOf,
  countOf,
  limitsLabel,
  momentOf,
  valueLabel,
  visitResultsQuery,
  type BenchTest,
  type Queue,
  type QueueList,
  type ResultVersion,
  type Waiting,
} from '../../shared/data/results.js';
import { call, isApiError } from '../../shared/lib/api.js';
import { useCleared } from '../../shared/lib/hooks.js';
import { dayOf } from '../../shared/lib/labels.js';
import { actionError, withFreshCode } from '../../shared/lib/step-up.js';
import { Button, LinkButton } from '../../shared/ui/button.js';
import { Flag } from '../../shared/ui/flag.js';
import { usePortal } from '../../shared/ui/portal.js';
import { ErrorNote, QuietNote, textLink, WarnNote } from '../../shared/ui/surface.js';

export type Entered = BenchTest & { readonly result: ResultVersion };
/** The results of a visit that are in this list now. */
export const inList = (tests: readonly BenchTest[], list: QueueList): Entered[] =>
  tests.filter(
    (t): t is Entered => t.result !== null && t.stage === (list === 'approved' ? 'released' : list),
  );

/** Nothing abnormal is ever behind "Show all". */
const FEW = 4;
const rank = ({ result: { flag } }: Entered): number =>
  isCritical(flag) ? 0 : flag === 'low' || flag === 'high' ? 1 : 2;

const month = new Intl.DateTimeFormat('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' }); // prettier-ignore
const CELL = 'px-3 py-3 align-top first:pl-0 last:pr-0';

export function VisitPanel({
  labId,
  row,
  list,
  queue: { mode, canSign },
  names,
  acts,
  problem,
  onProblem,
  onChanged,
  onDone,
  onSendBack,
}: {
  readonly labId: string;
  readonly row: Waiting;
  readonly list: QueueList;
  readonly queue: Queue;
  readonly names: LocalRoleNames;
  /** Not on a phone, and not in a suspended lab. */
  readonly acts: boolean;
  readonly problem: string | null;
  readonly onProblem: (text: string | null) => void;
  /** What is on the screen is out of date. */
  readonly onChanged: () => Promise<void>;
  readonly onDone: (words: string) => Promise<void>;
  readonly onSendBack: (picked: readonly string[]) => void;
}) {
  const cleared = useCleared();
  const query = useQuery({
    ...visitResultsQuery(labId, row.visitId),
    enabled: !cleared,
    // Fresh each time it is opened, and then it stays: every load is a recorded look.
    staleTime: Infinity,
    refetchOnMount: 'always',
  });
  const [all, setAll] = useState(false);
  /** The versions this person saw first. A newer one says so on its row. */
  const [first, setFirst] = useState<ReadonlyMap<string, number> | null>(null);
  const [busy, setBusy] = useState(false);
  // What was loaded before isn't shown while a newer one is on its way.
  if (!query.data || cleared || (query.isFetching && !busy)) {
    return query.error && !cleared && !query.isFetching ? (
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
    );
  }
  const visit = query.data;
  if (first === null) {
    setFirst(new Map(visit.tests.flatMap((t) => (t.result ? [[t.id, t.result.version]] : []))));
  }
  const listed = new Set(row.tests.map((t) => t.id));
  const tests = inList(visit.tests, list)
    .filter((t) => listed.has(t.id))
    .sort((a, b) => rank(a) - rank(b));
  const few = Math.max(FEW, tests.filter((t) => rank(t) < 2).length);
  const shown = all ? tests : tests.slice(0, few);

  const step = list === 'check' || list === 'approve' ? list : null;
  const doctor = roleLabel('pathologist', names);
  const manager = roleLabel('lab_manager', names);
  const needsOther = new Set(row.tests.filter((t) => t.needsOther).map((t) => t.id));
  const mine = tests.filter((t) => !needsOther.has(t.id));
  const others = tests.length - mine.length;
  const signs = step === 'check' || canSign;
  const whole = others === 0 && row.unfinished === 0;

  const decide = async (picked: readonly Entered[]): Promise<void> => {
    if (step === null || busy) return;
    setBusy(true);
    onProblem(null);
    try {
      await withFreshCode(
        `${step === 'check' ? 'Checking' : 'Approving'} results needs a fresh code from your authenticator app.`,
        () =>
          call(approveResults, {
            params: { labId, visitId: row.visitId },
            // The versions on the screen, so nobody approves a value they have not seen.
            body: { step, tests: picked.map((t) => ({ id: t.id, version: t.result.version })) },
          }),
      );
      const ids = new Set(picked.map((t) => t.id));
      const left = visit.tests.filter((t) => t.stage !== 'released' && !ids.has(t.id)).length;
      await onDone(
        step === 'check'
          ? `Checked. ${countOf(picked.length, 'result')} sent to the ${doctor}.`
          : left > 0
            ? `Approved. ${countOf(left, 'test')} still to come.`
            : 'Approved. Results released.',
      );
    } catch (e) {
      const changed = isApiError(e, 'VERSION_CONFLICT', 'RESULT_STEP_CONFLICT', 'NOT_FOUND');
      onProblem(
        isApiError(e, 'VERSION_CONFLICT')
          ? 'A result changed after you opened this visit. Nothing was approved. Look at the new values first.'
          : changed
            ? 'Someone else already dealt with one of these results. Nothing was changed. Look at what is left.'
            : actionError(e),
      );
      if (changed) await onChanged();
    } finally {
      setBusy(false);
    }
  };

  const enteredBy = [...new Set(tests.flatMap((t) => t.result.enteredBy ?? []))];
  const last = tests.map((t) => t.result.enteredAt).sort().at(-1); // prettier-ignore
  const stepsOf = (kind: ResultVersion['steps'][number]['step']) => {
    const found = tests.flatMap((t) => t.result.steps.filter((s) => s.step === kind));
    const by = [...new Set(found.flatMap((s) => s.by ?? []))].join(', ');
    const at = found.map((s) => s.at).sort().at(-1); // prettier-ignore
    return at === undefined ? null : `${momentOf(at)}${by === '' ? '' : ` by ${by}`}`;
  };
  const checked = stepsOf('check');
  const approved = stepsOf('approve');
  const notes = tests.filter((t) => t.result.note !== null);
  return (
    <>
      <div className="flex flex-col gap-1 break-words text-muted">
        <p>
          <span className="font-mono">{visit.visitNumber}</span> · Referred by{' '}
          {visit.requestedBy ?? 'Self'} · {[...new Set(tests.map((t) => t.specimen))].join(', ')} ·
          Collected {dayOf(visit.collected.date)} {visit.collected.time}
        </p>
        {last !== undefined && (
          <p>
            Entered {momentOf(last)}
            {enteredBy.length > 0 && ` by ${enteredBy.join(', ')}`}
          </p>
        )}
        {checked && (
          <p className="text-badge-green-fg">
            Checked {checked}, {manager}
          </p>
        )}
        {approved && <p className="text-badge-green-fg">Approved {approved}</p>}
        {shown.length < tests.length && (
          <p>
            Showing {shown.length} of {countOf(tests.length, 'result')}, abnormal first
          </p>
        )}
      </div>
      <div className="relative overflow-x-auto">
        <table className="w-full min-w-[720px] border-collapse text-left">
          <thead>
            <tr className="border-b border-line">
              {['Test', 'Result', 'Flag', 'Reference', 'Before', 'Entered by'].map((h) => (
                <th key={h} scope="col" className={`text-small text-subtle ${CELL}`}>
                  {h}
                </th>
              ))}
              {step && acts && (
                <th scope="col" className={CELL}>
                  <span className="sr-only">More</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {shown.map((t) => (
              <ResultRow
                key={t.id}
                test={t}
                changed={t.result.version > (first?.get(t.id) ?? t.result.version)}
                menu={
                  step && acts ? (
                    <RowMenu
                      name={t.name}
                      approve={
                        needsOther.has(t.id) || !signs || busy
                          ? null
                          : step === 'check'
                            ? 'Mark as checked'
                            : 'Approve this result'
                      }
                      onApprove={() => void decide([t])}
                      onSendBack={() => {
                        onSendBack([t.id]);
                      }}
                    />
                  ) : null
                }
              />
            ))}
          </tbody>
        </table>
      </div>
      {tests.length > few && (
        <LinkButton
          className="self-start"
          onClick={() => {
            setAll(!all);
          }}
        >
          {all ? 'Show fewer' : `Show all ${String(tests.length)} results`}
        </LinkButton>
      )}
      {notes.length > 0 && (
        <div className="flex flex-col gap-1 rounded-sm bg-sunken px-3 py-2 break-words">
          <p className="font-medium">Notes for the report</p>
          {notes.map((t) => (
            <p key={t.id} className="whitespace-pre-line">
              {t.name}: {t.result.note}
            </p>
          ))}
        </div>
      )}
      {step && row.unfinished > 0 && (
        <QuietNote>
          {countOf(row.unfinished, 'test')} not entered yet. You can{' '}
          {step === 'check' ? 'check' : 'approve'} the others now.
        </QuietNote>
      )}
      {step && others > 0 && (
        <WarnNote>
          {step === 'approve' && mode === 'two_step' ? 'You entered or checked' : 'You entered'}{' '}
          {mine.length === 0
            ? tests.length === 1
              ? 'this'
              : 'these'
            : `${String(others)} of these`}
          . {step === 'check' ? `Another ${manager}` : `Another ${doctor}`} must{' '}
          {step === 'check' ? 'check' : 'approve'} {others === 1 ? 'it' : 'them'}.
        </WarnNote>
      )}
      {problem !== null && <ErrorNote>{problem}</ErrorNote>}
      {step && acts && tests.length > 0 && (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {!signs && (
            <p id="needs-signature" className="mr-auto">
              <Link to="/account/signatures" className={textLink}>
                Add your signature, title and registration number first
              </Link>
            </p>
          )}
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => {
              onSendBack(tests.length === 1 ? tests.map((t) => t.id) : []);
            }}
          >
            Send back for correction
          </Button>
          {mine.length > 0 && (
            <Button
              busy={busy}
              disabled={!signs}
              aria-describedby={signs ? undefined : 'needs-signature'}
              onClick={() => void decide(mine)}
            >
              {step === 'check'
                ? whole
                  ? `Mark visit checked (${countOf(mine.length, 'result')})`
                  : `Mark ${countOf(mine.length, 'result')} checked`
                : whole
                  ? `Approve visit (${countOf(mine.length, 'result')})`
                  : `Approve ${countOf(mine.length, 'result')}`}
            </Button>
          )}
        </div>
      )}
    </>
  );
}

function ResultRow({
  test: { result, amends, previous, ...t },
  changed,
  menu,
}: {
  readonly test: Entered;
  /** Since this person opened the visit. */
  readonly changed: boolean;
  readonly menu: ReactNode;
}) {
  const sent = result.steps.findLast((s) => s.step === 'return');
  return (
    <tr className="border-b border-line last:border-0">
      <th scope="row" className={`max-w-[220px] font-medium break-words ${CELL}`}>
        {t.name}
        {t.package !== null && <span className="block font-normal text-muted">{t.package}</span>}
      </th>
      <td
        className={`max-w-[320px] break-words whitespace-pre-line ${t.kind === 'number' ? 'font-mono' : ''} ${CELL}`}
      >
        {valueLabel(result.value, t.kind, t.unit)}
        {result.reason !== null && (
          <span className="mt-2 block rounded-sm bg-badge-blue-bg px-3 py-2 font-sans text-badge-blue-fg">
            {amends
              ? `Amendment. Released as ${valueLabel(amends.value, t.kind, t.unit)}.`
              : 'Amended.'}
            {'\n'}Reason: {result.reason}
          </span>
        )}
        {changed && (
          <span
            role="status"
            className="mt-2 block rounded-sm bg-badge-amber-bg px-3 py-2 font-sans text-badge-amber-fg"
          >
            Changed{result.enteredBy !== null && ` by ${result.enteredBy}`} at{' '}
            {clockOf(result.enteredAt)}. Check the new value.
          </span>
        )}
        {sent && (
          <span className="mt-2 block rounded-sm bg-badge-amber-bg px-3 py-2 font-sans text-badge-amber-fg">
            “{sent.comment}”{'\n'}Sent back{sent.by !== null && ` by ${sent.by}`},{' '}
            {momentOf(sent.at)}
          </span>
        )}
      </td>
      <td className={`whitespace-nowrap ${CELL}`}>
        {result.flag ? <Flag flag={result.flag} /> : <span className="text-subtle">–</span>}
      </td>
      <td className={CELL}>
        {result.range ? (
          `${limitsLabel(result.range)}${t.unit === null ? '' : ` ${t.unit}`}`
        ) : (
          <span className="text-subtle">–</span>
        )}
      </td>
      <td className={`max-w-[200px] ${CELL}`}>
        {previous ? (
          <span className="line-clamp-4 break-words">
            <span className={t.kind === 'number' ? 'font-mono' : ''}>
              {valueLabel(previous.value, t.kind, previous.unit)}
            </span>
            , {month.format(Date.parse(previous.collectedOn))}
          </span>
        ) : (
          <span className="text-subtle">–</span>
        )}
      </td>
      <td className={`break-words ${CELL}`}>{result.enteredBy ?? '–'}</td>
      {menu !== null && <td className={CELL}>{menu}</td>}
    </tr>
  );
}

const ITEM = 'cursor-default rounded-sm px-3 py-2 outline-none data-highlighted:bg-sunken';
function RowMenu({
  name,
  approve,
  onApprove,
  onSendBack,
}: {
  readonly name: string;
  /** null: this person can't do that step for this one. */
  readonly approve: string | null;
  readonly onApprove: () => void;
  readonly onSendBack: () => void;
}) {
  const portal = usePortal();
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger
        aria-label={`More for ${name}`}
        className="-my-2 grid size-9 place-items-center rounded-sm text-muted hover:bg-sunken pointer-coarse:size-11"
      >
        <Ellipsis aria-hidden className="size-5" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal container={portal}>
        <DropdownMenu.Content
          align="end"
          sideOffset={6}
          // Each opens a dialog, which takes the focus.
          onCloseAutoFocus={(e) => {
            e.preventDefault();
          }}
          className="z-20 w-[240px] rounded-lg border border-line bg-surface p-2 shadow-md"
        >
          {approve !== null && (
            <DropdownMenu.Item className={ITEM} onSelect={onApprove}>
              {approve}
            </DropdownMenu.Item>
          )}
          <DropdownMenu.Item className={ITEM} onSelect={onSendBack}>
            Send back for correction
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
