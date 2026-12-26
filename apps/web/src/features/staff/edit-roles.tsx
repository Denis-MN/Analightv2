// W-19: roles and extra permissions of one member, saved together. REQ-ACC-02,
// ACC-09, ACC-23, ACC-24, D-80, D-84, D-85.
import {
  permissionsOf,
  refusedAddon,
  type AddonPermission,
  type LocalRoleNames,
  type RoleKey,
  type SentBodyOf,
  type setMemberRoles,
} from '@labflow/contracts';
import { useState } from 'react';
import { ADDON_LABELS } from '../../shared/lib/labels.js';
import { Button } from '../../shared/ui/button.js';
import { Checkbox, Field } from '../../shared/ui/field.js';
import type { Member } from './data.js';
import { mixProblem, RoleCards } from './roles.js';

export type RolesSent = Omit<SentBodyOf<typeof setMemberRoles>, 'confirmLastApprover'>;

/** What the screen offers. The API's list is longer (doc 04 §4.6). */
const OFFERED: readonly AddonPermission[] = [
  'billing.payments.record',
  'catalog.manage',
  'bookings.manage',
];
const REASON_MIN = 3;

/** Permission to last day. An empty day: no end. */
type Ticked = Readonly<Partial<Record<AddonPermission, string | undefined>>>;

export function EditRoles({
  member,
  names,
  grantable,
  canGiveExtra,
  busy,
  onSave,
  onCancel,
}: {
  readonly member: Member;
  readonly names: LocalRoleNames;
  readonly grantable: readonly RoleKey[];
  readonly canGiveExtra: boolean;
  readonly busy: boolean;
  readonly onSave: (sent: RolesSent) => void;
  readonly onCancel: () => void;
}) {
  const [roles, setRoles] = useState<RoleKey[]>([...member.roles]);
  const [ticked, setTicked] = useState<Ticked>(() =>
    Object.fromEntries(member.addons.map((a) => [a.permission, a.endsOn ?? ''])),
  );
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string | null>(null);

  const mix = mixProblem(roles, names);
  const byRole = permissionsOf(roles);
  const held = member.addons.map((a) => a.permission);
  const possible = (p: AddonPermission) => !byRole.has(p) && !refusedAddon(roles, p);
  const options = [...new Set([...OFFERED, ...held])].filter(possible);
  // Has one now, and it can't go with the roles ticked above.
  const lost = held.filter((p) => !byRole.has(p) && refusedAddon(roles, p));
  const addons = options.flatMap((permission) => {
    const day = ticked[permission];
    return day === undefined ? [] : [{ permission, endsOn: day === '' ? null : day }];
  });
  const isNew = addons.some(
    (a) => !member.addons.some((b) => b.permission === a.permission && b.endsOn === a.endsOn),
  );
  const sameAddons = !isNew && addons.length === member.addons.length;
  const sameRoles =
    roles.length === member.roles.length && roles.every((r) => member.roles.includes(r));

  const save = (): void => {
    if (isNew && reason.trim().length < REASON_MIN) {
      setReasonError('Say why they need it. They will see this too.');
      return;
    }
    onSave({
      roles,
      ...(canGiveExtra && !sameAddons ? { addons } : {}),
      ...(isNew ? { reason: reason.trim() } : {}),
    });
  };
  return (
    <>
      <RoleCards chosen={roles} names={names} grantable={grantable} onChange={setRoles} />
      {roles.length === 0 && <p className="text-danger">Tick at least one role.</p>}
      {canGiveExtra && roles.length > 0 && !mix && (
        <fieldset className="flex flex-col gap-3 border-t border-line pt-5">
          <legend className="sr-only">Extra permissions</legend>
          <h3 className="text-h3">Extra permissions</h3>
          {options.map((permission) => {
            const day = ticked[permission];
            const label = ADDON_LABELS[permission];
            return (
              <div key={permission} className="flex flex-col gap-2">
                <Checkbox
                  label={label}
                  checked={day !== undefined}
                  onChange={(e) => {
                    setTicked({ ...ticked, [permission]: e.target.checked ? '' : undefined });
                  }}
                />
                {day !== undefined && (
                  <Field
                    type="date"
                    label={`Last day for ${label.toLowerCase()} (optional)`}
                    value={day}
                    onChange={(e) => {
                      setTicked({ ...ticked, [permission]: e.target.value });
                    }}
                  />
                )}
              </div>
            );
          })}
          {options.length === 0 && (
            <p className="text-muted">These roles already allow everything that can be added.</p>
          )}
          {lost.map((p) => (
            <p key={p} role="alert" className="rounded-sm bg-sunken px-3 py-2">
              {ADDON_LABELS[p]} ends when you save, because it can't go with these roles.
            </p>
          ))}
          <p className="text-subtle">Approving results is never an extra permission.</p>
          {isNew && (
            <Field
              label="Reason for the change"
              hint="Kept with the permission. They see it in Your account."
              error={reasonError}
              maxLength={200}
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                setReasonError(null);
              }}
            />
          )}
        </fieldset>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          busy={busy}
          disabled={(sameRoles && sameAddons) || roles.length === 0 || mix !== null}
          onClick={save}
        >
          Save roles
        </Button>
      </div>
    </>
  );
}
