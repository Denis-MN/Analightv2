// The small forms on an invoice (W-15). REQ-FIN-04, REQ-FIN-06, REQ-FIN-07, REQ-PRV-04.
import {
  cancelInvoice,
  cancelProviderInvoice,
  setDiscount,
  setLinePrice,
  voidPayment,
} from '@labflow/contracts';
import { useState } from 'react';
import { amountOf, plainAmount, type Invoice } from '../../shared/data/billing.js';
import { priceLabel } from '../../shared/data/catalogue.js';
import { call } from '../../shared/lib/api.js';
import { dayOf } from '../../shared/lib/labels.js';
import { withFreshCode } from '../../shared/lib/step-up.js';
import { LinkButton } from '../../shared/ui/button.js';
import { Field, RadioCards, SelectField } from '../../shared/ui/field.js';
import { FormDialog } from '../../shared/ui/form-dialog.js';
import { QuietNote } from '../../shared/ui/surface.js';
import { useChange } from './change.js';

interface Props {
  readonly labId: string;
  readonly invoiceId: string;
  readonly onClose: () => void;
}
const AMOUNT = 'Enter an amount like 1500 or 1500.50';
const CHECK = 'Check this. It is plain text, up to 200 characters.';
const FREE = 'This leaves nothing to pay, so it needs a fresh code from your authenticator app.';
const short = (typed: string): boolean => typed.trim().length < 3;

export function PriceDialog({
  labId,
  invoiceId,
  line,
  onClose,
}: Props & { readonly line: Invoice['lines'][number] }) {
  const { busy, problem, run } = useChange(labId);
  const start = plainAmount(line.price);
  const [price, setPrice] = useState(start);
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<{ price?: string; reason?: string }>({});
  const submit = async (): Promise<void> => {
    const amount = amountOf(price);
    const wrong = {
      ...(amount === null ? { price: AMOUNT } : {}),
      ...(short(reason) ? { reason: 'Say why, in a few words.' } : {}),
    };
    setErrors(wrong);
    if (amount === null || Object.keys(wrong).length > 0) return;
    const body = { price: amount, reason: reason.trim() };
    const saved = await run(
      () =>
        withFreshCode(FREE, () =>
          call(setLinePrice, { params: { labId, invoiceId, lineId: line.id }, body }),
        ),
      'Price changed',
      () => {
        setErrors({ reason: CHECK });
      },
    );
    if (saved) onClose();
  };
  return (
    <FormDialog
      title={`Change price of ${line.name}`}
      description={`For this invoice only. The catalogue price is ${priceLabel(line.listPrice)}.`}
      place="small"
      dirty={price !== start || reason !== ''}
      busy={busy}
      problem={problem}
      submitLabel="Save"
      errors={errors}
      onSubmit={() => void submit()}
      onClose={onClose}
    >
      <Field
        label="New price (KES)"
        inputMode="decimal"
        className="font-mono"
        value={price}
        error={errors.price}
        onChange={(e) => {
          setPrice(e.target.value);
          setErrors({});
        }}
      />
      <Field
        label="Reason"
        maxLength={200}
        value={reason}
        error={errors.reason}
        onChange={(e) => {
          setReason(e.target.value);
          setErrors({});
        }}
      />
    </FormDialog>
  );
}

