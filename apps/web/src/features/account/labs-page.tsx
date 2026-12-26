// A-01 My labs, and leaving one. REQ-ACC-10, ACC-19, ACC-24.
import { leaveLab } from '@labflow/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useId, useState } from 'react';
import { call, isApiError } from '../../shared/lib/api.js';
import { ADDON_LABELS, dayOf, roleNames } from '../../shared/lib/labels.js';
import { myLabsQuery, type MyLab } from '../../shared/lib/session.js';
import { actionError, withFreshCode } from '../../shared/lib/step-up.js';
import { Button } from '../../shared/ui/button.js';
import { Dialog } from '../../shared/ui/dialog.js';
import { Checkbox } from '../../shared/ui/field.js';
import { Badge, Card, ErrorNote, InitialsTile, WarnNote } from '../../shared/ui/surface.js';
import { toast } from '../../shared/ui/toast.js';
import { addonsQuery, dayText, useAccount } from './data.js';

export function AccountLabs() {
  const { labs } = useAccount();
  const client = useQueryClient();
  const navigate = useNavigate();
  const [leaving, setLeaving] = useState<MyLab | null>(null);

  const left = async (lab: MyLab): Promise<void> => {
    setLeaving(null);
    toast(`You left ${lab.name}`);
    client.removeQueries({ queryKey: ['lab', lab.id] });
    await client.invalidateQueries({ queryKey: myLabsQuery.queryKey });
    await navigate({ to: '/labs' });
  };
  return (
    <Card title="Labs you belong to">
      <p className="text-muted">
        Leaving removes your access. Your name stays on the work you did there.
      </p>
      {labs.length === 0 ? (
        <p>You're not in a lab now.</p>
      ) : (
        <ul className="flex flex-col">
          {labs.map((lab) => (
            <LabRow
              key={lab.id}
              lab={lab}
              onLeave={() => {
                setLeaving(lab);
              }}
            />
          ))}
        </ul>
      )}
      {leaving && (
        <LeaveDialog
          lab={leaving}
          onLeft={() => void left(leaving)}
          onClose={() => {
            setLeaving(null);
          }}
        />
      )}
    </Card>
  );
}

function LabRow({ lab, onLeave }: { readonly lab: MyLab; readonly onLeave: () => void }) {
  const why = useId();
  const suspended = lab.status === 'suspended';
  const blocked = suspended || lab.onlyLabAdmin;
  return (
    <li className="flex flex-col gap-3 border-t border-line py-4">
      <div className="flex flex-wrap items-center gap-3">
        <InitialsTile name={lab.name} />
        <div className="min-w-0 flex-1">
          <p className="font-medium break-words">{lab.name}</p>
          <p className="flex flex-wrap items-center gap-2 text-muted">
            {roleNames(lab.roles, lab.roleNames)} · Joined {dayText(lab.joinedAt)}
            {suspended && <Badge tone="red">Suspended</Badge>}
          </p>
        </div>
        <Button
          variant="dangerOutline"
          disabled={blocked}
          aria-label={`Leave ${lab.name}`}
          aria-describedby={blocked ? why : undefined}
          onClick={onLeave}
        >
          Leave lab
        </Button>
      </div>
      {!suspended && <ExtraPermissions labId={lab.id} />}
      {suspended ? (
        <p id={why} className="text-subtle">
          This lab is suspended and read only, so you can't leave it now.
        </p>
      ) : (
        lab.onlyLabAdmin && (
          <p id={why} className="rounded-sm bg-badge-red-bg px-3 py-2 text-badge-red-fg">
            You're the only Lab Admin of {lab.name}. Make someone else Lab Admin in Staff before you
            leave. A lab always needs one.
          </p>
        )
      )}
    </li>
  );
}

/** What this lab gave them on top of their roles, who did, and why (REQ-ACC-24). */
function ExtraPermissions({ labId }: { readonly labId: string }) {
  const given = useQuery(addonsQuery(labId)).data ?? [];
  if (given.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      <h3 className="font-medium">Extra permissions</h3>
      <ul className="flex flex-col gap-2">
        {given.map((a) => (
          <li key={a.id} className={a.state === 'active' ? undefined : 'text-muted'}>
            {ADDON_LABELS[a.permission]}
            {a.state === 'active'
              ? a.endsOn && ` until ${dayOf(a.endsOn)}`
              : `, ${a.state === 'ended' ? 'ended' : 'taken away'}${a.endedAt ? ` ${dayText(a.endedAt)}` : ''}`}
            <span className="block break-words text-subtle">
              Given {dayText(a.grantedAt)}
              {a.grantedBy && ` by ${a.grantedBy}`}: {a.reason}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function LeaveDialog({
  lab,
  onLeft,
  onClose,
}: {
  readonly lab: MyLab;
  readonly onLeft: () => void;
  readonly onClose: () => void;
}) {
  const [lastApprover, setLastApprover] = useState(false);
  const [understood, setUnderstood] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const leave = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await withFreshCode(
        'Leaving a lab you run needs a fresh code. Every Lab Admin there gets an email.',
        () =>
          call(leaveLab, {
            params: { labId: lab.id },
            body: lastApprover ? { confirmLastApprover: true } : {},
          }),
      );
      onLeft();
    } catch (e) {
      if (isApiError(e, 'LAST_APPROVER')) setLastApprover(true);
      else setError(actionError(e));
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={`Leave ${lab.name}?`}
      description="You'll lose access straight away. To come back, a Lab Admin there has to invite you again. Reports you signed stay as they are."
      onClose={onClose}
    >
      {error && <ErrorNote>{error}</ErrorNote>}
      {lastApprover && (
        <div role="alert" className="flex flex-col gap-3">
          <WarnNote>
            You're the last person who can approve results there. Its reports can't be released
            until a Lab Admin gives someone else that role.
          </WarnNote>
          <Checkbox
            label="I understand. Leave anyway."
            checked={understood}
            onChange={(e) => {
              setUnderstood(e.target.checked);
            }}
          />
        </div>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="danger"
          busy={busy}
          disabled={lastApprover && !understood}
          onClick={() => void leave()}
        >
          Leave lab
        </Button>
      </div>
    </Dialog>
  );
}
