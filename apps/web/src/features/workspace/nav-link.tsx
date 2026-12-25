// One item of the main navigation (S-01). Below 1024px only its icon shows, so
// the name comes up on hover, on keyboard focus, and on a long press.
import { Link } from '@tanstack/react-router';
import { Tooltip } from 'radix-ui';
import { useEffect, useRef, useState } from 'react';
import { usePortal } from '../../shared/ui/portal.js';
import type { visibleItems } from './navigation.js';

const LONG_PRESS_MS = 500;

export function NavLink({
  item,
  labSlug,
}: {
  readonly item: ReturnType<typeof visibleItems>[number];
  readonly labSlug: string;
}) {
  const portal = usePortal();
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const touching = useRef(false);
  const held = useRef(false);

  const release = (): void => {
    clearTimeout(timer.current);
    touching.current = false;
    if (held.current) setOpen(false);
  };
  useEffect(
    () => () => {
      clearTimeout(timer.current);
    },
    [],
  );

  return (
    <Tooltip.Root open={open} onOpenChange={setOpen}>
      <Tooltip.Trigger asChild>
        <Link
          to={`/l/$labSlug/${item.key}` as '/l/$labSlug/dashboard'}
          params={{ labSlug }}
          // Focus from the keyboard shows the name. Focus left by a touch or a click doesn't.
          onFocus={(e) => {
            if (!e.currentTarget.matches(':focus-visible')) e.preventDefault();
          }}
          onPointerDown={(e) => {
            held.current = false;
            if (e.pointerType !== 'touch') return;
            touching.current = true;
            timer.current = setTimeout(() => {
              held.current = true;
              setOpen(true);
            }, LONG_PRESS_MS);
          }}
          onPointerUp={release}
          onPointerCancel={release}
          // The browser's own long press menu would cover the name.
          onContextMenu={(e) => {
            if (touching.current) e.preventDefault();
          }}
          // A long press only asks for the name. It doesn't go there.
          onClick={(e) => {
            if (held.current) e.preventDefault();
            held.current = false;
          }}
          className="group flex h-[38px] items-center gap-3 rounded-sm px-3 font-medium select-none [-webkit-touch-callout:none] hover:bg-sunken aria-[current=page]:bg-accent-subtle aria-[current=page]:font-semibold aria-[current=page]:text-on-accent max-md:border-t-2 max-md:border-transparent max-md:aria-[current=page]:border-primary"
        >
          <item.icon
            aria-hidden
            className="size-5 shrink-0 text-subtle group-aria-[current=page]:text-accent-strong max-md:group-aria-[current=page]:text-primary"
          />
          <span className="max-lg:sr-only">{item.label}</span>
        </Link>
      </Tooltip.Trigger>
      <Tooltip.Portal container={portal}>
        <Tooltip.Content
          side="top"
          sideOffset={6}
          collisionPadding={8}
          className="text-small z-20 rounded-sm bg-ink px-2 py-1 text-surface lg:hidden"
        >
          {item.label}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}
