// S-01: the workspace shell. One layout, three sizes: a full sidebar, an icon
// rail below 1024px, and a bottom bar below 768px.
import { Link } from '@tanstack/react-router';
import { LockKeyhole } from 'lucide-react';
import { Fragment, type ReactNode } from 'react';
import { lockNow, type MyLab } from '../../shared/lib/session.js';
import { useLab } from './lab.js';
import { AccountMenu, LabSwitcher } from './menus.js';
import { visibleItems } from './navigation.js';

export function Shell({
  labs,
  user,
  children,
}: {
  readonly labs: readonly MyLab[];
  readonly user: { readonly fullName: string; readonly mfaEnabled: boolean };
  readonly children: ReactNode;
}) {
  const { lab, permissions } = useLab();
  const items = visibleItems(permissions);
  return (
    <div className="flex min-h-full max-md:flex-col-reverse">
      <a
        href="#content"
        className="sr-only z-20 rounded-sm bg-surface p-3 focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Skip to content
      </a>
      <aside className="no-print sticky flex border-line bg-surface max-md:bottom-0 max-md:items-center max-md:gap-2 max-md:border-t max-md:p-2 md:top-0 md:h-screen md:w-(--sidebar-collapsed) md:flex-col md:gap-5 md:border-r md:px-2 md:py-5 lg:w-(--sidebar-width) lg:px-3.5">
        <div className="max-md:w-40 max-md:shrink-0">
          <LabSwitcher labs={labs} />
        </div>
        <nav aria-label="Main" className="min-w-0 flex-1 max-md:overflow-x-auto">
          <ul className="flex gap-1 md:flex-col">
            {items.map((item, i) => (
              <Fragment key={item.key}>
                {item.group !== null && item.group !== items[i - 1]?.group && (
                  <li className="px-3 pt-4 pb-1 text-[11px] font-semibold tracking-[0.08em] text-subtle uppercase max-lg:hidden">
                    {item.group}
                  </li>
                )}
                <li>
                  <Link
                    to={`/l/$labSlug/${item.key}` as '/l/$labSlug/dashboard'}
                    params={{ labSlug: lab.slug }}
                    className="group flex h-[38px] items-center gap-3 rounded-sm px-3 font-medium hover:bg-sunken aria-[current=page]:bg-accent-subtle aria-[current=page]:font-semibold aria-[current=page]:text-on-accent"
                  >
                    <item.icon
                      aria-hidden
                      className="size-5 shrink-0 text-subtle group-aria-[current=page]:text-accent-strong"
                    />
                    <span className="max-lg:sr-only">{item.label}</span>
                  </Link>
                </li>
              </Fragment>
            ))}
          </ul>
        </nav>
        <AccountMenu
          fullName={user.fullName}
          mfaEnabled={user.mfaEnabled}
          severalLabs={labs.length > 1}
        />
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="no-print flex h-(--topbar-height) items-center justify-end border-b border-line bg-surface px-7">
          <button
            type="button"
            aria-label="Lock screen"
            onClick={() => void lockNow()}
            className="grid size-10 place-items-center rounded-md border border-line hover:bg-sunken"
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
          {children}
        </main>
      </div>
    </div>
  );
}
