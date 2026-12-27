// "Import CSV" on W-17: choose a file, check it, done. REQ-CAT-06, D-110. The
// server reads and checks the file, and nothing is saved while a row is wrong.
import {
  checkCatalogImport,
  IMPORT_LIMITS,
  IMPORT_TEMPLATE,
  importCatalog,
  type AnswerOf,
} from '@labflow/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { CircleCheck, Upload } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { call, isApiError } from '../../shared/lib/api.js';
import { base64Of } from '../../shared/lib/files.js';
import { actionError, withFreshCode } from '../../shared/lib/step-up.js';
import { catalogueKey, testsLabel, type ActiveLab } from '../../shared/data/catalogue.js';
import { Button } from '../../shared/ui/button.js';
import { Dialog } from '../../shared/ui/dialog.js';
import { Checkbox } from '../../shared/ui/field.js';
import { Badge, ErrorNote, textLink } from '../../shared/ui/surface.js';

type Checked = AnswerOf<typeof checkCatalogImport>;
type Row = Checked['rows'][number];
type Done = AnswerOf<typeof importCatalog>;

const STEPS = ['Choose file', 'Check', 'Done'] as const;
const ROWS = 100;
const TEMPLATE = `data:text/csv;charset=utf-8,${encodeURIComponent(IMPORT_TEMPLATE)}`;

/** What can be told before the file is sent. */
export function fileProblem(file: Pick<File, 'name' | 'size'>): string | null {
  if (!/\.csv$/i.test(file.name)) return 'Choose a file that ends in .csv.';
  if (file.size === 0) return 'The file is empty.';
  if (file.size > IMPORT_LIMITS.bytes) return 'The file is over 1 MB. Split it into smaller files.';
  return null;
}
/** The name as the audit log takes it: one line, no characters nobody can see. */
export const plainName = (name: string): string =>
  name
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '')
    .trim()
    .slice(-IMPORT_LIMITS.fileName)
    .trim() || 'file.csv';

