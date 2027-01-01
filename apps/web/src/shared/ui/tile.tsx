import type { ReactNode } from 'react';

/** One figure with its name, for a <dl>. */
export function Tile({
  title,
  value,
  children,
}: {
  readonly title: string;
  readonly value: string;
  readonly children?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-lg border border-line bg-surface px-4 py-4 shadow-sm md:px-5">
      <dt className="text-muted">{title}</dt>
      <dd className="flex flex-wrap items-center gap-2">
        <span className="text-h2 break-all">{value}</span>
        {children}
      </dd>
    </div>
  );
}
export const TILES = 'grid grid-cols-2 gap-4 min-[1180px]:grid-cols-4';
