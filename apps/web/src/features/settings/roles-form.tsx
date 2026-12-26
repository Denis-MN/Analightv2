// W-37 Roles. REQ-ACC-02, REQ-ACC-22, REQ-LAB-12, D-83.
import {
  hidesDirection,
  ROLE_KEYS,
  ROLE_LABELS,
  ROLE_NAME_MAX,
  ROLE_NAME_MIN,
  roleNameTaken,
  updateRoleSettings,
  type RoleKey,
} from '@labflow/contracts';
import { Link } from '@tanstack/react-router';
import { useState, type ReactNode, type SyntheticEvent } from 'react';
import { call } from '../../shared/lib/api.js';
import { HIDDEN_DIRECTION, ROLE_ABOUT } from '../../shared/lib/labels.js';
import { withFreshCode } from '../../shared/lib/step-up.js';
import { Field, Switch } from '../../shared/ui/field.js';
import { SaveRow } from '../../shared/ui/save-row.js';
import { Card, textLink } from '../../shared/ui/surface.js';
import { lastChanged, rolesQuery, type RoleSettings } from './data.js';
import { useSave } from './save.js';

const LENGTH = `Use ${String(ROLE_NAME_MIN)} to ${String(ROLE_NAME_MAX)} characters.`;
const TAKEN = 'Another role already has this name.';
const CELL = 'px-3 py-3 align-top first:pl-0 last:pr-0';

interface Names {
  readonly lab_manager: string;
  readonly pathologist: string;
}
interface Errors {
  readonly lab_manager?: string | null;
  readonly pathologist?: string | null;
}
const FIELDS = { lab_manager: 'labManagerName', pathologist: 'doctorName' } as const;

/** Empty, or the usual name: nothing of its own. */
const own = (role: keyof Names, name: string): string | null => {
  const text = name.trim();
  return text === '' || text === ROLE_LABELS[role] ? null : text;
};

export function RolesForm({
  lab,
  saved,
  readOnly,
  onSaved,
}: {
  readonly lab: { readonly id: string; readonly slug: string };
  readonly saved: RoleSettings;
  readonly readOnly: boolean;
  /** The names show in other parts of the app. */
  readonly onSaved: () => Promise<void>;
}) {
  const start: Names = {
    lab_manager: saved.labManagerName ?? ROLE_LABELS.lab_manager,
    pathologist: saved.doctorName ?? ROLE_LABELS.pathologist,
  };
  const [names, setNames] = useState(start);
  const [managerOn, setManagerOn] = useState(saved.labManagerOn);
  const [errors, setErrors] = useState<Errors>({});
  const { save, busy, problem } = useSave({
    queryKey: rolesQuery(lab.id).queryKey,
    send: (body: {
      labManagerOn: boolean;
      labManagerName: string | null;
      doctorName: string | null;
    }) =>
      withFreshCode(
        'Turning a role on or off needs a fresh code from your authenticator app.',
        () =>
          call(updateRoleSettings, {
            params: { labId: lab.id },
            body: { version: saved.version, ...body },
          }),
      ),
    onSaved,
  });

  const holders = saved.labManagerHolders;
  const stillHeld = saved.labManagerOn && !managerOn && holders > 0;
  const chosen = {
    lab_manager: own('lab_manager', names.lab_manager),
    pathologist: own('pathologist', names.pathologist),
  };
  const dirty =
    managerOn !== saved.labManagerOn ||
    chosen.lab_manager !== saved.labManagerName ||
    chosen.pathologist !== saved.doctorName;

  const submit = async (event: SyntheticEvent): Promise<void> => {
    event.preventDefault();
    if (busy || readOnly || stillHeld) return;
    const wrong = (role: keyof Names): string | null => {
      const name = chosen[role];
      if (name !== null && name.length < ROLE_NAME_MIN) return LENGTH;
      if (name !== null && hidesDirection(name)) return HIDDEN_DIRECTION;
      return roleNameTaken(role, chosen) ? TAKEN : null;
    };
    const found = { lab_manager: wrong('lab_manager'), pathologist: wrong('pathologist') };
    setErrors(found);
    if (found.lab_manager || found.pathologist) return;
    const refused = await save({
      labManagerOn: managerOn,
      labManagerName: chosen.lab_manager,
      doctorName: chosen.pathologist,
    });
    const said = (role: keyof Names): string | null =>
      refused.some((f) => f.pointer === `/body/${FIELDS[role]}`) ? LENGTH : null;
    if (refused.length > 0) {
      setErrors({ lab_manager: said('lab_manager'), pathologist: said('pathologist') });
    }
  };

  const nameField = (role: keyof Names): ReactNode => (
    <Field
      label={`Name for ${ROLE_LABELS[role]}`}
      labelHidden
      value={names[role]}
      maxLength={ROLE_NAME_MAX}
      autoComplete="off"
      disabled={readOnly}
      error={errors[role]}
      onChange={(e) => {
        setNames({ ...names, [role]: e.target.value });
        setErrors({ ...errors, [role]: null });
      }}
    />
  );
  const nameOf = (role: RoleKey): ReactNode =>
    role === 'lab_manager' || role === 'pathologist' ? nameField(role) : ROLE_LABELS[role];

  return (
    <form className="flex flex-col gap-5" noValidate onSubmit={(e) => void submit(e)}>
      <Card title="Roles">
        <p className="text-muted">
          Seven roles. You can rename Lab Manager and Doctor, and turn Lab Manager off.
        </p>
        {problem}
        <div className="relative overflow-x-auto">
          <table className="w-full min-w-[640px] border-collapse text-left">
            <thead>
              <tr className="border-b border-line">
                {['Role', 'Name shown in your lab', 'What it can do', 'Status'].map((head) => (
                  <th key={head} scope="col" className={`text-small text-subtle ${CELL}`}>
                    {head}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ROLE_KEYS.map((role) => (
                <tr key={role} className="border-b border-line last:border-0">
                  <th scope="row" className={`font-semibold whitespace-nowrap ${CELL}`}>
                    {ROLE_LABELS[role]}
                  </th>
                  <td className={`w-[200px] ${CELL}`}>{nameOf(role)}</td>
                  <td className={`text-muted ${CELL}`}>{ROLE_ABOUT[role]}</td>
                  <td className={`whitespace-nowrap ${CELL}`}>
                    {role === 'lab_manager' ? (
                      <Switch
                        label="Use Lab Manager"
                        disabled={readOnly}
                        checked={managerOn}
                        onChange={(e) => {
                          setManagerOn(e.target.checked);
                        }}
                      />
                    ) : (
                      <span className="text-subtle">Always on</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {stillHeld && (
          <p role="alert" className="rounded-sm bg-badge-red-bg px-3 py-2 text-badge-red-fg">
            {holders === 1 ? '1 person holds' : `${String(holders)} people hold`} Lab Manager.
            Change their roles first.{' '}
            <Link
              to="/l/$labSlug/staff"
              params={{ labSlug: lab.slug }}
              search={{ role: 'lab_manager' }}
              className={textLink}
            >
              See who
            </Link>
          </p>
        )}
        <p className="rounded-sm bg-sunken px-3 py-2">
          Renaming changes the label only, never what the role can do. Turning Lab Manager off is
          refused while anyone holds it.
        </p>
      </Card>
      {!readOnly && (
        <SaveRow
          dirty={dirty}
          blocked={stillHeld}
          busy={busy}
          note={lastChanged(saved)}
          onCancel={() => {
            setNames(start);
            setManagerOn(saved.labManagerOn);
            setErrors({});
          }}
        />
      )}
    </form>
  );
}
