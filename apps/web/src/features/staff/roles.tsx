import {
  refusedMix,
  ROLE_KEYS,
  roleLabel,
  type LocalRoleNames,
  type RoleKey,
} from '@labflow/contracts';
import { useId } from 'react';
import { ADDON_LABELS, dayOf, ROLE_ABOUT } from '../../shared/lib/labels.js';
import { LinkButton } from '../../shared/ui/button.js';
import { Badge } from '../../shared/ui/surface.js';
import type { Member } from './data.js';

export function RoleChips({
  roles,
  names,
}: {
  readonly roles: readonly RoleKey[];
  readonly names: LocalRoleNames;
}) {
  return (
    <span className="flex flex-wrap gap-1">
      {roles.map((role) => (
        <Badge key={role} tone="blue">
          {roleLabel(role, names)}
        </Badge>
      ))}
    </span>
  );
}

/** What a member may do on top of their roles, until when, and why (REQ-ACC-24). */
export function AddonList({ addons }: { readonly addons: Member['addons'] }) {
  if (addons.length === 0) return null;
  return (
    <ul aria-label="Extra permissions" className="flex flex-col gap-1">
      {addons.map((a) => (
        <li key={a.permission}>
          {ADDON_LABELS[a.permission]}
          {a.endsOn && ` until ${dayOf(a.endsOn)}`}
          <span className="block break-words text-subtle">{a.reason}</span>
        </li>
      ))}
    </ul>
  );
}

/** Why these roles can't go together, or null (D-85). The API refuses them too. */
export function mixProblem(roles: readonly RoleKey[], names: LocalRoleNames): string | null {
  const mix = refusedMix(roles);
  return (
    mix &&
    `${roleLabel(mix[0], names)} and ${roleLabel(mix[1], names)} can't go together. People who handle results can't also handle money, to keep the two apart.`
  );
}

/** Says it, and offers the way out for a small lab whose technician takes cash. */
export function RoleMixNote({
  roles,
  names,
  grantable,
  onChange,
}: {
  readonly roles: readonly RoleKey[];
  readonly names: LocalRoleNames;
  readonly grantable: readonly RoleKey[];
  readonly onChange: (roles: RoleKey[]) => void;
}) {
  const problem = mixProblem(roles, names);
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
  names,
  grantable,
  onChange,
}: {
  readonly chosen: readonly RoleKey[];
  readonly names: LocalRoleNames;
  readonly grantable: readonly RoleKey[];
  readonly onChange: (roles: RoleKey[]) => void;
}) {
  const id = useId();
  const refused = refusedMix(chosen);
  // A lab that has Lab Manager off doesn't see it at all (W-19).
  const shown = ROLE_KEYS.filter(
    (r) => r !== 'lab_manager' || grantable.includes(r) || chosen.includes(r),
  );
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="sr-only">Roles</legend>
      {shown.map((role) => {
        const ticked = chosen.includes(role);
        const wrong = refused?.[1] === role;
        return (
          <div key={role} className="flex flex-col gap-2">
            <label
              className={`flex gap-3 rounded-md border p-3 ${wrong ? 'border-danger bg-badge-red-bg' : ticked ? 'border-primary bg-primary-subtle' : 'border-line'}`}
            >
              <input
                type="checkbox"
                aria-label={roleLabel(role, names)}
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
                <span className="block font-medium">{roleLabel(role, names)}</span>
                <span id={`${id}-${role}`} className="block text-muted">
                  {ROLE_ABOUT[role]}
                </span>
              </span>
            </label>
            {wrong && (
              <RoleMixNote roles={chosen} names={names} grantable={grantable} onChange={onChange} />
            )}
          </div>
        );
      })}
    </fieldset>
  );
}
