import { refusedMix, ROLE_KEYS, ROLE_LABELS, type RoleKey } from '@labflow/contracts';
import { useId } from 'react';
import { LinkButton } from '../../shared/ui/button.js';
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

/** Why these roles can't go together, or null (D-85). The API refuses them too. */
export function mixProblem(roles: readonly RoleKey[]): string | null {
  const mix = refusedMix(roles);
  return (
    mix &&
    `${ROLE_LABELS[mix[0]]} and ${ROLE_LABELS[mix[1]]} can't go together. People who handle results can't also handle money, to keep the two apart.`
  );
}

/** Says it, and offers the way out for a small lab whose technician takes cash. */
export function RoleMixNote({
  roles,
  grantable,
  onChange,
}: {
  readonly roles: readonly RoleKey[];
  readonly grantable: readonly RoleKey[];
  readonly onChange: (roles: RoleKey[]) => void;
}) {
  const problem = mixProblem(roles);
  if (!problem) return null;
  const cash = roles.includes('lab_technician') && grantable.includes('receptionist');
  return (
    <div role="alert" className="flex flex-col items-start gap-2 text-danger">
      <p>{problem}</p>
      {cash && (
        <>
          <p className="text-muted">
            Taking cash at the bench? Use Lab Technician plus Receptionist. A Receptionist can
            record payments.
          </p>
          <LinkButton
            onClick={() => {
              const next = [...roles.filter((r) => r !== 'finance_officer'), 'receptionist'];
              onChange(ROLE_KEYS.filter((r) => next.includes(r)));
            }}
          >
            Use Technician plus Receptionist
          </LinkButton>
        </>
      )}
    </div>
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
  const refused = refusedMix(chosen);
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="sr-only">Roles</legend>
      {ROLE_KEYS.map((role) => {
        const ticked = chosen.includes(role);
        const wrong = refused?.[1] === role;
        return (
          <div key={role} className="flex flex-col gap-2">
            <label
              className={`flex gap-3 rounded-md border p-3 ${wrong ? 'border-danger bg-badge-red-bg' : ticked ? 'border-primary bg-primary-subtle' : 'border-line'}`}
            >
              <input
                type="checkbox"
                aria-label={ROLE_LABELS[role]}
                aria-describedby={`${id}-${role}`}
                className="mt-0.5 size-4 shrink-0 accent-primary"
                aria-invalid={wrong || undefined}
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
            {wrong && <RoleMixNote roles={chosen} grantable={grantable} onChange={onChange} />}
          </div>
        );
      })}
    </fieldset>
  );
}
