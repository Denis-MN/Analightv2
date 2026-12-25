// W-20: the shell every settings page shares. Only pages that work are listed.
// The rest arrive with Phase 1. REQ-SET-01, SET-06.
import type { labContext } from '@labflow/contracts';
import { type AnswerOf } from '@labflow/contracts';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useKept, useTitle, useWide } from '../../shared/lib/hooks.js';
import { actionError } from '../../shared/lib/step-up.js';
import { Button } from '../../shared/ui/button.js';
import { ErrorNote } from '../../shared/ui/surface.js';
import { settingsQuery } from './data.js';
import { ProfileForm } from './profile-form.js';
import { RegionForm } from './region-form.js';

const PAGES = [
  { to: '/l/$labSlug/settings/profile', label: 'Profile' },
  { to: '/l/$labSlug/settings/region', label: 'Region' },
] as const;

export function SettingsPage({
  active,
  page,
  onSaved,
}: {
  readonly active: AnswerOf<typeof labContext>;
  readonly page: 'profile' | 'region';
  /** The lab's name may have changed, and other parts of the app show it. */
  readonly onSaved: () => Promise<void>;
}) {
  useTitle('Lab settings');
  const { lab, permissions } = active;
  const wide = useWide();
  const now = useQuery(settingsQuery(lab.id));
  const settings = useKept(now.data);
  const readOnly = !wide || lab.status === 'suspended' || !permissions.includes('settings.manage');
  const Form = page === 'profile' ? ProfileForm : RegionForm;
  return (
    <>
      <div>
        <h1 className="text-h1">Lab settings</h1>
        <p className="text-muted">{lab.name}</p>
      </div>
      <div className="flex gap-6 max-[899px]:flex-col">
        <nav aria-label="Lab settings" className="w-[220px] shrink-0 max-[899px]:w-full">
          <ul className="flex flex-col gap-1 max-[899px]:flex-row max-[899px]:flex-wrap">
            {PAGES.map(({ to, label }) => (
              <li key={to}>
                <Link
                  to={to}
                  params={{ labSlug: lab.slug }}
                  className="flex h-[38px] items-center rounded-sm px-3 font-medium hover:bg-sunken aria-[current=page]:bg-accent-subtle aria-[current=page]:font-semibold aria-[current=page]:text-on-accent"
                >
                  {label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <div className="flex min-w-0 flex-1 flex-col gap-5">
          {settings ? (
            // A new version starts the form again from what was saved.
            <Form
              key={settings.version}
              settings={settings}
              readOnly={readOnly}
              onSaved={onSaved}
            />
          ) : now.error ? (
            <>
              <ErrorNote>{actionError(now.error)}</ErrorNote>
              <Button className="self-start" onClick={() => void now.refetch()}>
                Try again
              </Button>
            </>
          ) : (
            <p role="status" className="text-muted">
              Loading settings…
            </p>
          )}
        </div>
      </div>
    </>
  );
}
