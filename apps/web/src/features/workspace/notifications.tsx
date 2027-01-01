// S-05: the bell in the top bar and its panel. REQ-CMP-12, REQ-DSH-03.
import { NOTIFICATION_DAYS, type Permission } from '@labflow/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Bell, ClipboardCheck, CreditCard, Undo2, X, type LucideIcon } from 'lucide-react';
import { Dialog as RadixDialog, Popover } from 'radix-ui';
import { useState, type ReactNode } from 'react';
import { benchOverviewQuery } from '../../shared/data/dashboard.js';
import {
  markRead,
  notificationsQuery,
  type Notification,
} from '../../shared/data/notifications.js';
import { timeAgo } from '../../shared/lib/days.js';
import { useWide } from '../../shared/lib/hooks.js';
import { locked } from '../../shared/lib/session.js';
import { useStore } from '../../shared/lib/store.js';
import { usePortal } from '../../shared/ui/portal.js';
import { ErrorNote, textLink } from '../../shared/ui/surface.js';
import { useLab } from './lab.js';

/** With none of these nothing can ever come, so nothing is asked. */
const TOLD: readonly Permission[] = [
  'results.check',
  'results.approve',
  'results.enter',
  'settings.manage',
];

const many = (n: number, one: string, more: string): string => `${String(n)} ${n === 1 ? one : more}`; // prettier-ignore

const LOOKS: Readonly<
  Record<Notification['kind'], { icon: LucideIcon; tint: string; title: (n: Notification) => string }>
> = {
  to_check: {
    icon: ClipboardCheck,
    tint: 'bg-badge-blue-bg text-badge-blue-fg',
    title: ({ count }) => `${many(count ?? 0, 'visit is', 'visits are')} waiting for your check`,
  },
  to_approve: {
    icon: ClipboardCheck,
    tint: 'bg-badge-blue-bg text-badge-blue-fg',
    title: ({ count }) => `${many(count ?? 0, 'visit is', 'visits are')} waiting for your approval`,
  },
  sent_back: {
    icon: Undo2,
    tint: 'bg-badge-amber-bg text-badge-amber-fg',
    title: ({ count }) => `${many(count ?? 0, 'result was', 'results were')} sent back for correction`,
  },
  payment_details: {
    icon: CreditCard,
    tint: 'bg-badge-red-bg text-badge-red-fg',
    title: ({ by }) => `Payment details were changed by ${by ?? 'Laki Health'}`,
  },
}; // prettier-ignore

