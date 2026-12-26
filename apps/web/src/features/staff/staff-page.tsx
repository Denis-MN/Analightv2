// W-19: the lab's members and invitations. REQ-ACC-02, 06, 08 to 11, 16.
import {
  resendInvitation,
  revokeInvitation,
  roleLabel,
  type LocalRoleNames,
} from '@labflow/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState, type ReactNode } from 'react';
import { call } from '../../shared/lib/api.js';
import { useKept, useTitle, useWide } from '../../shared/lib/hooks.js';
import { actionError, withFreshCode } from '../../shared/lib/step-up.js';
import { Button, LinkButton } from '../../shared/ui/button.js';
import { Badge, Card, ErrorNote, textLink } from '../../shared/ui/surface.js';
import { toast } from '../../shared/ui/toast.js';
import {
  expiryText,
  invitationsQuery,
  membersQuery,
  staffKey,
  type ActiveLab,
  type Invitation,
  type Member,
} from './data.js';
import { InviteDialog } from './invite-dialog.js';
import { ManageMember } from './manage-member.js';
import { RoleChips } from './roles.js';

const count = (n: number, one: string): string => `${String(n)} ${n === 1 ? one : `${one}s`}`;

export type StaffFilter = 'without_two_step' | 'lab_manager';

export function StaffPage({
  active,
  only,
}: {
  readonly active: ActiveLab;
  /** Only some members: no two-step sign in yet (W-26), or Lab Manager (W-37). */
  readonly only: StaffFilter | null;
}) {
  useTitle('Staff');
  const { lab, permissions } = active;
  const client = useQueryClient();
  const wide = useWide();
  const membersNow = useQuery(membersQuery(lab.id));
  const invitationsNow = useQuery(invitationsQuery(lab.id));
  const members = useKept(membersNow.data);
  const invitations = useKept(invitationsNow.data);
  const [managing, setManaging] = useState<string | null>(null);
  const [inviting, setInviting] = useState(false);

  const canChange = wide && lab.status !== 'suspended';
  const canManage = canChange && permissions.includes('members.manage');
  const canInvite = canChange && permissions.includes('members.invite');
  const refresh = () => client.invalidateQueries({ queryKey: staffKey(lab.id) });

  if (!members || !invitations) {
    const error = membersNow.error ?? invitationsNow.error;
    return (
      <>
        <h1 className="text-h1">Staff</h1>
        {error ? (
          <>
            <ErrorNote>{actionError(error)}</ErrorNote>
            <div>
              <Button onClick={() => void refresh()}>Try again</Button>
            </div>
          </>
        ) : (
          <p role="status" className="text-muted">
            Loading staff…
          </p>
        )}
      </>
    );
  }

  const pending = invitations.filter((i) => i.status === 'pending').length;
  const names = active.roleNames;
  const shown = members.filter((m) =>
    only === 'without_two_step'
      ? m.status === 'active' && !m.mfaEnabled
      : only === null || m.roles.includes(only),
  );
  const selected = members.find((m) => m.id === managing);
  const invite = canInvite && (
    <Button
      onClick={() => {
        setInviting(true);
      }}
    >
      Invite people
    </Button>
  );
  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-h1">Staff</h1>
          <p className="text-muted">
            {count(members.length, 'member')} · {count(pending, 'invitation')}
          </p>
        </div>
        {invite}
      </div>
      <Card title="Members">
        {only && (
          <p className="text-muted">
            {only === 'lab_manager'
              ? `Only people who hold ${roleLabel(only, names)}.`
              : 'Only people without two-step sign in.'}{' '}
            <Link to="/l/$labSlug/staff" params={{ labSlug: lab.slug }} className={textLink}>
              Show everyone
            </Link>
          </p>
        )}
        <Table head={['Name', 'Email', 'Roles', 'Status', ...(canManage ? [''] : [])]}>
          {shown.map((m) => (
            <MemberRow
              key={m.id}
              member={m}
              names={names}
              onManage={
                canManage
                  ? () => {
                      setManaging(m.id);
                    }
                  : null
              }
            />
          ))}
        </Table>
        {members.length === 1 && invitations.length === 0 && (
          <div className="flex flex-col items-start gap-3">
            <p className="text-muted">No one else here yet. Invite your team.</p>
            {canInvite && (
              <Button
                onClick={() => {
                  setInviting(true);
                }}
              >
                Invite
              </Button>
            )}
          </div>
        )}
      </Card>
      {invitations.length > 0 && (
        <Card title="Invitations">
          <Table head={['Email', 'Roles', 'Status', 'Expiry', ...(canInvite ? [''] : [])]}>
            {invitations.map((i) => (
              <InvitationRow
                key={i.id}
                labId={lab.id}
                invitation={i}
                names={names}
                canInvite={canInvite}
                onChanged={refresh}
              />
            ))}
          </Table>
        </Card>
      )}
      {selected && (
        <ManageMember
          active={active}
          member={selected}
          members={members}
          onChanged={refresh}
          onClose={() => {
            setManaging(null);
          }}
        />
      )}
      {inviting && (
        <InviteDialog
          active={active}
          onSent={refresh}
          onClose={() => {
            setInviting(false);
          }}
        />
      )}
    </>
  );
}

