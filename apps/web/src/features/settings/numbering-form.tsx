// W-23 Numbering. REQ-SET-04, D-11.
import { PATIENT_PREFIX, updateNumberingSettings, PRODUCT_NAME } from '@labflow/contracts';
import { Lock } from 'lucide-react';
import { useState, type SyntheticEvent } from 'react';
import { call } from '../../shared/lib/api.js';
import { Field } from '../../shared/ui/field.js';
import { SaveRow } from '../../shared/ui/save-row.js';
import { Card } from '../../shared/ui/surface.js';
import { lastChanged, numberingQuery, type NumberingSettings } from './data.js';
import { useSave } from './save.js';

const RULE = 'Use 2 to 5 letters, A to Z.';

function Fixed({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <Field
      label={label}
      value={value}
      hint={hint}
      disabled
      className="font-mono"
      adornment={<Lock aria-hidden className="size-4 text-muted" />}
    />
  );
}

export function NumberingForm({
  labId,
  saved,
  readOnly,
}: {
  readonly labId: string;
  readonly saved: NumberingSettings;
  readonly readOnly: boolean;
}) {
  const start = saved.patientPrefix ?? '';
  const [prefix, setPrefix] = useState(start);
  const [error, setError] = useState<string | null>(null);
  const { save, busy, problem } = useSave({
    queryKey: numberingQuery(labId).queryKey,
    send: (patientPrefix: string) =>
      call(updateNumberingSettings, {
        params: { labId },
        body: { version: saved.version, patientPrefix },
      }),
  });
  const editable = !readOnly && !saved.locked;

  const submit = async (event: SyntheticEvent): Promise<void> => {
    event.preventDefault();
    if (busy || !editable) return;
    if (!PATIENT_PREFIX.test(prefix)) {
      setError(RULE);
      return;
    }
    if ((await save(prefix)).length > 0) setError(RULE);
  };

  // Before the first patient the next ID follows what is typed.
  const nextPatient = saved.locked
    ? (saved.next.patient ?? '')
    : PATIENT_PREFIX.test(prefix)
      ? `${prefix}-0001`
      : '';
  const yearly = 'Numbering starts again on 1 January.';
  return (
    <form className="flex flex-col gap-5" noValidate onSubmit={(e) => void submit(e)}>
      <Card title="Patient IDs">
        {problem}
        {editable ? (
          <Field
            label="Patient ID prefix"
            hint="2 to 5 letters. No other lab can have the same one."
            error={error}
            value={prefix}
            maxLength={5}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            className="font-mono"
            onChange={(e) => {
              setPrefix(e.target.value.toUpperCase());
              setError(null);
            }}
          />
        ) : (
          <Fixed label="Patient ID prefix" value={start} />
        )}
        <Fixed label="Next patient ID" value={nextPatient} />
        <p className="rounded-sm bg-sunken px-3 py-2">
          {saved.locked
            ? 'The prefix is fixed, because patients already have IDs with it on reports and invoices.'
            : 'Once your first patient is registered, the prefix is fixed. It is then on their reports and invoices.'}
        </p>
      </Card>
      <Card title="Invoices and reports">
        <Fixed label="Next invoice" value={saved.next.invoice} hint={yearly} />
        <Fixed label="Next provider invoice" value={saved.next.providerInvoice} hint={yearly} />
        <Fixed label="Next report" value={saved.next.report} hint={yearly} />
        <p className="text-subtle">
          {PRODUCT_NAME} gives out these numbers in order, without gaps. Nobody can edit them.
        </p>
      </Card>
      {editable && (
        <SaveRow
          dirty={prefix !== start}
          busy={busy}
          note={lastChanged(saved)}
          onCancel={() => {
            setPrefix(start);
            setError(null);
          }}
        />
      )}
    </form>
  );
}
