// The history of a visit's results, one test at a time (W-10). REQ-LAB-06, REQ-LAB-07,
// REQ-LAB-10, REQ-LAB-11, REQ-LAB-15. Amending a released one starts here.
import { roleLabel, type LocalRoleNames } from '@labflow/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { ageLabel, SEX_LABELS } from '../../shared/data/patients.js';
import {
  benchKey,
  dateOf,
  momentOf,
  outStep,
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
import { toast } from '../../shared/ui/toast.js';
import { AmendDialog, isAmendable, WithdrawDialog, type Amendable, type Opened } from './amend.js';

const DONE = {
  check: 'Checked',
  approve: 'Approved',
  release: 'Released',
  return: 'Sent back',
  withdraw: 'Withdrawn',
} as const;
/** Where a version got to. An older one was replaced, or sent back. */
function Status({
  version,
  newest,
}: {
  readonly version: ResultVersion;
  readonly newest: boolean;
}) {
  if (outStep(version)) {
    return version.reason === null ? (
      <Badge tone="green">Released</Badge>
    ) : (
      <Badge tone="red">Amended</Badge>
    );
  }
  const last = version.steps.at(-1)?.step;
  if (last === 'withdraw') return <Badge tone="neutral">Withdrawn</Badge>;
  if (last === 'return') return <Badge tone="red">Sent back</Badge>;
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
  amends,
  names,
  onClose,
}: {
  readonly labId: string;
  readonly visitId: string;
  /** This person may amend, and is not on a phone or in a suspended lab. */
  readonly amends: boolean;
  readonly names: LocalRoleNames;
  readonly onClose: () => void;
}) {
  const client = useQueryClient();
  const cleared = useCleared();
  const query = useQuery({ ...visitResultsQuery(labId, visitId), enabled: !cleared });
  const visit = cleared ? undefined : query.data;
  const entered = visit?.tests.filter((t) => t.result !== null) ?? [];
  const [picked, setPicked] = useState<string | null>(null);
  const test =
    entered.find((t) => t.id === picked) ??
    // An amendment that needs someone comes first.
    entered.find((t) => t.amends !== null && t.stage === 'returned') ??
    entered.find((t) => t.amends !== null) ??
    entered[0];
  /** Stays open when a shared computer locks, for what was typed. */
  const [opened, setOpened] = useState<Opened | null>(null);
  const [withdrawing, setWithdrawing] = useState(false);
  const now = entered.filter(isAmendable).find((t) => t.id === opened?.id);
  const changed = () => client.invalidateQueries({ queryKey: benchKey(labId) });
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
          {test ? (
            <Versions labId={labId} test={test}>
              {isAmendable(test) && (
                <Amending
                  test={test}
                  acts={amends}
                  names={names}
                  onAmend={() => {
                    setPicked(test.id);
                    setOpened({ id: test.id, version: test.result.version });
                  }}
                  onWithdraw={() => {
                    setPicked(test.id);
                    setWithdrawing(true);
                  }}
                />
              )}
            </Versions>
          ) : (
            <p>No results yet.</p>
          )}
          {withdrawing && test && isAmendable(test) && (
            <WithdrawDialog
              labId={labId}
              test={test}
              onChanged={changed}
              onDone={async () => {
                await changed();
                setWithdrawing(false);
                toast('Amendment withdrawn. The released result stays.');
              }}
              onClose={() => {
                setWithdrawing(false);
              }}
            />
          )}
        </>
      )}
      {opened && (
        <AmendDialog
          labId={labId}
          opened={opened}
          test={now}
          noApproval={(visit?.doctor ?? null) !== null}
          onChanged={changed}
          onDone={async (stage) => {
            await changed();
            setOpened(null);
            toast(
              stage === 'release'
                ? 'Amendment saved. It waits on the Workbench to be released.'
                : 'Amendment submitted. It waits in Approvals.',
            );
          }}
          onClose={() => {
            setOpened(null);
          }}
        />
      )}
    </Dialog>
  );
}

