// W-19: invite people by email. REQ-ACC-06, 09, 16, SEC-B-32, SEC-C-31.
import {
  createInvitations,
  roleLabel,
  type LocalRoleNames,
  type RoleKey,
} from '@labflow/contracts';
import { Plus, X } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { useRef, useState, type SyntheticEvent } from 'react';
import { call, isApiError } from '../../shared/lib/api.js';
import { actionError, withFreshCode } from '../../shared/lib/step-up.js';
import { Button, LinkButton } from '../../shared/ui/button.js';
import { Dialog } from '../../shared/ui/dialog.js';
import { Field } from '../../shared/ui/field.js';
import { usePortal } from '../../shared/ui/portal.js';
import { ErrorNote } from '../../shared/ui/surface.js';
import { toast } from '../../shared/ui/toast.js';
import type { ActiveLab } from './data.js';
import { mixProblem, RoleMixNote } from './roles.js';

const MOST = 10;

interface Row {
  readonly key: number;
  readonly email: string;
  readonly roles: readonly RoleKey[];
  readonly emailError: string | null;
  readonly rolesError: string | null;
}
const emptyRow = (key: number): Row => ({
  key,
  email: '',
  roles: [],
  emailError: null,
  rolesError: null,
});

/** Finds what is missing before anything is sent. */
function checked(rows: readonly Row[]): Row[] {
  const seen = new Set<string>();
  return rows.map((row) => {
    const email = row.email.trim().toLowerCase();
    const twice = seen.has(email);
    seen.add(email);
    return {
      ...row,
      emailError: !email
        ? 'Enter an email address.'
        : twice
          ? 'This address is already here.'
          : null,
      rolesError: row.roles.length === 0 ? 'Add at least one role.' : null,
    };
  });
}

