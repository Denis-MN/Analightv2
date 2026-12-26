import { LoaderCircle } from 'lucide-react';
import type { ComponentProps } from 'react';

const VARIANTS = {
  primary: 'bg-primary text-on-primary not-disabled:hover:bg-primary-hover',
  secondary: 'border border-line-strong bg-surface text-ink not-disabled:hover:bg-sunken',
  danger: 'bg-danger text-on-primary',
  dangerOutline: 'border border-danger bg-surface text-danger not-disabled:hover:bg-badge-red-bg',
} as const;

const SHAPE =
  'inline-flex h-(--control-height) items-center justify-center gap-2 rounded-sm px-4 font-medium pointer-coarse:h-(--control-height-touch)';

export const buttonClass = (variant: keyof typeof VARIANTS): string =>
  `${SHAPE} ${VARIANTS[variant]}`;

export interface ButtonProps extends ComponentProps<'button'> {
  readonly variant?: keyof typeof VARIANTS;
  /** Shows a spinner over the label, so the button keeps its width. */
  readonly busy?: boolean;
}

export function Button({
  variant = 'primary',
  busy = false,
  disabled,
  type = 'button',
  className = '',
  children,
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled === true || busy}
      aria-busy={busy || undefined}
      className={`relative disabled:opacity-60 ${buttonClass(variant)} ${className}`}
      {...rest}
    >
      <span className={busy ? 'opacity-0' : undefined}>{children}</span>
      {busy && (
        <span className="absolute inset-0 grid place-items-center">
          <LoaderCircle aria-hidden className="size-5 animate-spin" />
        </span>
      )}
    </button>
  );
}

export function LinkButton({
  className = '',
  type = 'button',
  danger = false,
  ...rest
}: ComponentProps<'button'> & { readonly danger?: boolean }) {
  return (
    <button
      type={type}
      className={`rounded-sm font-medium underline-offset-2 not-disabled:hover:underline disabled:opacity-60 ${danger ? 'text-danger' : 'text-primary'} ${className}`}
      {...rest}
    />
  );
}
