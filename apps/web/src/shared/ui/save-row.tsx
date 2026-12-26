// Cancel and Save, and the question before unsaved changes are lost.
import { useBlocker } from '@tanstack/react-router';
import { Button } from './button.js';
import { ConfirmDialog } from './dialog.js';

export function SaveRow({
  dirty,
  busy,
  onCancel,
}: {
  readonly dirty: boolean;
  readonly busy: boolean;
  readonly onCancel: () => void;
}) {
  // A session that ended goes to sign in without a question: nothing can be saved.
  const leaving = useBlocker({
    shouldBlockFn: ({ next }) => dirty && !next.pathname.startsWith('/login'),
    enableBeforeUnload: () => dirty,
    withResolver: true,
  });
  return (
    <>
      <div className="flex justify-end gap-2">
        <Button variant="secondary" disabled={!dirty || busy} onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" busy={busy} disabled={!dirty}>
          Save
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