const CELL = 'px-3 py-2 first:pl-0 last:pr-0';

function Table({
  head,
  children,
}: {
  readonly head: readonly string[];
  readonly children: ReactNode;
}) {
  return (
    <div className="relative overflow-x-auto">
      <table className="w-full min-w-[560px] border-collapse text-left">
        <thead>
          <tr className="border-b border-line">
            {head.map((name) => (
              <th key={name} scope="col" className={`text-small text-subtle ${CELL}`}>
                {name || <span className="sr-only">Actions</span>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

const ROW = 'h-10 border-b border-line last:border-0';

function MemberRow({
  member,
  names,
  onManage,
}: {
  readonly member: Member;
  readonly names: LocalRoleNames;
  readonly onManage: (() => void) | null;
}) {
  return (
    <tr className={ROW}>
      <td className={`font-semibold ${CELL}`}>
        {member.fullName}
        {member.isYou && <span className="font-normal text-muted"> (you)</span>}
      </td>
      <td className={`break-all ${CELL}`}>{member.email}</td>
      <td className={CELL}>
        <RoleChips roles={member.roles} names={names} />
      </td>
      <td className={CELL}>
        {member.status === 'active' ? (
          <Badge tone="green">Active</Badge>
        ) : (
          <Badge tone="amber">Suspended</Badge>
        )}
      </td>
      {onManage && (
        <td className={`text-right ${CELL}`}>
          <LinkButton aria-label={`Manage ${member.fullName}`} onClick={onManage}>
            Manage
          </LinkButton>
        </td>
      )}
    </tr>
  );
}

const INVITE_STATUS = {
  pending: { tone: 'blue', label: 'Pending' },
  expired: { tone: 'amber', label: 'Expired' },
  accepted: { tone: 'neutral', label: 'Accepted' },
  revoked: { tone: 'neutral', label: 'Revoked' },
} as const;

function InvitationRow({
  labId,
  invitation,
  names,
  canInvite,
  onChanged,
}: {
  readonly labId: string;
  readonly invitation: Invitation;
  readonly names: LocalRoleNames;
  readonly canInvite: boolean;
  readonly onChanged: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [now] = useState(() => Date.now());
  const { id: invitationId, email, status } = invitation;
  const params = { labId, invitationId };
  const run = async (action: () => Promise<unknown>, done: string): Promise<void> => {
    setBusy(true);
    try {
      await action();
      toast(done);
    } catch (e) {
      const text = actionError(e);
      if (text) toast(text);
    }
    // Also after an error: it may have been used or cancelled meanwhile.
    await onChanged();
    setBusy(false);
  };
  return (
    <tr className={ROW}>
      <td className={`break-all ${CELL}`}>{email}</td>
      <td className={CELL}>
        <RoleChips roles={invitation.roles} names={names} />
      </td>
      <td className={CELL}>
        <Badge tone={INVITE_STATUS[status].tone}>{INVITE_STATUS[status].label}</Badge>
      </td>
      <td className={`text-muted ${CELL}`}>{expiryText(invitation, now)}</td>
      {canInvite && (
        <td className={CELL}>
          {(status === 'pending' || status === 'expired') && (
            <span className="flex justify-end gap-4">
              <LinkButton
                aria-label={`Resend the invite to ${email}`}
                disabled={busy}
                onClick={() =>
                  void run(
                    () =>
                      withFreshCode(
                        'Sending an invite again needs a fresh code from your authenticator app.',
                        () => call(resendInvitation, { params }),
                      ),
                    'New invite sent. The old link no longer works.',
                  )
                }
              >
                Resend
              </LinkButton>
              {status === 'pending' && (
                <LinkButton
                  danger
                  aria-label={`Revoke the invite to ${email}`}
                  disabled={busy}
                  onClick={() =>
                    void run(
                      () => call(revokeInvitation, { params }),
                      'Invite cancelled. Its link no longer works.',
                    )
                  }
                >
                  Revoke
                </LinkButton>
              )}
            </span>
          )}
        </td>
      )}
    </tr>
  );
}
