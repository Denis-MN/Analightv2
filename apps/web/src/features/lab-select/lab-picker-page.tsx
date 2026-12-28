// S-03 (choose a lab) and S-04 (no lab yet). REQ-ACC-05.
import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { roleNames } from '../../shared/lib/labels.js';
import { useTitle } from '../../shared/lib/hooks.js';
import { readLastLab } from '../../shared/lib/last-lab.js';
import { signOut, type MyLab } from '../../shared/lib/session.js';
import { Button } from '../../shared/ui/button.js';
import { Badge, CardPage, InitialsTile, Logo, textLink } from '../../shared/ui/surface.js';
import { toast } from '../../shared/ui/toast.js';

/** Last used first, then by name. */
export function inPickerOrder(labs: readonly MyLab[], lastLab: string | null): MyLab[] {
  return [...labs].sort(
    (a, b) =>
      Number(b.id === lastLab) - Number(a.id === lastLab) ||
      a.name.localeCompare(b.name) ||
      a.id.localeCompare(b.id),
  );
}

function SignOutButton() {
  const client = useQueryClient();
  const navigate = useNavigate();
  return (
    <Button
      variant="secondary"
      onClick={() => {
        signOut(client).then(
          () => void navigate({ to: '/login', replace: true }),
          () => {
            toast("We couldn't sign you out. Check your connection and try again.");
          },
        );
      }}
    >
      Sign out
    </Button>
  );
}

export function LabPickerPage({
  labs,
  email,
}: {
  readonly labs: readonly MyLab[];
  readonly email: string;
}) {
  useTitle(labs.length === 0 ? 'No lab yet' : 'Choose a lab');
  if (labs.length === 0) {
    return (
      <CardPage width="max-w-[460px]">
        <h1 className="text-h2">You're not in a lab yet</h1>
        <p className="text-muted">
          You're signed in as <span className="font-medium break-words text-ink">{email}</span>.
        </p>
        <p className="rounded-md bg-primary-subtle p-4 text-primary-strong">
          Joining a team? Ask your Lab Admin to invite this email address. The invite comes by email
          and lasts 72 hours.
        </p>
        <p className="text-subtle">
          Removed from a lab? Your name stays on the work you did there.
        </p>
        <Link to="/account/profile" className={textLink}>
          Your account
        </Link>
        <SignOutButton />
      </CardPage>
    );
  }
  const last = readLastLab();
  return (
    <main className="mx-auto flex max-w-[1120px] flex-col gap-8 px-6 py-8">
      <div>
        <Logo />
      </div>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-h1">Choose where to work</h1>
          <p className="text-muted">Signed in as {email}</p>
        </div>
        <div className="flex items-center gap-4">
          <Link to="/account/profile" className={textLink}>
            Your account
          </Link>
          <SignOutButton />
        </div>
      </div>
      <ul className="flex flex-wrap gap-4">
        {inPickerOrder(labs, last).map((lab) => (
          <li key={lab.id} className="w-full max-w-[360px] min-w-[280px] flex-1">
            <Link
              to="/l/$labSlug/dashboard"
              params={{ labSlug: lab.slug }}
              className="flex h-full items-start gap-4 rounded-lg border border-line bg-surface p-5 shadow-sm hover:border-primary"
            >
              <InitialsTile name={lab.name} size="size-12" />
              <span className="flex min-w-0 flex-col items-start gap-1">
                <span className="text-h3 break-words">{lab.name}</span>
                <span className="text-muted">{roleNames(lab.roles, lab.roleNames)}</span>
                {lab.status === 'suspended' && <Badge tone="red">Suspended, read only</Badge>}
                {lab.id === last && <Badge tone="blue">Last used</Badge>}
              </span>
            </Link>
          </li>
        ))}
      </ul>
      <p className="text-subtle">
        You only see labs that invited you. Each lab's records stay in that lab.
      </p>
    </main>
  );
}
