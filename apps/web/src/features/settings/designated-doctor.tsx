// W-36, the designated Doctor: the lab asks one, and they answer in their own account.
// REQ-LAB-09, REQ-ACC-16, D-33. Nobody here can say yes for them.
import { chooseDesignatedDoctor } from '@labflow/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { membersQuery } from '../../shared/data/members.js';
import { call } from '../../shared/lib/api.js';
import { actionError, withFreshCode } from '../../shared/lib/step-up.js';
import { Button } from '../../shared/ui/button.js';
import { Dialog } from '../../shared/ui/dialog.js';
import { SelectField } from '../../shared/ui/field.js';
import {
  Badge,
  Card,
  ErrorNote,
  InitialsTile,
  QuietNote,
  WarnNote,
} from '../../shared/ui/surface.js';
import { toast } from '../../shared/ui/toast.js';
import { approvalQuery, dayText, type ApprovalSettings } from './data.js';

type Doctor = NonNullable<ApprovalSettings['doctor']>;

function chip({ status, reason, since }: Doctor) {
  if (status === 'asked') return <Badge tone="amber">Not opted in</Badge>;
  if (status === 'opted_in') return <Badge tone="green">Opted in on {dayText(since)}</Badge>;
  return reason === 'withdrew' ? (
    <Badge tone="red">Withdrew on {dayText(since)}</Badge>
  ) : (
    <Badge tone="red">Ended on {dayText(since)}</Badge>
  );
}

/** One line under the name. */
function about({ status, reason, since }: Doctor, role: string, inUse: boolean): string {
  if (status === 'asked') return `Asked on ${dayText(since)}. Waiting for their answer.`;
  if (status === 'opted_in') {
    return inUse ? 'Reports carry their name and signature.' : 'Ready for No separate approval.';
  }
  return reason === 'lost'
    ? `No longer a ${role} in this lab.`
    : `Not your designated ${role} now.`;
}

export function DesignatedDoctor({
  labId,
  saved,
  role,
  readOnly,
  onSaved,
}: {
  readonly labId: string;
  readonly saved: ApprovalSettings;
  /** What the lab calls the Doctor role. */
  readonly role: string;
  readonly readOnly: boolean;
  readonly onSaved: () => Promise<void>;
}) {
  const client = useQueryClient();
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { doctor } = saved;
  const inUse = saved.mode === 'none';
  const stands = doctor !== null && doctor.status !== 'ended';

  const ask = async (membershipId: string, words: string): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const now = await withFreshCode(
        `Asking a ${role} to be responsible for results needs a fresh code.`,
        () => call(chooseDesignatedDoctor, { params: { labId }, body: { membershipId } }),
      );
      client.setQueryData(approvalQuery(labId).queryKey, now);
      setChoosing(false);
      toast(words);
      await onSaved();
    } catch (e) {
      setError(actionError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title={`Designated ${role}`}>
      <p className="text-muted">
        For No separate approval. They answer on their own account, under Responsibilities. You
        can&apos;t opt in for them, and they can withdraw at any time.
      </p>
      {error && !choosing && <ErrorNote>{error}</ErrorNote>}
      {doctor ? (
        <div className="flex flex-wrap items-center gap-3">
          <InitialsTile name={doctor.name} round size="size-11" />
          <div className="min-w-0 flex-1 basis-48">
            <p className="font-medium break-words">{doctor.name}</p>
            <p className="break-words text-muted">
              {role} · {about(doctor, role, inUse)}
            </p>
          </div>
          {chip(doctor)}
        </div>
      ) : (
        <p>Nobody has been asked yet.</p>
      )}
      {stands && !doctor.ready && (
        <WarnNote>
          Their signature, title or registration number is missing.{' '}
          {inUse
            ? "Nothing can be released until it's there."
            : "They can't opt in until it's there."}{' '}
          They add the signature themselves. You add the other two in Staff.
        </WarnNote>
      )}
      {!readOnly &&
        (inUse && stands ? (
          <QuietNote>
            Your lab releases results under this {role}. To choose someone else, first save another
            way to approve results.
          </QuietNote>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            {doctor?.status === 'asked' && (
              <Button
                busy={busy && !choosing}
                disabled={!doctor.canRemind}
                onClick={() => void ask(doctor.membershipId, 'Reminder sent')}
              >
                Send reminder
              </Button>
            )}
            <Button
              variant={doctor?.status === 'asked' ? 'secondary' : 'primary'}
              disabled={busy}
              onClick={() => {
                setError(null);
                setChoosing(true);
              }}
            >
              {stands ? `Choose another ${role}` : `Choose ${role}`}
            </Button>
            {doctor?.status === 'asked' && !doctor.canRemind && (
              <p className="text-subtle">You can send a reminder once every 24 hours.</p>
            )}
          </div>
        ))}
      {choosing && (
        <Choose
          labId={labId}
          role={role}
          now={stands ? doctor : null}
          busy={busy}
          error={error}
          onClose={() => {
            setChoosing(false);
            setError(null);
          }}
          onChoose={(id) => void ask(id, 'Request sent')}
        />
      )}
    </Card>
  );
}

function Choose({
  labId,
  role,
  now,
  busy,
  error,
  onClose,
  onChoose,
}: {
  readonly labId: string;
  readonly role: string;
  /** The one there is. Choosing another ends that. */
  readonly now: Doctor | null;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onClose: () => void;
  readonly onChoose: (membershipId: string) => void;
}) {
  const members = useQuery(membersQuery(labId));
  const [picked, setPicked] = useState('');
  const doctors = members.data?.filter(
    (m) => m.status === 'active' && m.roles.includes('pathologist') && m.id !== now?.membershipId,
  );
  return (
    // No form element: it sits inside the page's own form.
    <Dialog
      title={`Choose your designated ${role}`}
      description={`We email them. Nothing changes until they accept.${now ? ` ${now.name} is no longer asked.` : ''}`}
      onClose={onClose}
    >
      {error && <ErrorNote>{error}</ErrorNote>}
      {!doctors ? (
        members.error ? (
          <>
            <ErrorNote>{actionError(members.error)}</ErrorNote>
            <Button className="self-start" onClick={() => void members.refetch()}>
              Try again
            </Button>
          </>
        ) : (
          <p role="status" className="text-muted">
            Loading…
          </p>
        )
      ) : doctors.length === 0 ? (
        <p>
          {now ? 'Nobody else' : 'Nobody'} in your lab has the {role} role. Give it to someone in
          Staff first.
        </p>
      ) : (
        <SelectField
          label={role}
          value={picked}
          options={[
            { value: '', label: 'Choose' },
            ...doctors.map((m) => ({ value: m.id, label: m.displayName ?? m.fullName })),
          ]}
          onChange={(e) => {
            setPicked(e.target.value);
          }}
        />
      )}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" disabled={busy} onClick={onClose}>
          Cancel
        </Button>
        <Button
          busy={busy}
          disabled={picked === ''}
          onClick={() => {
            onChoose(picked);
          }}
        >
          Send request
        </Button>
      </div>
    </Dialog>
  );
}
