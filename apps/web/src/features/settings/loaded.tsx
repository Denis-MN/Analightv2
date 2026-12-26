import { useQuery, type QueryKey, type UseQueryOptions } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useKept } from '../../shared/lib/hooks.js';
import { actionError } from '../../shared/lib/step-up.js';
import { Button } from '../../shared/ui/button.js';
import { ErrorNote } from '../../shared/ui/surface.js';

/** What a settings page needs before it can show its form. */
export function Loaded<T, K extends QueryKey>({
  query,
  children,
}: {
  readonly query: UseQueryOptions<T, Error, T, K>;
  readonly children: (data: T) => ReactNode;
}) {
  const now = useQuery(query);
  const data = useKept(now.data);
  if (data !== undefined) return children(data);
  if (!now.error) {
    return (
      <p role="status" className="text-muted">
        Loading settings…
      </p>
    );
  }
  return (
    <>
      <ErrorNote>{actionError(now.error)}</ErrorNote>
      <Button className="self-start" onClick={() => void now.refetch()}>
        Try again
      </Button>
    </>
  );
}
