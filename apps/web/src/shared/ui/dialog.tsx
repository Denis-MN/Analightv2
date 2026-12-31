// Dialogs and side sheets. They render inside the part of the page the lock
// screen hides (portal.tsx).
import { X } from 'lucide-react';
import { AlertDialog, Dialog as RadixDialog } from 'radix-ui';
import type { ReactNode } from 'react';
import { Button } from './button.js';
import { usePortal } from './portal.js';
import { ErrorNote } from './surface.js';

// Not Radix's Overlay: it adds a <style> tag, which our CSP blocks.
const Backdrop = () => <div aria-hidden className="fixed inset-0 z-30 bg-ink/40" />;

const PLACES = {
  small:
    'top-1/2 left-1/2 max-h-[calc(100vh-32px)] w-[440px] -translate-x-1/2 -translate-y-1/2 rounded-lg',
  amend:
    'top-1/2 left-1/2 max-h-[calc(100vh-32px)] w-[600px] -translate-x-1/2 -translate-y-1/2 rounded-lg',
  wide: 'top-1/2 left-1/2 max-h-[calc(100vh-32px)] w-[640px] -translate-x-1/2 -translate-y-1/2 rounded-lg',
  form: 'top-1/2 left-1/2 max-h-[calc(100vh-32px)] w-[680px] -translate-x-1/2 -translate-y-1/2 rounded-lg',
  // Results: the list of tests and the one being typed (W-08).
  entry:
    'top-1/2 left-1/2 max-h-[calc(100vh-32px)] w-[860px] -translate-x-1/2 -translate-y-1/2 rounded-lg',
  side: 'inset-y-0 right-0 w-[480px]',
  // Wide enough for a table. A dialog where there is no room beside it.
  sheet:
    'w-[760px] min-[1280px]:inset-y-0 min-[1280px]:right-0 max-[1279px]:top-1/2 max-[1279px]:left-1/2 max-[1279px]:max-h-[calc(100vh-32px)] max-[1279px]:-translate-x-1/2 max-[1279px]:-translate-y-1/2 max-[1279px]:rounded-lg',
  // The menu on phones.
  bottom: 'inset-x-0 bottom-0 max-h-[85vh] w-full max-w-none! rounded-t-lg',
} as const;
const FRAME =
  'fixed z-30 flex max-w-[calc(100vw-32px)] flex-col gap-5 overflow-y-auto bg-surface p-6 shadow-lg';

/** Render it only while it is open. A click outside does nothing, so typed work is safe. */
export function Dialog({
  title,
  description,
  place = 'small',
  onClose,
  children,
}: {
  readonly title: string;
  readonly description?: ReactNode;
  readonly place?: keyof typeof PLACES;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const portal = usePortal();
  return (
    <RadixDialog.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <RadixDialog.Portal container={portal}>
        <Backdrop />
        <RadixDialog.Content
          {...(description === undefined ? { 'aria-describedby': undefined } : {})}
          onInteractOutside={(event) => {
            event.preventDefault();
          }}
          className={`${FRAME} ${PLACES[place]}`}
        >
          <div className="flex flex-col gap-1 pr-10">
            <RadixDialog.Title className="text-h2 break-words">{title}</RadixDialog.Title>
            {description !== undefined && (
              <RadixDialog.Description className="text-muted">
                {description}
              </RadixDialog.Description>
            )}
          </div>
          {children}
          <RadixDialog.Close
            aria-label="Close"
            className="absolute top-4 right-4 grid size-9 place-items-center rounded-sm text-muted hover:bg-sunken"
          >
            <X aria-hidden className="size-5" />
          </RadixDialog.Close>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}

/** Asks before something that is hard to take back. */
export function ConfirmDialog({
  title,
  text,
  confirm,
  cancel = 'Cancel',
  danger = false,
  busy = false,
  error = null,
  onConfirm,
  onCancel,
}: {
  readonly title: string;
  readonly text: string;
  readonly confirm: string;
  readonly cancel?: string;
  readonly danger?: boolean;
  readonly busy?: boolean;
  readonly error?: string | null;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}) {
  const portal = usePortal();
  return (
    <AlertDialog.Root open>
      <AlertDialog.Portal container={portal}>
        <Backdrop />
        <AlertDialog.Content onEscapeKeyDown={onCancel} className={`${FRAME} ${PLACES.small}`}>
          <AlertDialog.Title className="text-h2 break-words">{title}</AlertDialog.Title>
          <AlertDialog.Description className="break-words text-muted">
            {text}
          </AlertDialog.Description>
          {error && <ErrorNote>{error}</ErrorNote>}
          <div className="flex justify-end gap-2">
            <AlertDialog.Cancel asChild>
              <Button variant="secondary" onClick={onCancel}>
                {cancel}
              </Button>
            </AlertDialog.Cancel>
            <Button variant={danger ? 'danger' : 'primary'} busy={busy} onClick={onConfirm}>
              {confirm}
            </Button>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
