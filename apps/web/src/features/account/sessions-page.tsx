// A-01 Devices and sessions. REQ-ACC-18, ACC-19. No places or addresses are shown.
import { endMySession, logoutOthers } from '@labflow/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Laptop, Smartphone } from 'lucide-react';
import { useState } from 'react';
import { call } from '../../shared/lib/api.js';
import { actionError } from '../../shared/lib/step-up.js';
import { Button, LinkButton } from '../../shared/ui/button.js';
import { Badge, Card, ErrorNote } from '../../shared/ui/surface.js';
import { toast } from '../../shared/ui/toast.js';
import { deviceName, isPhone, sessionsQuery, timeText, type Session } from './data.js';

export function AccountSessions() {
  const client = useQueryClient();
  const now = useQuery(sessionsQuery);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const sessions = now.data;

  const run = async (action: () => Promise<unknown>, done: string): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await action();
      toast(done);
    } catch (e) {
      setError(actionError(e));
    } finally {
      // Also after an error: the device may have signed out by itself.
      await client.invalidateQueries({ queryKey: sessionsQuery.queryKey });
      setBusy(false);
    }
  };

  return (
    <Card
      title="Where you're signed in"
      end={
        <Button
          variant="secondary"
          disabled={busy || !sessions?.some((s) => !s.current)}
          onClick={() => void run(() => call(logoutOthers), 'Your other devices are signed out')}
        >
          Sign out everywhere else
        </Button>
      }
    >
      <p className="text-muted">Each session ends by itself after 12 hours.</p>
      {error && <ErrorNote>{error}</ErrorNote>}
      {sessions ? (
        <div className="relative overflow-x-auto">
          <table className="w-full min-w-[640px] text-left">
            <thead>
              <tr className="border-b border-line text-muted">
                {['Device', 'Last lab', 'Signed in', 'Last active'].map((h) => (
                  <th key={h} scope="col" className="py-2 pr-4 font-medium">
                    {h}
                  </th>
                ))}
                <th scope="col">
                  <span className="sr-only">Action</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {sessions.map((s) => (
                <Row
                  key={s.id}
                  session={s}
                  busy={busy}
                  onSignOut={(name) =>
                    void run(
                      () => call(endMySession, { params: { sessionId: s.id } }),
                      `${name} is signed out`,
                    )
                  }
                />
              ))}
            </tbody>
          </table>
        </div>
      ) : now.error ? (
        <>
          <ErrorNote>{actionError(now.error)}</ErrorNote>
          <Button className="self-start" onClick={() => void now.refetch()}>
            Try again
          </Button>
        </>
      ) : (
        <p role="status" className="text-muted">
          Loading devices…
        </p>
      )}
      <p className="text-subtle">
        Places are not shown, only devices. Don't recognise one? Sign it out, then change your
        password.
      </p>
    </Card>
  );
}

function Row({
  session: s,
  busy,
  onSignOut,
}: {
  readonly session: Session;
  readonly busy: boolean;
  readonly onSignOut: (name: string) => void;
}) {
  const name = deviceName(s.userAgent);
  const Icon = isPhone(s.userAgent) ? Smartphone : Laptop;
  return (
    <tr className="border-b border-line align-top last:border-0">
      <td className="py-3 pr-4">
        <span className="flex gap-3">
          <Icon aria-hidden className="size-5 shrink-0 text-subtle" />
          <span className="flex flex-col items-start gap-1">
            <span className="font-medium">{name}</span>
            {(s.current || s.sharedComputer) && (
              <span className="flex flex-wrap gap-1">
                {s.current && <Badge tone="green">This device</Badge>}
                {s.sharedComputer && <Badge tone="neutral">Shared computer</Badge>}
              </span>
            )}
          </span>
        </span>
      </td>
      <td className="py-3 pr-4">{s.lastLab ?? 'None'}</td>
      <td className="py-3 pr-4 whitespace-nowrap">{timeText(s.createdAt)}</td>
      <td className="py-3 pr-4 whitespace-nowrap">
        {s.current ? 'Now' : timeText(s.lastActiveAt)}
      </td>
      <td className="py-3 text-right whitespace-nowrap">
        {!s.current && (
          <LinkButton
            disabled={busy}
            aria-label={`Sign out ${name}`}
            onClick={() => {
              onSignOut(name);
            }}
          >
            Sign out
          </LinkButton>
        )}
      </td>
    </tr>
  );
}
