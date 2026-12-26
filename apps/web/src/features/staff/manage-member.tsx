// W-19: the side sheet for one member. A Lab Admin changes what belongs to the
// lab, never the person's name, email, password or two-step sign in (SEC-B-01).
import {
  reactivateMember,
  removeMember,
  sendMemberPasswordReset,
  setMemberRoles,
  signOutMember,
  suspendMember,
  updateMember,
  roleLabel,
  type LocalRoleNames,
  type RoleKey,
} from '@labflow/contracts';
import { LockKeyhole } from 'lucide-react';
import { useState, type SyntheticEvent } from 'react';
import { call, isApiError } from '../../shared/lib/api.js';
import { actionError, withFreshCode } from '../../shared/lib/step-up.js';
import { Button, LinkButton } from '../../shared/ui/button.js';
import { ConfirmDialog, Dialog } from '../../shared/ui/dialog.js';
import { Field } from '../../shared/ui/field.js';
import { ErrorNote } from '../../shared/ui/surface.js';
import { toast } from '../../shared/ui/toast.js';
import { isLastAdmin, type ActiveLab, type Member } from './data.js';
import { mixProblem, RoleCards, RoleChips } from './roles.js';

/** Only for a Lab Admin: the API asks for no code for anyone else (SEC-C-66). */
const ADMIN_CODE =
  'Taking access away from a Lab Admin needs a fresh code. Every Lab Admin gets an email.';
const LAST_ADMIN = 'Add another Lab Admin first. A lab always needs one.';

interface Question {
  readonly title: string;
  readonly text: string;
  readonly confirm: string;
  readonly danger: boolean;
  readonly go: () => Promise<void>;
}

