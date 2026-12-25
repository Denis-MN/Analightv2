import { ROLE_KEYS, ROLE_LABELS, type RoleKey } from '@labflow/contracts';
import { useId } from 'react';
import { Badge } from '../../shared/ui/surface.js';

/** One line for each role (W-37). Words only: permissions decide. */
const ABOUT: Readonly<Record<RoleKey, string>> = {
  lab_admin: 'Runs the lab account: staff, settings, billing setup.',
  lab_manager:
    'Bench work, checks and approves under your approval setting, sends back, reports. Billing read only.',
  pathologist: 'Approves results. Signs reports.',
  lab_technician: 'Enters results.',
  finance_officer: 'Invoices, payments, providers. Never sees result values.',
  receptionist: 'Patients, bookings, orders, cash payments. Never sees result values.',
  auditor: 'Sees everything, changes nothing.',
};

export function RoleChips({ roles }: { readonly roles: readonly RoleKey[] }) {
  return (
    <span className="flex flex-wrap gap-1">
      {roles.map((role) => (
        <Badge key={role} tone="blue">
          {ROLE_LABELS[role]}
        </Badge>
      ))}
    </span>
  );
}

export function RoleCards({
  chosen,
  grantable,
  onChange,
}: {
  readonly chosen: readonly RoleKey[];
  readonly grantable: readonly RoleKey[];
  readonly onChange: (roles: RoleKey[]) => void;
}) {
  const id = useId();
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="sr-only">Roles</legend>
      {ROLE_KEYS.map((role) => {
        const ticked = chosen.includes(role);
        return (
          <label
            key={role}
            className={`flex gap-3 rounded-md border p-3 ${ticked ? 'border-primary bg-primary-subtle' : 'border-line'}`}
          >
            <input
              type="checkbox"
              aria-label={ROLE_LABELS[role]}
              aria-describedby={`${id}-${role}`}
              className="mt-0.5 size-4 shrink-0 accent-primary"
              checked={ticked}
              disabled={!grantable.includes(role)}
              onChange={() => {
                onChange(ROLE_KEYS.filter((r) => (r === role ? !ticked : chosen.includes(r))));
              }}
            />
            <span>
              <span className="block font-medium">{ROLE_LABELS[role]}</span>
              <span id={`${id}-${role}`} className="block text-muted">
                {ABOUT[role]}
              </span>
            </span>
          </label>
        );
      })}
    </fieldset>
  );
}
