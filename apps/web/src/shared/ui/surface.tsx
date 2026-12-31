import { PRODUCT_NAME } from '@labflow/contracts';
import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { initials } from '../lib/labels.js';
import { buttonClass } from './button.js';

export const textLink = 'rounded-sm font-medium text-primary underline-offset-2 hover:underline';

/** A link that looks like a button, for when it only goes somewhere. */
export function ButtonLink({
  to,
  variant = 'primary',
  children,
}: {
  readonly to: '/labs' | '/login' | '/forgot-password' | '/account/profile';
  readonly variant?: 'primary' | 'secondary';
  readonly children: ReactNode;
}) {
  return (
    <Link to={to} replace className={buttonClass(variant)}>
      {children}
    </Link>
  );
}

/** The files in public/brand are Design's, used as they are (docs/design/brand). */
export function Logo({ size = 'h-7' }: { readonly size?: 'h-6' | 'h-7' }) {
  return (
    <img
      src="/brand/laki-health-logo-horizontal-colour.svg"
      alt={PRODUCT_NAME}
      width={900}
      height={150}
      className={`w-auto ${size}`}
    />
  );
}

/** The centred card used before someone is inside a lab. */
export function CardPage({
  children,
  below,
  width = 'max-w-[420px]',
}: {
  readonly children: ReactNode;
  readonly below?: ReactNode;
  readonly width?: string;
}) {
  return (
    <main className="flex min-h-full flex-col items-center justify-center gap-6 px-4 py-8">
      <div className="flex justify-center">
        <Logo />
      </div>
      <div
        className={`flex w-full flex-col gap-5 rounded-lg border border-line bg-surface p-8 shadow-sm ${width}`}
      >
        {children}
      </div>
      {below && <div className="max-w-[420px] text-center text-muted">{below}</div>}
    </main>
  );
}

/** A message a screen reader reads out as soon as it appears. */
export function ErrorNote({ children }: { readonly children: ReactNode }) {
  return (
    <p role="alert" className="rounded-sm bg-badge-red-bg px-3 py-2 text-badge-red-fg">
      {children}
    </p>
  );
}

export function GoodNote({ children }: { readonly children: ReactNode }) {
  return (
    <p role="status" className="rounded-sm bg-badge-green-bg px-3 py-2 text-badge-green-fg">
      {children}
    </p>
  );
}

/** Something to know before going on. Not an error. */
export function WarnNote({ children }: { readonly children: ReactNode }) {
  return <p className="rounded-sm bg-badge-amber-bg px-3 py-2 text-badge-amber-fg">{children}</p>;
}

export function QuietNote({ children }: { readonly children: ReactNode }) {
  return <p className="rounded-sm bg-sunken px-3 py-2 text-muted">{children}</p>;
}

export function Badge({
  tone,
  children,
}: {
  readonly tone: 'red' | 'amber' | 'green' | 'blue' | 'violet' | 'teal' | 'neutral';
  readonly children: ReactNode;
}) {
  const tones = {
    red: 'bg-badge-red-bg text-badge-red-fg',
    amber: 'bg-badge-amber-bg text-badge-amber-fg',
    green: 'bg-badge-green-bg text-badge-green-fg',
    blue: 'bg-badge-blue-bg text-badge-blue-fg',
    violet: 'bg-badge-violet-bg text-badge-violet-fg',
    teal: 'bg-badge-teal-bg text-badge-teal-fg',
    neutral: 'bg-badge-neutral-bg text-badge-neutral-fg',
  } as const;
  return (
    <span className={`text-small inline-block rounded-full px-2 py-1 ${tones[tone]}`}>
      {children}
    </span>
  );
}

/** A white card on a workspace page. */
export function Card({
  title,
  end,
  children,
}: {
  readonly title: string;
  /** On the title row, at the right. */
  readonly end?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-5 rounded-lg border border-line bg-surface p-6 shadow-sm">
      {end === undefined ? (
        <h2 className="text-h3">{title}</h2>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-h3">{title}</h2>
          {end}
        </div>
      )}
      {children}
    </section>
  );
}

/** Stands in for a logo or a photo. */
export function InitialsTile({
  name,
  round = false,
  size = 'size-9',
}: {
  readonly name: string;
  readonly round?: boolean;
  readonly size?: string;
}) {
  return (
    <span
      aria-hidden
      className={`grid shrink-0 place-items-center bg-primary-subtle font-semibold text-primary-strong ${size} ${round ? 'rounded-full' : 'rounded-md'}`}
    >
      {initials(name)}
    </span>
  );
}
