// S-01 on phones: four pages and "More", never scrolling sideways. "More" holds
// every other page the person can open, their account, and the way out.
import { roleLabel, type RoleKey } from '@labflow/contracts';
import { Link, useNavigate, useRouterState } from '@tanstack/react-router';
import { Ellipsis } from 'lucide-react';
import { Tooltip } from 'radix-ui';
import { Fragment, useState } from 'react';
import type { MyLab } from '../../shared/lib/session.js';
import { Dialog } from '../../shared/ui/dialog.js';
import { useLab } from './lab.js';
import { useSignOut, useToPicker } from './menus.js';
import { NavLink } from './nav-link.js';
import { itemsOf, pathOf, type NavItem } from './navigation.js';

/**
 * Which pages come first, for the first role that applies. It only sorts. What
 * shows is still decided by permissions. A page that isn't built yet is left out.
 */
const FIRST: readonly (readonly [readonly RoleKey[], readonly string[]])[] = [
  [['receptionist'], ['dashboard', 'patients', 'bookings', 'invoices']],
  [['lab_technician'], ['dashboard', 'workbench', 'patients', 'reports']],
  [['pathologist'], ['dashboard', 'approvals', 'reports', 'patients']],
  [['finance_officer'], ['dashboard', 'finance', 'invoices', 'providers']],
];
const ELSE = ['dashboard', 'patients', 'reports', 'finance'];

export function phoneItems(
  items: readonly NavItem[],
  roles: readonly RoleKey[],
): { readonly bar: NavItem[]; readonly more: NavItem[] } {
  const keys = FIRST.find(([of]) => of.some((r) => roles.includes(r)))?.[1] ?? ELSE;
  return {
    bar: keys.flatMap((k) => items.find((i) => i.key === k) ?? []),
    more: items.filter((i) => !keys.includes(i.key)),
  };
}

const ROW =
  'flex min-h-11 w-full items-center gap-3 rounded-sm px-3 text-left font-medium hover:bg-sunken aria-[current=page]:bg-accent-subtle aria-[current=page]:text-on-accent';

export function PhoneBar({
  labs,
  fullName,
}: {
  readonly labs: readonly MyLab[];
  readonly fullName: string;
}) {
  const active = useLab();
  const { lab, roles, roleNames } = active;
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  const toPicker = useToPicker();
  const leave = useSignOut();
  const path = useRouterState({ select: (s) => s.location.pathname });
  const { bar, more } = phoneItems(itemsOf(active), roles);
  const close = (): void => {
    setOpen(false);
  };
  const inMore = more.some((i) => path.startsWith(`/l/${lab.slug}/${pathOf(i)}`));
  return (
    <div className="no-print sticky bottom-0 z-10 border-t border-line bg-surface p-2">
      <nav aria-label="Main">
        <Tooltip.Provider delayDuration={300}>
          <ul className="flex justify-around gap-1">
            {bar.map((item) => (
              <li key={item.key}>
                <NavLink item={item} labSlug={lab.slug} />
              </li>
            ))}
            <li>
              <button
                type="button"
                aria-label="More"
                aria-haspopup="dialog"
                aria-expanded={open}
                onClick={() => {
                  setOpen(true);
                }}
                className={`flex h-[38px] items-center rounded-sm border-t-2 px-3 hover:bg-sunken ${inMore ? 'border-accent-strong bg-accent-subtle text-accent-strong' : 'border-transparent text-subtle'}`}
              >
                <Ellipsis aria-hidden className="size-5" />
              </button>
            </li>
          </ul>
        </Tooltip.Provider>
      </nav>
      {open && (
        <Dialog title={lab.name} place="bottom" onClose={close}>
          <nav aria-label="More pages">
            {/* Two columns, so the way out fits on the screen too. */}
            <ul className="grid grid-cols-2">
              {more.map((item, i) => (
                <Fragment key={item.key}>
                  {item.group !== null && item.group !== more[i - 1]?.group && (
                    <li className="text-small col-span-2 px-3 pt-3 pb-1 font-semibold text-subtle">
                      {item.group}
                    </li>
                  )}
                  <li>
                    <Link
                      to={`/l/$labSlug/${pathOf(item)}` as '/l/$labSlug/dashboard'}
                      params={{ labSlug: lab.slug }}
                      activeOptions={{ exact: item.exact === true }}
                      onClick={close}
                      className={ROW}
                    >
                      <item.icon aria-hidden className="size-5 shrink-0 text-subtle" />
                      {item.label}
                    </Link>
                  </li>
                </Fragment>
              ))}
            </ul>
          </nav>
          <div className="flex flex-col border-t border-line pt-3">
            <p className="px-3 pb-1 break-words">
              {fullName}
              <span className="text-small block text-muted">
                {roles.map((r) => roleLabel(r, roleNames)).join(', ')}
              </span>
            </p>
            <button
              type="button"
              className={ROW}
              onClick={() => {
                close();
                void navigate({ to: '/account/profile' });
              }}
            >
              Your account
            </button>
            {labs.length > 1 && (
              <button
                type="button"
                className={ROW}
                onClick={() => {
                  close();
                  void toPicker();
                }}
              >
                Switch lab
              </button>
            )}
            <button
              type="button"
              className={ROW}
              onClick={() => {
                close();
                leave();
              }}
            >
              Sign out
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