export function DiscountDialog({
  labId,
  invoiceId,
  discount,
  onClose,
}: Props & { readonly discount: Invoice['discount'] }) {
  const { busy, problem, run } = useChange(labId);
  const start = {
    kind: discount?.kind ?? 'percent',
    value: discount ? plainAmount(discount.value) : '',
    label: discount?.label ?? '',
  };
  const [form, setForm] = useState(start);
  const [errors, setErrors] = useState<{ value?: string; label?: string }>({});
  const edit = (change: Partial<typeof form>): void => {
    setForm({ ...form, ...change });
    setErrors({});
  };
  const send = async (to: typeof form | null, said: string): Promise<void> => {
    const saved = await run(
      () =>
        withFreshCode(FREE, () =>
          call(setDiscount, { params: { labId, invoiceId }, body: { discount: to } }),
        ),
      said,
      () => {
        setErrors({ label: CHECK });
      },
    );
    if (saved) onClose();
  };
  const submit = (): void => {
    const value = amountOf(form.value);
    const fits =
      value !== null && Number(value) > 0 && (form.kind === 'amount' || Number(value) <= 100);
    const wrong = {
      ...(fits
        ? {}
        : {
            value: form.kind === 'percent' ? 'Enter a percentage above 0, up to 100.' : AMOUNT,
          }),
      ...(short(form.label) ? { label: 'Name the discount, in a few words.' } : {}),
    };
    setErrors(wrong);
    if (value === null || Object.keys(wrong).length > 0) return;
    void send({ kind: form.kind, value, label: form.label.trim() }, 'Discount saved');
  };
  return (
    <FormDialog
      title={discount ? 'Change discount' : 'Add discount'}
      description="On the whole invoice."
      place="small"
      dirty={JSON.stringify(form) !== JSON.stringify(start)}
      busy={busy}
      problem={problem}
      submitLabel="Save"
      errors={errors}
      extra={
        discount && (
          <LinkButton danger disabled={busy} onClick={() => void send(null, 'Discount taken off')}>
            Take off
          </LinkButton>
        )
      }
      onSubmit={submit}
      onClose={onClose}
    >
      <RadioCards
        legend="Discount as"
        className="grid-cols-2"
        options={[
          { value: 'percent', label: 'Percentage' },
          { value: 'amount', label: 'Amount' },
        ]}
        value={form.kind}
        onChange={(kind) => {
          edit({ kind: kind === 'amount' ? 'amount' : 'percent' });
        }}
      />
      <Field
        label={form.kind === 'percent' ? 'Percentage' : 'Amount (KES)'}
        inputMode="decimal"
        className="font-mono"
        value={form.value}
        error={errors.value}
        onChange={(e) => {
          edit({ value: e.target.value });
        }}
      />
      <Field
        label="Name of the discount"
        maxLength={200}
        value={form.label}
        error={errors.label}
        onChange={(e) => {
          edit({ label: e.target.value });
        }}
      />
    </FormDialog>
  );
}

const OTHER = 'Other';
/** A reason from the list, or the person's own words. */
function useReason(empty: string) {
  const [picked, setPicked] = useState('');
  const [words, setWords] = useState('');
  const [error, setError] = useState<string | null>(null);
  const own = picked === OTHER;
  return {
    dirty: picked !== '',
    error,
    setError,
    /** null: nothing to send yet, and the field says so. */
    take: (): string | null => {
      const reason = own ? words.trim() : picked;
      if (!short(reason)) return reason;
      setError(empty);
      return null;
    },
    fields: (reasons: readonly string[]) => (
      <>
        <SelectField
          label="Reason"
          value={picked}
          error={own ? null : error}
          options={[
            { value: '', label: 'Choose a reason' },
            ...[...reasons, OTHER].map((r) => ({ value: r, label: r })),
          ]}
          onChange={(e) => {
            setPicked(e.target.value);
            setError(null);
          }}
        />
        {own && (
          <Field
            label="Say why"
            maxLength={200}
            value={words}
            error={error}
            onChange={(e) => {
              setWords(e.target.value);
              setError(null);
            }}
          />
        )}
      </>
    ),
  };
}

const WHY = 'Tell us why. This is kept with the invoice.';