export function Notifications() {
  const { lab, permissions } = useLab();
  const isLocked = useStore(locked);
  const wide = useWide();
  const portal = usePortal();
  const [open, setOpen] = useState(false);
  const told = TOLD.some((p) => permissions.includes(p));
  const query = useQuery({ ...notificationsQuery(lab.id), enabled: told && !isLocked });
  const all = query.data?.data ?? [];
  const unread = all.filter((n) => n.unread).length;

  const trigger = (
    <button
      type="button"
      aria-label={unread > 0 ? `Notifications, ${String(unread)} unread` : 'Notifications'}
      className="relative grid size-10 shrink-0 place-items-center rounded-md border border-line hover:bg-sunken"
    >
      <Bell aria-hidden className="size-5" />
      {unread > 0 && (
        <span aria-hidden className="absolute top-2 right-2 size-2 rounded-full bg-danger" />
      )}
    </button>
  );
  const change = (next: boolean): void => {
    setOpen(next);
    if (next && told) void query.refetch();
  };
  const panel = (Title: ElementOf, Close: ElementOf) => (
    <Panel
      all={all}
      problem={query.error !== null && !query.data}
      loading={told && query.isPending}
      title={<Title className="text-h2 flex-1">Notifications</Title>}
      close={
        <Close
          aria-label="Close"
          className="grid size-9 place-items-center rounded-sm text-muted hover:bg-sunken"
        >
          <X aria-hidden className="size-5" />
        </Close>
      }
      onLeave={() => {
        setOpen(false);
      }}
    />
  );
  if (!wide) {
    return (
      <RadixDialog.Root open={open} onOpenChange={change}>
        <RadixDialog.Trigger asChild>{trigger}</RadixDialog.Trigger>
        <RadixDialog.Portal container={portal}>
          <RadixDialog.Content
            aria-describedby={undefined}
            className="fixed inset-0 z-30 flex flex-col bg-surface"
          >
            {panel(RadixDialog.Title, RadixDialog.Close)}
          </RadixDialog.Content>
        </RadixDialog.Portal>
      </RadixDialog.Root>
    );
  }
  return (
    <Popover.Root open={open} onOpenChange={change}>
      <Popover.Trigger asChild>{trigger}</Popover.Trigger>
      <Popover.Portal container={portal}>
        <Popover.Content
          align="end"
          sideOffset={8}
          aria-label="Notifications"
          className="z-20 flex max-h-[min(640px,calc(100vh-96px))] w-[420px] flex-col rounded-lg border border-line bg-surface shadow-lg"
        >
          {panel('h2', Popover.Close)}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
type ElementOf = typeof RadixDialog.Title | typeof RadixDialog.Close | typeof Popover.Close | 'h2';

function Panel({
  all,
  problem,
  loading,
  title,
  close,
  onLeave,
}: {
  readonly all: readonly Notification[];
  readonly problem: boolean;
  readonly loading: boolean;
  readonly title: ReactNode;
  readonly close: ReactNode;
  readonly onLeave: () => void;
}) {
  const { lab, permissions } = useLab();
  const client = useQueryClient();
  const [only, setOnly] = useState(false);
  const [failed, setFailed] = useState(false);
  const unread = all.filter((n) => n.unread);
  const shown = only ? unread : all;
  // How many are abnormal is about results, so the bench says it (results.approve).
  const bench = useQuery({
    ...benchOverviewQuery(lab.id),
    enabled: permissions.includes('results.approve') && all.some((n) => n.kind === 'to_approve'),
  });
  const abnormal = bench.data?.approval?.abnormal ?? 0;

  const read = async (seen: readonly Notification[]): Promise<void> => {
    setFailed(false);
    try {
      await markRead(lab.id, seen.filter((n) => n.unread)); // prettier-ignore
      await client.invalidateQueries({ queryKey: notificationsQuery(lab.id).queryKey });
    } catch {
      setFailed(true);
    }
  };
  return (
    <>
      <div className="flex items-center gap-2 border-b border-line py-3 pr-3 pl-5">
        {title}
        {unread.length > 0 && lab.status !== 'suspended' && (
          <button type="button" className={textLink} onClick={() => void read(unread)}>
            Mark all as read
          </button>
        )}
        {close}
      </div>
      <div role="group" aria-label="Show" className="mx-5 mt-3 flex rounded-md bg-sunken p-1">
        {[false, true].map((v) => (
          <button
            key={String(v)}
            type="button"
            aria-pressed={only === v}
            onClick={() => {
              setOnly(v);
            }}
            className="h-8 flex-1 rounded-sm px-4 font-medium text-muted aria-pressed:bg-surface aria-pressed:text-ink aria-pressed:shadow-sm"
          >
            {v ? `Unread (${String(unread.length)})` : 'All'}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-2">
        {problem && <ErrorNote>We couldn&apos;t load your notifications. Try again.</ErrorNote>}
        {failed && <ErrorNote>We couldn&apos;t mark these as read. Try again.</ErrorNote>}
        {loading && <p className="py-6 text-muted">Loading…</p>}
        {!problem && !loading && shown.length === 0 && (
          <p className="py-6 text-muted">
            {only ? 'Nothing unread.' : 'Nothing to tell you right now.'}
          </p>
        )}
        <ul>
          {shown.map((n) => {
            const { icon: Icon, tint, title: say } = LOOKS[n.kind];
            return (
              <li
                key={`${n.kind} ${n.at}`}
                className="flex gap-3 border-b border-line py-3 last:border-0"
              >
                <span
                  aria-hidden
                  className={`grid size-9 shrink-0 place-items-center rounded-md ${tint}`}
                >
                  <Icon className="size-5" />
                </span>
                <div className="flex min-w-0 flex-1 flex-col items-start gap-1">
                  <p className={n.unread ? 'font-semibold' : ''}>{say(n)}</p>
                  <p className="text-small text-muted">
                    {timeAgo(n.at)}
                    {n.kind === 'to_approve' &&
                      abnormal > 0 &&
                      ` · ${String(abnormal)} with abnormal results`}
                  </p>
                  <Action
                    kind={n.kind}
                    onOpen={() => {
                      if (n.unread && lab.status !== 'suspended') void read([n]);
                      onLeave();
                    }}
                  />
                </div>
                {n.unread && (
                  <span className="mt-2 size-2 shrink-0 rounded-full bg-primary">
                    <span className="sr-only">Unread</span>
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      </div>
      <p className="text-small border-t border-line px-5 py-3 text-subtle">
        Notifications never show patient names or results. Older than {NOTIFICATION_DAYS} days are
        cleared.
      </p>
    </>
  );
}

function Action({
  kind,
  onOpen,
}: {
  readonly kind: Notification['kind'];
  readonly onOpen: () => void;
}) {
  const params = { labSlug: useLab().lab.slug };
  const own = { params, className: textLink, onClick: onOpen };
  switch (kind) {
    case 'to_check':
      return <Link to="/l/$labSlug/approvals" search={{ show: 'check' }} {...own}>Open approvals</Link>; // prettier-ignore
    case 'to_approve':
      return <Link to="/l/$labSlug/approvals" search={{ show: 'approve' }} {...own}>Open approvals</Link>; // prettier-ignore
    case 'sent_back':
      return <Link to="/l/$labSlug/workbench" search={{ show: 'returned' }} {...own}>Open Returned</Link>; // prettier-ignore
    case 'payment_details':
      return <Link to="/l/$labSlug/settings/payments" {...own}>Review</Link>; // prettier-ignore
  }
}