/** What waits, until when it can be amended, and who can after that (REQ-LAB-11). */
function Amending({
  test: t,
  acts,
  names,
  onAmend,
  onWithdraw,
}: {
  readonly test: Amendable;
  readonly acts: boolean;
  readonly names: LocalRoleNames;
  readonly onAmend: () => void;
  readonly onWithdraw: () => void;
}) {
  const doctor = roleLabel('pathologist', names);
  const { open, until, allowed } = t.amending;
  const late = `only a Lab Admin who is also a ${doctor} can amend`;
  return (
    <>
      {t.amends && (
        <div
          className={`flex flex-col gap-1 rounded-sm px-3 py-2 ${t.stage === 'returned' ? 'bg-badge-amber-bg text-badge-amber-fg' : 'bg-badge-blue-bg text-badge-blue-fg'}`}
        >
          <p className="font-medium">
            {t.stage === 'returned'
              ? 'Amendment sent back'
              : t.stage === 'release'
                ? 'Amendment waiting to be released'
                : t.stage === 'check'
                  ? 'Amendment waiting to be checked'
                  : 'Amendment waiting for approval'}
          </p>
          <p className="line-clamp-4 break-words whitespace-pre-line">
            Until it is released, this result counts: {valueLabel(t.amends.value, t.kind, t.unit)}
          </p>
        </div>
      )}
      <div className="flex flex-col gap-3 rounded-md bg-bg px-4 py-3 text-muted">
        <p>
          {open
            ? `Amendments close on ${dateOf(until)}. After that, ${late}.`
            : `Amendments closed on ${dateOf(until)}. Now ${late}.`}
        </p>
        {open && !allowed && (
          <p>
            You can&apos;t amend results. Ask a {doctor}, a {roleLabel('lab_manager', names)} or a
            Lab Admin.
          </p>
        )}
        {acts && (allowed || t.amends) && (
          <div className="flex flex-wrap gap-2">
            {allowed && (
              <Button variant={t.amends ? 'secondary' : 'primary'} onClick={onAmend}>
                {t.amends ? 'Change amendment' : 'Amend result'}
              </Button>
            )}
            {t.amends && (
              <Button variant="secondary" onClick={onWithdraw}>
                Withdraw amendment
              </Button>
            )}
          </div>
        )}
      </div>
    </>
  );
}

function Versions({
  labId,
  test,
  children,
}: {
  readonly labId: string;
  readonly test: BenchTest;
  readonly children: ReactNode;
}) {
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
  /** The one that counts now. */
  const counts = data.find(outStep) ?? data[0];
  return (
    <>
      {children}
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
              className={`max-w-full break-words whitespace-pre-line ${test.kind === 'number' ? 'font-mono' : ''} ${v === counts ? 'font-medium' : 'text-muted'}`}
            >
              {valueLabel(v.value, test.kind, test.unit)}
            </p>
            {v.reason !== null && (
              <p className="max-w-full break-words whitespace-pre-line">Reason: {v.reason}</p>
            )}
            {v.note !== null && (
              <p className="max-w-full break-words whitespace-pre-line">Note: {v.note}</p>
            )}
            <p className="text-muted">
              {momentOf(v.enteredAt)}
              {v.enteredBy !== null && ` by ${v.enteredBy}`}
              {i > 0 && (v.steps.at(-1)?.step ?? 'check') === 'check' && ', edited before approval'}
            </p>
            {v.steps.map((s) => (
              <div key={s.step} className="max-w-full break-words text-muted">
                <p>
                  {DONE[s.step]} {momentOf(s.at)}
                  {s.by !== null && ` by ${s.by}`}
                  {s.doctor !== null && `. Designated Doctor: ${drName(s.doctor)}`}
                </p>
                {s.comment !== null && (
                  <p className="whitespace-pre-line text-ink">“{s.comment}”</p>
                )}
              </div>
            ))}
          </li>
        ))}
      </ol>
    </>
  );
}