export function InviteDialog({
  active,
  onSent,
  onClose,
}: {
  readonly active: ActiveLab;
  readonly onSent: () => Promise<void>;
  readonly onClose: () => void;
}) {
  const [rows, setRows] = useState<readonly Row[]>([emptyRow(0)]);
  const nextKey = useRef(1);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The same people, sent again after a lost answer, are invited once (REQ-ORD-05).
  const last = useRef<{ readonly sent: string; readonly key: string } | null>(null);

  const change = (key: number, part: Partial<Row>): void => {
    setRows(rows.map((r) => (r.key === key ? { ...r, ...part } : r)));
  };
  const label = `Send ${String(rows.length)} ${rows.length === 1 ? 'invite' : 'invites'}`;

  const submit = async (event: SyntheticEvent): Promise<void> => {
    event.preventDefault();
    if (busy) return;
    setError(null);
    const next = checked(rows);
    setRows(next);
    if (
      next.some(
        (r) =>
          r.emailError !== null ||
          r.rolesError !== null ||
          mixProblem(r.roles, active.roleNames) !== null,
      )
    )
      return;
    const invitations = next.map((r) => ({ email: r.email.trim(), roles: [...r.roles] }));
    const sent = JSON.stringify(invitations);
    if (last.current?.sent !== sent) last.current = { sent, key: crypto.randomUUID() };
    const idempotencyKey = last.current.key;
    setBusy(true);
    try {
      await withFreshCode(
        next.some((r) => r.roles.includes('lab_admin'))
          ? 'Giving someone the Lab Admin role needs a fresh code from your authenticator app.'
          : 'Inviting people needs a fresh code from your authenticator app.',
        () =>
          call(createInvitations, {
            params: { labId: active.lab.id },
            body: { invitations },
            idempotencyKey,
          }),
      );
      onClose();
      toast(rows.length === 1 ? 'Invite sent' : `${String(rows.length)} invites sent`);
      await onSent();
    } catch (e) {
      setBusy(false);
      const wrong = isApiError(e, 'VALIDATION_FAILED')
        ? e.fields.flatMap((f) => /^\/body\/invitations\/(\d+)\/email/.exec(f.pointer)?.[1] ?? [])
        : [];
      if (wrong.length === 0) setError(actionError(e));
      else {
        setRows(
          next.map((r, i) =>
            wrong.includes(String(i)) ? { ...r, emailError: 'Enter a full email address.' } : r,
          ),
        );
      }
    }
  };

  return (
    <Dialog title={`Invite people to ${active.lab.name}`} place="wide" onClose={onClose}>
      {error && <ErrorNote>{error}</ErrorNote>}
      <form className="flex flex-col gap-5" noValidate onSubmit={(e) => void submit(e)}>
        {rows.map((row, i) => (
          <div key={row.key} className="flex flex-col gap-2 border-b border-line pb-5">
            <Field
              label={rows.length === 1 ? 'Email' : `Email ${String(i + 1)}`}
              type="email"
              autoComplete="off"
              maxLength={254}
              value={row.email}
              error={row.emailError}
              onChange={(e) => {
                change(row.key, { email: e.target.value, emailError: null });
              }}
              labelEnd={
                rows.length > 1 && (
                  <LinkButton
                    aria-label={`Remove person ${String(i + 1)}`}
                    onClick={() => {
                      setRows(rows.filter((r) => r.key !== row.key));
                    }}
                  >
                    Remove
                  </LinkButton>
                )
              }
            />
            <RolePicker
              roles={row.roles}
              names={active.roleNames}
              grantable={active.grantableRoles}
              onChange={(roles) => {
                change(row.key, { roles, rolesError: null });
              }}
            />
            <RoleMixNote
              roles={row.roles}
              names={active.roleNames}
              grantable={active.grantableRoles}
              onChange={(roles) => {
                change(row.key, { roles, rolesError: null });
              }}
            />
            {row.rolesError && (
              <p role="alert" className="text-danger">
                {row.rolesError}
              </p>
            )}
          </div>
        ))}
        {rows.length < MOST && (
          <div>
            <LinkButton
              onClick={() => {
                setRows([...rows, emptyRow(nextKey.current)]);
                nextKey.current += 1;
              }}
            >
              + Add another person
            </LinkButton>
          </div>
        )}
        <p className="rounded-sm bg-badge-blue-bg px-3 py-2 text-badge-blue-fg">
          Invites expire after 72 hours and work only for the email they were sent to.
        </p>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy}>
            {label}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function RolePicker({
  roles,
  names,
  grantable,
  onChange,
}: {
  readonly roles: readonly RoleKey[];
  readonly names: LocalRoleNames;
  readonly grantable: readonly RoleKey[];
  readonly onChange: (roles: readonly RoleKey[]) => void;
}) {
  const portal = usePortal();
  const left = grantable.filter((r) => !roles.includes(r));
  return (
    <div className="flex flex-wrap items-center gap-2">
      {roles.map((role) => (
        <span
          key={role}
          className="text-small inline-flex items-center gap-1 rounded-full bg-badge-blue-bg py-1 pr-1 pl-2 text-badge-blue-fg"
        >
          {roleLabel(role, names)}
          <button
            type="button"
            aria-label={`Remove ${roleLabel(role, names)}`}
            className="grid size-5 place-items-center rounded-full"
            onClick={() => {
              onChange(roles.filter((r) => r !== role));
            }}
          >
            <X aria-hidden className="size-3" />
          </button>
        </span>
      ))}
      {left.length > 0 && (
        <DropdownMenu.Root modal={false}>
          <DropdownMenu.Trigger className="inline-flex items-center gap-1 rounded-sm font-medium text-primary hover:underline">
            <Plus aria-hidden className="size-4" />
            Add role
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal container={portal}>
            <DropdownMenu.Content
              align="start"
              sideOffset={6}
              className="z-40 w-[220px] rounded-lg border border-line bg-surface p-2 shadow-md"
            >
              {left.map((role) => (
                <DropdownMenu.Item
                  key={role}
                  className="cursor-pointer rounded-sm px-3 py-2 outline-none data-highlighted:bg-sunken"
                  onSelect={() => {
                    onChange([...roles, role]);
                  }}
                >
                  {roleLabel(role, names)}
                </DropdownMenu.Item>
              ))}
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      )}
    </div>
  );
}
