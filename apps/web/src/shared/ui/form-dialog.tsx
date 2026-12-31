// A form in a dialog, a side sheet, or a panel beside a list. Asks before typed
// work is lost.
import { useBlocker } from '@tanstack/react-router';
import { X } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode, type SyntheticEvent } from 'react';
import { Button } from './button.js';
import { ConfirmDialog, Dialog } from './dialog.js';
import { ErrorNote } from './surface.js';

export function LeaveDialog({
  onLeave,
  onStay,
}: {
  readonly onLeave: () => void;
  readonly onStay: () => void;
}) {
  return (
    <ConfirmDialog
      title="Leave without saving?"
      text="What you typed is not saved yet."
      confirm="Leave"
      cancel="Keep typing"
      danger
      onConfirm={onLeave}
      onCancel={onStay}
    />
  );
}

export function FormDialog({
  title,
  description,
  place = 'form',
  dirty,
  busy,
  problem,
  submitLabel,
  danger = false,
  closeLabel = submitLabel ? 'Cancel' : 'Close',
  errors,
  extra,
  onSubmit,
  onClose,
  children,
}: {
  readonly title: string;
  readonly description?: ReactNode;
  /** 'panel': on the page itself, so the list next to it can still be used. */
  readonly place?: 'small' | 'amend' | 'form' | 'side' | 'panel';
  readonly dirty: boolean;
  readonly busy: boolean;
  readonly problem: string | null;
  /** null: there is nothing to save. */
  readonly submitLabel: string | null;
  /** Saving takes something away for good. */
  readonly danger?: boolean;
  readonly closeLabel?: string;
  readonly errors: object;
  /** On the button row, at the left. */
  readonly extra?: ReactNode;
  readonly onSubmit: () => void;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const [asking, setAsking] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  // To the first field that needs work, once for each try. Fixing one field must
  // not move the person to another.
  const tried = useRef(false);
  useEffect(() => {
    const wrong = form.current?.querySelector<HTMLElement>('[aria-invalid=true],[data-wrong=true]');
    if (!tried.current || !wrong) return;
    tried.current = false;
    wrong.focus();
  }, [errors]);
  const close = (): void => {
    if (busy) return;
    if (dirty) setAsking(true);
    else onClose();
  };
  const content = (
    <>
      <form
        ref={form}
        noValidate
        className="flex flex-col gap-5"
        onSubmit={(event: SyntheticEvent) => {
          event.preventDefault();
          if (busy) return;
          tried.current = true;
          onSubmit();
        }}
        onChange={() => {
          tried.current = false;
        }}
      >
        {children}
        {problem && <ErrorNote>{problem}</ErrorNote>}
        <div className="flex flex-wrap justify-end gap-2">
          {extra && <div className="mr-auto">{extra}</div>}
          <Button variant="secondary" disabled={busy} onClick={close}>
            {closeLabel}
          </Button>
          {submitLabel && (
            <Button type="submit" variant={danger ? 'danger' : 'primary'} busy={busy}>
              {submitLabel}
            </Button>
          )}
        </div>
      </form>
      {asking && (
        <LeaveDialog
          onLeave={onClose}
          onStay={() => {
            setAsking(false);
          }}
        />
      )}
    </>
  );
  return place === 'panel' ? (
    <Panel title={title} description={description} dirty={dirty} onClose={close}>
      {content}
    </Panel>
  ) : (
    <Dialog
      title={title}
      place={place}
      onClose={close}
      {...(description === undefined ? {} : { description })}
    >
      {content}
    </Dialog>
  );
}

function Panel({
  title,
  description,
  dirty,
  onClose,
  children,
}: {
  readonly title: string;
  readonly description?: ReactNode;
  readonly dirty: boolean;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  // Into the panel when it opens, and back to where the person was when it closes.
  useEffect(() => {
    const from = document.activeElement;
    heading.current?.focus();
    return () => {
      if (document.activeElement === document.body && from instanceof HTMLElement) from.focus();
    };
  }, []);
  // A session that ended goes to sign in without a question: nothing can be saved.
  const leaving = useBlocker({
    shouldBlockFn: ({ next }) => dirty && !next.pathname.startsWith('/login'),
    enableBeforeUnload: () => dirty,
    withResolver: true,
  });
  return (
    <section
      aria-labelledby={id}
      className="relative flex w-[480px] shrink-0 flex-col gap-5 rounded-lg border border-line bg-surface p-6 shadow-sm"
    >
      <div className="flex flex-col gap-1 pr-10">
        <h2 id={id} ref={heading} tabIndex={-1} className="text-h2 break-words outline-none">
          {title}
        </h2>
        {description !== undefined && <p className="text-muted">{description}</p>}
      </div>
      {children}
      <button
        type="button"
        aria-label="Close"
        onClick={onClose}
        className="absolute top-4 right-4 grid size-9 place-items-center rounded-sm text-muted hover:bg-sunken"
      >
        <X aria-hidden className="size-5" />
      </button>
      {leaving.status === 'blocked' && (
        <LeaveDialog onLeave={leaving.proceed} onStay={leaving.reset} />
      )}
    </section>
  );
}