export function ImportSheet({
  lab,
  onSee,
  onClose,
}: {
  readonly lab: ActiveLab['lab'];
  /** Show only these tests in the list. */
  readonly onSee: (ids: readonly string[]) => void;
  readonly onClose: () => void;
}) {
  const client = useQueryClient();
  const [file, setFile] = useState<{ name: string; content: string } | null>(null);
  const [update, setUpdate] = useState(false);
  const [checked, setChecked] = useState<Checked | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const step = done ? 2 : checked ? 1 : 0;

  // Each step replaces the last one, so the focus goes to where it starts.
  const top = useRef<HTMLOListElement>(null);
  const shown = useRef(step);
  useEffect(() => {
    if (shown.current !== step) top.current?.focus();
    shown.current = step;
  }, [step]);

  const choose = async (chosen: File | undefined): Promise<void> => {
    if (!chosen) return;
    const wrong = fileProblem(chosen);
    setProblem(wrong);
    setFile(null);
    if (wrong !== null) return;
    try {
      setFile({ name: chosen.name, content: await base64Of(chosen) });
    } catch {
      setProblem('The file could not be read. Choose it again.');
    }
  };
  const again = (): void => {
    setChecked(null);
    setFile(null);
    setProblem(null);
  };
  const run = async (work: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      await work();
    } catch (error) {
      const field = isApiError(error, 'VALIDATION_FAILED') ? error.fields[0] : undefined;
      setProblem(field?.pointer === '/body/file' ? field.message : actionError(error));
      if (isApiError(error, 'CATALOG_IMPORT_CHANGED')) {
        setChecked(null);
        void client.invalidateQueries({ queryKey: catalogueKey(lab.id) });
      }
    } finally {
      setBusy(false);
    }
  };
  const check = () =>
    run(async () => {
      if (!file) {
        setProblem('Choose a CSV file first.');
        return;
      }
      setChecked(
        await call(checkCatalogImport, {
          params: { labId: lab.id },
          body: { file: file.content, update },
        }),
      );
    });
  const save = (file_: NonNullable<typeof file>, { added, updated }: Checked) =>
    run(async () => {
      const answer = await withFreshCode(
        'Importing tests needs a fresh code from your authenticator app.',
        () =>
          call(importCatalog, {
            params: { labId: lab.id },
            body: {
              file: file_.content,
              fileName: plainName(file_.name),
              update,
              added,
              updated,
            },
          }),
      );
      setDone(answer);
      void client.invalidateQueries({ queryKey: catalogueKey(lab.id) });
    });

  return (
    <Dialog
      title="Import CSV"
      place="sheet"
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <ol
        ref={top}
        tabIndex={-1}
        aria-label="Steps"
        className="flex flex-wrap gap-x-5 gap-y-1 outline-none"
      >
        {STEPS.map((name, i) => (
          <li
            key={name}
            aria-current={i === step ? 'step' : undefined}
            className={i === step ? 'font-semibold' : 'text-muted'}
          >
            {i + 1} {name}
          </li>
        ))}
      </ol>
      {done ? (
        <>
          <p role="status" className="flex items-center gap-2 font-medium">
            <CircleCheck aria-hidden className="size-5 shrink-0 text-success" />
            {testsLabel(done.added)} added, {done.updated} updated.
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="secondary" onClick={onClose}>
              Close
            </Button>
            <Button
              onClick={() => {
                onSee(done.ids);
              }}
            >
              See them
            </Button>
          </div>
        </>
      ) : checked && file ? (
        <>
          <p className="break-words text-muted">{file.name}. Nothing is saved yet.</p>
          <Preview checked={checked} />
          {problem && <ErrorNote>{problem}</ErrorNote>}
          <div className="flex flex-wrap justify-end gap-2">
            {checked.wrong > 0 ? (
              <Button onClick={again}>Choose another file</Button>
            ) : (
              <>
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={() => {
                    setChecked(null);
                    setProblem(null);
                  }}
                >
                  Back
                </Button>
                <Button busy={busy} onClick={() => void save(file, checked)}>
                  Import {testsLabel(checked.rows.length)}
                </Button>
              </>
            )}
          </div>
        </>
      ) : (
        <ChooseFile
          name={file?.name ?? null}
          update={update}
          busy={busy}
          problem={problem}
          onChoose={(f) => void choose(f)}
          onUpdate={setUpdate}
          onCheck={() => void check()}
          onClose={onClose}
        />
      )}
    </Dialog>
  );
}

