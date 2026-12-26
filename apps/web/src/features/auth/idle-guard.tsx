// S-06: watches for activity, warns 2 minutes before the lock, then locks.
// Runs on every signed-in page. Tabs share activity, so work in one tab keeps
// the others open.
import { me as meRoute } from '@labflow/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { AlertDialog } from 'radix-ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { call } from '../../shared/lib/api.js';
import { clock, idlePhase, keepAliveMs } from '../../shared/lib/idle.js';
import { locked, lockNow, meQuery } from '../../shared/lib/session.js';
import { onOtherTab, tellOtherTabs } from '../../shared/lib/tabs.js';
import { Button } from '../../shared/ui/button.js';
import { usePortal } from '../../shared/ui/portal.js';

const ACTIVITY = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'] as const;

export function IdleGuard({ limitMs }: { readonly limitMs: number }) {
  const client = useQueryClient();
  const portal = usePortal();
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);
  const last = useRef(0);
  const lastTold = useRef(0);
  const warning = useRef(false);

  const keepAlive = useCallback(async (): Promise<void> => {
    lastTold.current = Date.now();
    tellOtherTabs({ kind: 'activity', at: lastTold.current });
    try {
      const answer = await call(meRoute);
      client.setQueryData(meQuery.queryKey, answer);
      if (answer.session.state === 'locked') locked.set(true);
    } catch {
      // A lost session is handled in one place (app/session-events). Anything
      // else is a network problem; the next action will show it.
    }
  }, [client]);

  useEffect(() => {
    last.current = Date.now();
    lastTold.current = Date.now();
  }, []);
  useEffect(() => {
    const active = (): void => {
      // Once the warning shows, only its buttons count.
      if (warning.current || locked.get()) return;
      const now = Date.now();
      // The clock may have jumped (a laptop that slept): don't let the first
      // touch hide that the time ran out.
      if (idlePhase(last.current, now, limitMs).kind !== 'active') return;
      last.current = now;
      if (now - lastTold.current > keepAliveMs(limitMs)) void keepAlive();
    };
    const tick = (): void => {
      if (locked.get()) return;
      const phase = idlePhase(last.current, Date.now(), limitMs);
      warning.current = phase.kind === 'warning';
      setSecondsLeft(phase.kind === 'warning' ? phase.secondsLeft : null);
      if (phase.kind === 'expired') void lockNow();
    };
    for (const name of ACTIVITY) window.addEventListener(name, active, { passive: true });
    const timer = setInterval(tick, 1000);
    const stop = onOtherTab((event) => {
      if (event.kind === 'activity') last.current = Math.max(last.current, event.at);
      if (event.kind === 'unlocked') last.current = Date.now();
    });
    const unlocked = locked.subscribe(() => {
      if (!locked.get()) last.current = Date.now();
      setSecondsLeft(null);
      warning.current = false;
    });
    return () => {
      for (const name of ACTIVITY) window.removeEventListener(name, active);
      clearInterval(timer);
      stop();
      unlocked();
    };
  }, [keepAlive, limitMs]);

  const stay = (): void => {
    warning.current = false;
    last.current = Date.now();
    setSecondsLeft(null);
    void keepAlive();
  };

  return (
    <AlertDialog.Root open={secondsLeft !== null}>
      <AlertDialog.Portal container={portal}>
        {/* Not AlertDialog.Overlay: it adds a <style> tag, which our CSP blocks. */}
        <div aria-hidden className="fixed inset-0 z-30 bg-ink/40" />
        <AlertDialog.Content
          onEscapeKeyDown={stay}
          className="fixed top-1/2 left-1/2 z-30 flex w-[440px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 rounded-lg bg-surface p-6 shadow-lg"
        >
          <AlertDialog.Title className="text-h2">Still there?</AlertDialog.Title>
          <AlertDialog.Description className="text-muted">
            This screen locks in{' '}
            <span className="tabular font-mono font-medium text-ink">
              {clock(secondsLeft ?? 0)}
            </span>{' '}
            to protect patient data. Anything you were typing is kept.
          </AlertDialog.Description>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => void lockNow()}>
              Lock now
            </Button>
            <AlertDialog.Cancel asChild>
              <Button onClick={stay}>Stay signed in</Button>
            </AlertDialog.Cancel>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