export function VoidDialog({
  labId,
  payment,
  method,
  onClose,
}: Omit<Props, 'invoiceId'> & {
  readonly payment: Pick<Invoice['payments'][number], 'id' | 'amount' | 'paidOn'>;
  /** As people say it. */
  readonly method: string;
}) {
  const { busy, problem, run } = useChange(labId);
  const why = useReason(WHY);
  const submit = async (): Promise<void> => {
    const reason = why.take();
    if (reason === null) return;
    const saved = await run(
      () =>
        withFreshCode('Voiding a payment needs a fresh code from your authenticator app.', () =>
          call(voidPayment, { params: { labId, paymentId: payment.id }, body: { reason } }),
        ),
      'Payment voided',
      () => {
        why.setError(CHECK);
      },
    );
    if (saved) onClose();
  };
  return (
    <FormDialog
      title="Void this payment?"
      description={`${priceLabel(payment.amount)}, ${method}, paid ${dayOf(payment.paidOn)}. It stays in the history as voided, and the amount is owed again.`}
      place="small"
      dirty={why.dirty}
      busy={busy}
      problem={problem}
      submitLabel="Void payment"
      danger
      closeLabel="Keep payment"
      errors={{ reason: why.error }}
      onSubmit={() => void submit()}
      onClose={onClose}
    >
      {why.fields([
        'Entered twice',
        'Wrong amount',
        'Wrong invoice',
        'Payment bounced or reversed',
      ])}
    </FormDialog>
  );
}

export function CancelInvoiceDialog({
  labId,
  invoiceId,
  number,
  onClose,
}: Props & { readonly number: string }) {
  const { busy, problem, run } = useChange(labId);
  const why = useReason(WHY);
  const submit = async (): Promise<void> => {
    const reason = why.take();
    if (reason === null) return;
    const saved = await run(
      () =>
        withFreshCode('Cancelling an invoice needs a fresh code from your authenticator app.', () =>
          call(cancelInvoice, { params: { labId, invoiceId }, body: { reason } }),
        ),
      'Invoice cancelled',
      () => {
        why.setError(CHECK);
      },
    );
    if (saved) onClose();
  };
  return (
    <FormDialog
      title={`Cancel ${number}?`}
      description="Cancelled invoices can't be reopened. The tests stay on the visit."
      place="small"
      dirty={why.dirty}
      busy={busy}
      problem={problem}
      submitLabel="Cancel invoice"
      danger
      closeLabel="Keep invoice"
      errors={{ reason: why.error }}
      onSubmit={() => void submit()}
      onClose={onClose}
    >
      {why.fields(['Duplicate invoice', 'Tests not done', 'Billed to the wrong payer'])}
      <QuietNote>
        Paid and partly paid invoices can't be cancelled. Void the payments first.
      </QuietNote>
    </FormDialog>
  );
}

export function CancelProviderInvoiceDialog({
  labId,
  providerInvoiceId,
  number,
  visits,
  onClose,
}: Omit<Props, 'invoiceId'> & {
  readonly providerInvoiceId: string;
  readonly number: string;
  readonly visits: number;
}) {
  const { busy, problem, run } = useChange(labId);
  const why = useReason(WHY);
  const submit = async (): Promise<void> => {
    const reason = why.take();
    if (reason === null) return;
    const saved = await run(
      () =>
        withFreshCode('Cancelling an invoice needs a fresh code from your authenticator app.', () =>
          call(cancelProviderInvoice, { params: { labId, providerInvoiceId }, body: { reason } }),
        ),
      `${number} cancelled. Its visits can be billed again.`,
      () => {
        why.setError(CHECK);
      },
    );
    if (saved) onClose();
  };
  return (
    <FormDialog
      title={`Cancel ${number}?`}
      description={`${visits === 1 ? 'Its visit goes' : `Its ${String(visits)} visits go`} back to not billed, so you can fix ${visits === 1 ? 'it' : 'them'} and bill ${visits === 1 ? 'it' : 'them'} again. The invoice number stays in the records as cancelled.`}
      place="small"
      dirty={why.dirty}
      busy={busy}
      problem={problem}
      submitLabel="Cancel invoice"
      danger
      closeLabel="Keep it"
      errors={{ reason: why.error }}
      onSubmit={() => void submit()}
      onClose={onClose}
    >
      {why.fields(['Wrong visits', 'Wrong prices', 'Wrong provider'])}
    </FormDialog>
  );
}
