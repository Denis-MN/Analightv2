// A-01: the frame around Your account. Outside any lab. REQ-ACC-19.
import { Link, useNavigate, useRouterState } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { useTitle } from '../../shared/lib/hooks.js';
import { labOpenHere, readLastLab } from '../../shared/lib/last-lab.js';
import { SelectField } from '../../shared/ui/field.js';
import { Logo, textLink } from '../../shared/ui/surface.js';
import { useAccount } from './data.js';

const PAGES = [
  { to: '/account/profile', label: 'Profile' },
  { to: '/account/security', label: 'Sign in and security' },
  { to: '/account/sessions', label: 'Devices and sessions' },
  { to: '/account/signatures', label: 'Signatures' },
  { to: '/account/responsibilities', label: 'Responsibilities' },
  { to: '/account/labs', label: 'My labs' },
] as const;

export function AccountFrame({ children }: { readonly children: ReactNode }) {
  useTitle('Your account');
  const { me, labs } = useAccount();
  const navigate = useNavigate();
  const path = useRouterState({ select: (s) => s.location.pathname });
  if (!me) return null;
  const last = labs.find((l) => l.id === (labOpenHere() ?? readLastLab()));
  const page = PAGES.find((p) => path.startsWith(p.to)) ?? PAGES[0];
  return (
    <div className="min-h-full">
      <header className="no-print flex min-h-(--topbar-height) flex-wrap items-center gap-x-6 gap-y-2 border-b border-line bg-surface px-7 py-2 max-md:px-4">
        <Logo size="h-6" />
        {last ? (
          <Link to="/l/$labSlug/dashboard" params={{ labSlug: last.slug }} className={textLink}>
            Back to {last.name}
          </Link>
        ) : (
          <Link to="/labs" className={textLink}>
            Choose a lab
          </Link>
        )}
        <p className="ml-auto min-w-0 text-right max-md:hidden">
          <span className="block truncate font-medium">{me.user.fullName}</span>
          <span className="text-small block truncate text-muted">{me.user.email}</span>
        </p>
      </header>
      <main className="mx-auto flex w-full max-w-(--content-max) flex-col gap-[22px] px-8 py-7 max-md:px-4">
        <div className="no-print">
          <h1 className="text-h1">Your account</h1>
          <p className="text-muted">
            Yours in every lab. Your Lab Admins can't see or change these settings.
          </p>
        </div>
        <div className="flex gap-6 max-lg:flex-col">
          <nav aria-label="Your account" className="no-print w-[220px] shrink-0 max-lg:hidden">
            <ul className="flex flex-col gap-1">
              {PAGES.map(({ to, label }) => (
                <li key={to}>
                  <Link
                    to={to}
                    className="flex h-[38px] items-center rounded-sm px-3 font-medium hover:bg-sunken aria-[current=page]:bg-accent-subtle aria-[current=page]:font-semibold aria-[current=page]:text-on-accent"
                  >
                    {label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
          <div className="no-print lg:hidden">
            <SelectField
              label="Section"
              options={PAGES.map((p) => ({ value: p.to, label: p.label }))}
              value={page.to}
              onChange={(e) => {
                const next = PAGES.find((p) => p.to === e.target.value);
                if (next) void navigate({ to: next.to });
              }}
            />
          </div>
          <div className="flex min-w-0 flex-1 flex-col gap-5">{children}</div>
        </div>
      </main>
    </div>
  );
}
