// Cancel and Save, and the question before unsaved changes are lost.
import { useBlocker } from '@tanstack/react-router';
import { Button } from './button.js';
import { ConfirmDialog } from './dialog.js';

export function SaveRow({
  dirty,
  blocked = false,
  busy,
  onCancel,
  note,
  label = 'Save',
}: {
  readonly dirty: boolean;
  /** What is chosen can't be saved yet, and the page says why. */
  readonly blocked?: boolean;
  readonly busy: boolean;
  readonly onCancel: () => void;
  /** At the left, for example who changed the page last. */
  readonly note?: string | null;
  readonly label?: string;
}) {
  // A session that ended goes to sign in without a question: nothing can be saved.
  const leaving = useBlocker({
    shouldBlockFn: ({ next }) => dirty && !next.pathname.startsWith('/login'),
    enableBeforeUnload: () => dirty,
    withResolver: true,
  });
  return (
    <>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {note && <p className="mr-auto text-subtle">{note}</p>}
        <Button variant="secondary" disabled={!dirty || busy} onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" busy={busy} disabled={!dirty || blocked}>
          {label}
        </Button>
      </div>
      {leaving.status === 'blocked' && (
        <ConfirmDialog
          title="Leave without saving?"
          text="Your changes on this page are not saved yet."
          confirm="Leave"
          cancel="Stay on this page"
          danger
          onConfirm={leaving.proceed}
          onCancel={leaving.reset}
        />
      )}
    </>
  );
}
