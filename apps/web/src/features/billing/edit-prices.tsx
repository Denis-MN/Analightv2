// "Edit prices" of one credit visit, before it is billed to its provider (W-34). REQ-PRV-04.
// This visit only, never the catalogue. Once it is on a provider invoice the prices stand.
import { setLinePrice } from '@labflow/contracts';
import { useRef, useState } from 'react';
import { amountOf, plainAmount } from '../../shared/data/billing.js';
import { priceLabel } from '../../shared/data/catalogue.js';
import type { BillableVisit } from '../../shared/data/provider-billing.js';
import { call } from '../../shared/lib/api.js';
import { withFreshCode } from '../../shared/lib/step-up.js';
import { Field } from '../../shared/ui/field.js';
import { FormDialog } from '../../shared/ui/form-dialog.js';
import { useChange } from './change.js';

const FREE = 'This leaves nothing to pay, so it needs a fresh code from your authenticator app.';

export function EditPricesDialog({
  labId,
  visit,
  onClose,
}: {
  readonly labId: string;
  readonly visit: BillableVisit;
  readonly onClose: () => void;
}) {
  const { busy, problem, run } = useChange(labId);
  // As they were when it opened. A test saved before a later one failed isn't sent again.
  const [lines] = useState(visit.tests);
  const saved = useRef(new Map<string, string>());
  const [typed, setTyped] = useState<Readonly<Record<string, string>>>(() =>
    Object.fromEntries(lines.map((t) => [t.lineId, plainAmount(t.price)])),
  );
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const changed = lines.filter((t) => {
    const now = saved.current.get(t.lineId) ?? plainAmount(t.price);
    return (typed[t.lineId] ?? '').trim() !== now;
  });
  const submit = async (): Promise<void> => {
    if (changed.length === 0) {
      onClose();
      return;
    }
    const wrong: Record<string, string> = {};
    const prices = changed.map((t) => {
      const price = amountOf(typed[t.lineId] ?? '');
      if (price === null) wrong[t.lineId] = 'Enter an amount like 1500 or 1500.50';
      return { lineId: t.lineId, price: price ?? '' };
    });
    if (reason.trim().length < 3) wrong['reason'] = 'Say why, in a few words.';
    setErrors(wrong);
    if (Object.keys(wrong).length > 0) return;
    const done = await run(
      async () => {
        for (const { lineId, price } of prices) {
          await withFreshCode(FREE, () =>
            call(setLinePrice, {
              params: { labId, invoiceId: visit.invoiceId, lineId },
              body: { price, reason: reason.trim() },
            }),
          );
          saved.current.set(lineId, (typed[lineId] ?? '').trim());
        }
      },
      prices.length === 1 ? 'Price changed' : 'Prices changed',
      () => {
        setErrors({ reason: 'Check this. It is plain text, up to 200 characters.' });
      },
    );
    if (done) onClose();
  };
  return (
    <FormDialog
      title={`Edit prices of ${visit.visit.visitNumber}`}
      description="For this visit only. The catalogue stays as it is."
      place="small"
      dirty={changed.length > 0 || reason !== ''}
      busy={busy}
      problem={problem}
      submitLabel="Save"
      errors={errors}
      onSubmit={() => void submit()}
      onClose={onClose}
    >
      {lines.map((t) => (
        <Field
          key={t.lineId}
          label={t.name}
          inputMode="decimal"
          className="font-mono"
          hint={`Catalogue price ${priceLabel(t.listPrice)}`}
          value={typed[t.lineId] ?? ''}
          error={errors[t.lineId]}
          onChange={(e) => {
            setTyped({ ...typed, [t.lineId]: e.target.value });
            setErrors({});
          }}
        />
      ))}
      <Field
        label="Reason"
        maxLength={200}
        value={reason}
        error={errors['reason']}
        onChange={(e) => {
          setReason(e.target.value);
          setErrors({});
        }}
      />
    </FormDialog>
  );
}
