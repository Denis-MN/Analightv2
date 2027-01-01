// "Export CSV" (W-13, W-14, W-29). REQ-FIN-01, REQ-CMP-02. The API makes the file, asks for a
// fresh code and records it. Only on a wide screen: a phone is for looking (D-36).
import { useMutation } from '@tanstack/react-query';
import { useWide } from '../lib/hooks.js';
import { saveFile } from '../lib/save-file.js';
import { actionError, withFreshCode } from '../lib/step-up.js';
import { Button } from './button.js';
import { ErrorNote } from './surface.js';
import { toast } from './toast.js';

export function ExportButton({
  name,
  disabled = false,
  ask,
}: {
  /** Of the file, without .csv. Nothing about anyone. */
  readonly name: string;
  readonly disabled?: boolean;
  readonly ask: () => Promise<{ readonly csv: string; readonly rows: number }>;
}) {
  const wide = useWide();
  const save = useMutation({
    mutationFn: () => withFreshCode('Saving a file with lab data needs a fresh code.', ask),
    onSuccess: ({ csv, rows }) => {
      saveFile(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `${name}.csv`);
      toast(`Your file is ready. ${rows.toLocaleString('en-GB')} ${rows === 1 ? 'row' : 'rows'}.`);
    },
  });
  if (!wide) return null;
  const problem = save.error && actionError(save.error);
  return (
    <div className="flex flex-col items-start gap-2">
      <Button
        variant="secondary"
        busy={save.isPending}
        disabled={disabled}
        onClick={() => {
          save.mutate();
        }}
      >
        Export CSV
      </Button>
      {problem && <ErrorNote>{problem}</ErrorNote>}
    </div>
  );
}