export function ManageMember({
  active,
  member,
  members,
  onChanged,
  onClose,
}: {
  readonly active: ActiveLab;
  readonly member: Member;
  readonly members: readonly Member[];
  readonly onChanged: () => Promise<void>;
  readonly onClose: () => void;
}) {
  const [editingRoles, setEditingRoles] = useState(false);
  const [question, setQuestion] = useState<Question | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { fullName: name } = member;
  const params = { labId: active.lab.id, membershipId: member.id };

  /**
   * Runs one change. Losing the last person who can approve results needs a
   * yes first (W-19), so then it asks and runs again with that yes.
   */
  const run = async (
    change: (confirmed: { confirmLastApprover?: true }) => Promise<unknown>,
    done: string,
    after?: () => void,
  ): Promise<void> => {
    const attempt = async (confirmed: { confirmLastApprover?: true }): Promise<void> => {
      setBusy(true);
      setError(null);
      try {
        await change(confirmed);
        setQuestion(null);
        toast(done);
        after?.();
        await onChanged();
      } catch (e) {
        if (isApiError(e, 'LAST_APPROVER')) {
          setQuestion({
            title: 'No one left to approve results',
            text: `Reports can't be released without a ${roleLabel('pathologist', active.roleNames)}. ${name} is the last person in this lab who can approve results.`,
            confirm: 'Continue anyway',
            danger: true,
            go: () => attempt({ confirmLastApprover: true }),
          });
        } else {
          setQuestion(null);
          setError(actionError(e));
        }
      } finally {
        setBusy(false);
      }
    };
    await attempt({});
  };

  const saveRoles = (roles: RoleKey[]): void => {
    const newAdmin = roles.includes('lab_admin') && !member.roles.includes('lab_admin');
    void run(
      (confirmed) =>
        withFreshCode(
          newAdmin
            ? 'Giving someone the Lab Admin role needs a fresh code from your authenticator app.'
            : "Changing someone's roles needs a fresh code from your authenticator app.",
          () => call(setMemberRoles, { params, body: { roles, ...confirmed } }),
        ),
      `Roles saved for ${name}`,
      () => {
        setEditingRoles(false);
      },
    );
  };

  const lastAdmin = isLastAdmin(member, members);
  const ask = question && (
    <ConfirmDialog
      title={question.title}
      text={question.text}
      confirm={question.confirm}
      danger={question.danger}
      busy={busy}
      onConfirm={() => void question.go()}
      onCancel={() => {
        setQuestion(null);
      }}
    />
  );

  if (editingRoles) {
    return (
      <Dialog
        title={`Roles for ${name}`}
        description="They can do everything the ticked roles allow."
        place="side"
        onClose={() => {
          setError(null);
          setEditingRoles(false);
        }}
      >
        {error && <ErrorNote>{error}</ErrorNote>}
        <EditRoles
          member={member}
          names={active.roleNames}
          grantable={active.grantableRoles}
          busy={busy}
          onSave={saveRoles}
          onCancel={() => {
            setError(null);
            setEditingRoles(false);
          }}
        />
        {ask}
      </Dialog>
    );
  }

  return (
    <Dialog title={name} place="side" onClose={onClose}>
      {error && <ErrorNote>{error}</ErrorNote>}
      <div className="flex flex-col gap-3">
        <Locked label="Name" value={name} why={`Only ${name} can change this.`} />
        <Locked label="Email" value={member.email} why={`Only ${name} can change this.`} />
        <Locked
          label="Two-step sign in"
          value={member.mfaEnabled ? 'On' : 'Off'}
          why="Reset only via platform support."
        />
      </div>
      <section className="flex flex-col items-start gap-2 border-t border-line pt-5">
        <h3 className="text-h3">Roles</h3>
        <RoleChips roles={member.roles} names={active.roleNames} />
        {member.isYou ? (
          <p className="text-subtle">
            You can't change your own roles or access. Another Lab Admin can.
          </p>
        ) : (
          active.permissions.includes('roles.manage') && (
            <LinkButton
              onClick={() => {
                setError(null);
                setEditingRoles(true);
              }}
            >
              Change roles
            </LinkButton>
          )
        )}
      </section>
      <ReportDetails
        key={member.version}
        labId={active.lab.id}
        member={member}
        onSaved={onChanged}
      />
      <section className="flex flex-col items-start gap-3 border-t border-line pt-5">
        <h3 className="text-h3">Access</h3>
        <LinkButton
          disabled={busy}
          onClick={() =>
            void run(() => call(sendMemberPasswordReset, { params }), `Reset link sent to ${name}`)
          }
        >
          Send password reset email
        </LinkButton>
        {!member.isYou && (
          <>
            <LinkButton
              disabled={busy}
              onClick={() =>
                void run(
                  () => call(signOutMember, { params }),
                  `${name} is signed out of ${active.lab.name}`,
                )
              }
            >
              Sign out of this lab
            </LinkButton>
            {member.status === 'suspended' ? (
              <LinkButton
                disabled={busy}
                onClick={() =>
                  void run(() => call(reactivateMember, { params }), `${name} is active again`)
                }
              >
                Reactivate
              </LinkButton>
            ) : (
              <LinkButton
                danger
                disabled={busy || lastAdmin}
                onClick={() => {
                  setQuestion({
                    title: `Suspend ${name}?`,
                    text: 'They lose access to this lab at once. You can reactivate them later. Other labs are not affected.',
                    confirm: 'Suspend',
                    danger: true,
                    go: () =>
                      run(
                        (confirmed) =>
                          withFreshCode(ADMIN_CODE, () =>
                            call(suspendMember, { params, body: confirmed }),
                          ),
                        `${name} is suspended`,
                      ),
                  });
                }}
              >
                Suspend
              </LinkButton>
            )}
            <LinkButton
              danger
              disabled={busy || lastAdmin}
              onClick={() => {
                setQuestion({
                  title: `Remove ${name} from ${active.lab.name}?`,
                  text: 'They lose access at once, and need a new invite to come back. Their name stays on past records.',
                  confirm: 'Remove',
                  danger: true,
                  go: () =>
                    run(
                      (confirmed) =>
                        withFreshCode(ADMIN_CODE, () =>
                          call(removeMember, { params, body: confirmed }),
                        ),
                      `${name} is no longer in this lab`,
                      onClose,
                    ),
                });
              }}
            >
              Remove from lab
            </LinkButton>
            {lastAdmin && <p className="text-subtle">{LAST_ADMIN}</p>}
          </>
        )}
      </section>
      {ask}
    </Dialog>
  );
}