function ChooseFile({
  name,
  update,
  busy,
  problem,
  onChoose,
  onUpdate,
  onCheck,
  onClose,
}: {
  readonly name: string | null;
  readonly update: boolean;
  readonly busy: boolean;
  readonly problem: string | null;
  readonly onChoose: (file: File | undefined) => void;
  readonly onUpdate: (update: boolean) => void;
  readonly onCheck: () => void;
  readonly onClose: () => void;
}) {
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const hint = useId();
  return (
    <>
      <p>
        Add many tests at once from a spreadsheet saved as CSV.{' '}
        <a href={TEMPLATE} download="tests-template.csv" className={textLink}>
          Download the template
        </a>
      </p>
      <p className="text-muted">
        Reference ranges and packages are not imported. Add them in the editor afterwards.
      </p>
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => {
          setOver(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          if (!busy) onChoose(e.dataTransfer.files[0]);
        }}
        className={`flex flex-col items-center gap-3 rounded-md border border-dashed p-6 text-center ${over ? 'border-primary bg-primary-subtle' : 'border-line-strong'}`}
      >
        <p role="status" className={name === null ? 'text-muted' : 'max-w-full break-words'}>
          {name ?? 'Drop a CSV file, or choose one.'}
        </p>
        <input
          ref={input}
          type="file"
          accept=".csv,text/csv"
          className="hidden"
          aria-label="CSV file"
          onChange={(e) => {
            onChoose(e.target.files?.[0]);
            // So the same file can be chosen again once it is fixed.
            e.target.value = '';
          }}
        />
        <Button
          variant="secondary"
          aria-describedby={hint}
          disabled={busy}
          onClick={() => input.current?.click()}
        >
          <Upload aria-hidden className="mr-2 inline size-4" />
          {name === null ? 'Choose a file' : 'Choose another file'}
        </Button>
        <p id={hint} className="text-subtle">
          CSV saved as UTF-8, up to 1 MB and 2,000 rows.
        </p>
      </div>
      <div className="flex flex-col gap-1">
        <Checkbox
          label="Update tests whose code already exists"
          checked={update}
          disabled={busy}
          onChange={(e) => {
            onUpdate(e.target.checked);
          }}
        />
        {update && (
          <p className="text-muted">
            An empty cell leaves what the test has now. To clear something, use the editor.
          </p>
        )}
      </div>
      {problem && <ErrorNote>{problem}</ErrorNote>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="secondary" disabled={busy} onClick={onClose}>
          Cancel
        </Button>
        <Button busy={busy} onClick={onCheck}>
          Check file
        </Button>
      </div>
    </>
  );
}

const CELL = 'px-2 py-2 align-top first:pl-0 last:pr-0';

function Preview({ checked }: { readonly checked: Checked }) {
  const { added, updated, wrong } = checked;
  const [onlyWrong, setOnlyWrong] = useState(false);
  const [most, setMost] = useState(ROWS);
  const bad = checked.rows.filter((r) => r.status === 'error');
  const all = onlyWrong ? bad : [...bad, ...checked.rows.filter((r) => r.status !== 'error')];
  return (
    <>
      <ul aria-label="Summary" className="flex flex-wrap gap-2">
        <li>
          <Badge tone="green">{added} new</Badge>
        </li>
        <li>
          <Badge tone="blue">{updated === 1 ? '1 update' : `${String(updated)} updates`}</Badge>
        </li>
        {wrong > 0 && (
          <li>
            <Badge tone="red">{wrong} with errors</Badge>
          </li>
        )}
      </ul>
      {wrong > 0 && (
        <>
          <ErrorNote>
            {wrong === 1 ? 'Fix the row with errors' : `Fix the ${String(wrong)} rows with errors`}{' '}
            in your file, then choose it again. Nothing was saved.
          </ErrorNote>
          <Checkbox
            label="Only rows with errors"
            checked={onlyWrong}
            onChange={(e) => {
              setOnlyWrong(e.target.checked);
              setMost(ROWS);
            }}
          />
        </>
      )}
      <div className="relative overflow-x-auto">
        <table aria-label="Rows of the file" className="w-full min-w-[560px] text-left">
          <thead>
            <tr className="border-b border-line">
              {['Row', 'Code', 'Name', 'Category', 'Price', 'Status'].map((name) => (
                <th
                  key={name}
                  scope="col"
                  className={`text-small text-subtle ${CELL} ${name === 'Price' ? 'text-right' : ''}`}
                >
                  {name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {all.slice(0, most).map((r) => (
              <tr key={r.row} className="border-b border-line last:border-0">
                <td className={`font-mono ${CELL}`}>{r.row}</td>
                <td className={`font-mono font-semibold break-all ${CELL}`}>{r.code}</td>
                <td className={`break-words ${CELL}`}>{r.name}</td>
                <td className={`break-words ${CELL}`}>{r.category}</td>
                <td className={`text-right tabular-nums ${CELL}`}>{r.price}</td>
                <td className={`w-[38%] break-words ${CELL}`}>
                  <Status row={r} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p role="status" className="text-muted">
          Showing {Math.min(most, all.length)} of {all.length} {all.length === 1 ? 'row' : 'rows'}
        </p>
        {all.length > most && (
          <Button
            variant="secondary"
            onClick={() => {
              setMost(most + ROWS);
            }}
          >
            Show more
          </Button>
        )}
      </div>
    </>
  );
}

const Status = ({ row }: { readonly row: Row }) =>
  row.status === 'error' ? (
    <ul className="flex flex-col gap-1 text-danger">
      {row.problems.map((p) => (
        <li key={p.column}>{p.message}</li>
      ))}
    </ul>
  ) : row.status === 'new' ? (
    <Badge tone="green">New</Badge>
  ) : (
    <Badge tone="blue">Updates</Badge>
  );
