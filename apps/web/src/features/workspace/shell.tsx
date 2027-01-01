// S-01: the workspace shell. One layout, three sizes: a full sidebar, an icon
// rail below 1024px, and a bottom bar below 768px.
import { PRODUCT_NAME, roleLabel } from '@labflow/contracts';
import { Link } from '@tanstack/react-router';
import { LockKeyhole } from 'lucide-react';
import { Tooltip } from 'radix-ui';
import { Fragment, type ReactNode } from 'react';
import { lockNow, type MyLab } from '../../shared/lib/session.js';
import { useWide } from '../../shared/lib/hooks.js';
import { drName } from '../../shared/lib/labels.js';
import { useLab } from './lab.js';
import { AccountMenu, LabSwitcher } from './menus.js';
import { NavLink } from './nav-link.js';
import { PhoneBar } from './phone-bar.js';
import { itemsOf } from './navigation.js';
import { Notifications } from './notifications.js';

export function Shell({
  labs,
  user,
  children,
}: {
  readonly labs: readonly MyLab[];
  readonly user: { readonly fullName: string; readonly mfaEnabled: boolean };
  readonly children: ReactNode;
}) {
  const active = useLab();
  const { lab, lostDoctor, roleNames } = active;
  const doctor = roleLabel('pathologist', roleNames);
  const items = itemsOf(active);
  const wide = useWide();
  return (
    <div className="flex min-h-full max-md:flex-col-reverse">
      <a
        href="#content"
        className="sr-only z-20 rounded-sm bg-surface p-3 focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Skip to content
      </a>
      {wide ? (
        <aside className="no-print sticky top-0 flex h-screen w-(--sidebar-collapsed) flex-col gap-5 border-r border-line bg-surface px-2 py-5 lg:w-(--sidebar-width) lg:px-3.5">
          <LabSwitcher labs={labs} />
          {/* Scrolls on a low screen. The room around it keeps the focus ring whole. */}
          <nav
            aria-label="Main"
            className="relative -m-1 min-h-0 min-w-0 flex-1 overflow-y-auto p-1"
          >
            <Tooltip.Provider delayDuration={300}>
              <ul className="flex flex-col gap-1">
                {items.map((item, i) => (
                  <Fragment key={item.key}>
                    {item.group !== null && item.group !== items[i - 1]?.group && (
                      <li className="px-3 pt-4 pb-1 text-[11px] font-semibold tracking-[0.08em] text-subtle uppercase max-lg:hidden">
                        {item.group}
                      </li>
                    )}
                    <li>
                      <NavLink item={item} labSlug={lab.slug} />
                    </li>
                  </Fragment>
                ))}
              </ul>
            </Tooltip.Provider>
          </nav>
          <AccountMenu
            fullName={user.fullName}
            mfaEnabled={user.mfaEnabled}
            severalLabs={labs.length > 1}
          />
        </aside>
      ) : (
        <PhoneBar labs={labs} fullName={user.fullName} />
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="no-print flex h-(--topbar-height) items-center justify-end gap-3 border-b border-line bg-surface px-7 max-md:px-4">
          <img
            src="/brand/laki-health-icon-blue.svg"
            alt={PRODUCT_NAME}
            width={32}
            height={32}
            className="size-8 shrink-0"
          />
          {/* On a computer the sidebar already has it. */}
          <p className="min-w-0 flex-1 truncate font-semibold">{!wide && lab.name}</p>
          <Notifications />
          <button
            type="button"
            aria-label="Lock screen"
            onClick={() => void lockNow()}
            className="grid size-10 shrink-0 place-items-center rounded-md border border-line hover:bg-sunken"
          >
            <LockKeyhole aria-hidden className="size-5" />
          </button>
        </header>
        <main
          id="content"
          tabIndex={-1}
          className="flex w-full max-w-(--content-max) flex-col gap-[22px] px-8 py-7 outline-none max-md:px-4"
        >
          {lab.status === 'suspended' && (
            <p role="status" className="rounded-md bg-badge-red-bg px-4 py-3 text-badge-red-fg">
              This lab is suspended. You can read its records but not change them.
            </p>
          )}
          {lostDoctor !== null && (
            <p role="status" className="rounded-md bg-badge-red-bg px-4 py-3 text-badge-red-fg">
              {drName(lostDoctor)} is no longer your designated {doctor}. Results need approval
              again until you choose a new {doctor} or another way.{' '}
              <Link
                to="/l/$labSlug/settings/approval"
                params={{ labSlug: lab.slug }}
                className="font-medium underline underline-offset-2"
              >
                Open Result approval
              </Link>
            </p>
          )}
          {children}
        </main>
      </div>
    </div>
  );
}