function Locked({
  label,
  value,
  why,
}: {
  readonly label: string;
  readonly value: string;
  readonly why: string;
}) {
  return (
    <Field
      label={label}
      value={value}
      disabled
      hint={why}
      adornment={<LockKeyhole aria-hidden className="size-4 text-muted" />}
    />
  );
}

function EditRoles({
  member,
  names,
  grantable,
  busy,
  onSave,
  onCancel,
}: {
  readonly member: Member;
  readonly names: LocalRoleNames;
  readonly grantable: readonly RoleKey[];
  readonly busy: boolean;
  readonly onSave: (roles: RoleKey[]) => void;
  readonly onCancel: () => void;
}) {
  const [roles, setRoles] = useState<RoleKey[]>([...member.roles]);
  const same = roles.length === member.roles.length && roles.every((r) => member.roles.includes(r));
  return (
    <>
      <RoleCards chosen={roles} names={names} grantable={grantable} onChange={setRoles} />
      {roles.length === 0 && <p className="text-danger">Tick at least one role.</p>}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          busy={busy}
          disabled={same || roles.length === 0 || mixProblem(roles, names) !== null}
          onClick={() => {
            onSave(roles);
          }}
        >
          Save roles
        </Button>
      </div>
    </>
  );
}

function ReportDetails({
  labId,
  member,
  onSaved,
}: {
  readonly labId: string;
  readonly member: Member;
  readonly onSaved: () => Promise<void>;
}) {
  const [displayName, setDisplayName] = useState(member.displayName ?? '');
  const [title, setTitle] = useState(member.title ?? '');
  const [registrationNumber, setRegistrationNumber] = useState(member.registrationNumber ?? '');
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false);
  const typed = {
    displayName: displayName.trim() || null,
    title: title.trim() || null,
    registrationNumber: registrationNumber.trim() || null,
  };
  const same =
    typed.displayName === member.displayName &&
    typed.title === member.title &&
    typed.registrationNumber === member.registrationNumber;

  const submit = async (event: SyntheticEvent): Promise<void> => {
    event.preventDefault();
    if (busy || same) return;
    setBusy(true);
    setError(null);
    try {
      await call(updateMember, {
        params: { labId, membershipId: member.id },
        body: { version: member.version, ...typed },
      });
      toast(`Report details saved for ${member.fullName}`);
      await onSaved();
    } catch (e) {
      setConflict(isApiError(e, 'VERSION_CONFLICT'));
      setError(actionError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="flex flex-col gap-4 border-t border-line pt-5"
      noValidate
      onSubmit={(e) => void submit(e)}
    >
      <h3 className="text-h3">On reports</h3>
      {error && <ErrorNote>{error}</ErrorNote>}
      {conflict && (
        <LinkButton className="self-start" onClick={() => void onSaved()}>
          Load the latest
        </LinkButton>
      )}
      <Field
        label="Display name on reports"
        maxLength={120}
        value={displayName}
        onChange={(e) => {
          setDisplayName(e.target.value);
        }}
      />
      <Field
        label="Title"
        maxLength={120}
        value={title}
        onChange={(e) => {
          setTitle(e.target.value);
        }}
      />
      <Field
        label="Registration number"
        maxLength={60}
        value={registrationNumber}
        onChange={(e) => {
          setRegistrationNumber(e.target.value);
        }}
      />
      <Button type="submit" className="self-end" busy={busy} disabled={same}>
        Save details
      </Button>
    </form>
  );
}
