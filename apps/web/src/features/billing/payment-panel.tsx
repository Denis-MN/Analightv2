// Recording what a patient paid (W-15). REQ-FIN-05.
import { PAID_AHEAD_DAYS, recordPayment, type PaymentMethod } from '@labflow/contracts';
import { useRef, useState, type SyntheticEvent } from 'react';
import {
  amountOf,
  METHOD,
  plainAmount,
  plusDays,
  type Invoice,
} from '../../shared/data/billing.js';
import { priceLabel } from '../../shared/data/catalogue.js';
import { call, type ApiError } from '../../shared/lib/api.js';
import { dayOf } from '../../shared/lib/labels.js';
import { Button } from '../../shared/ui/button.js';
import { Field, RadioCards } from '../../shared/ui/field.js';
import { Card, ErrorNote } from '../../shared/ui/surface.js';
import { useChange } from './change.js';

const METHODS = Object.entries(METHOD).map(([value, m]) => ({ value, label: m.label }));
type Errors = Partial<Record<'amount' | 'reference' | 'paidOn', string | undefined>>;

export function PaymentPanel({
  labId,
  invoice: n,
}: {
  readonly labId: string;
  readonly invoice: Invoice;
}) {
  const { busy, problem, run } = useChange(labId);
  const start = {
    amount: plainAmount(n.balance),
    method: 'mpesa' as PaymentMethod,
    reference: '',
    paidOn: n.today,
  };
  const [form, setForm] = useState(start);
  const [errors, setErrors] = useState<Errors>({});
  // The same payment sent again, after a lost answer, is saved once.
  const last = useRef({ sent: '', key: '' });
  const element = useRef<HTMLFormElement>(null);
  const edit = (change: Partial<typeof form>): void => {
    setForm({ ...form, ...change });
    setErrors({});
  };
  const over = `That's more than the balance due of ${priceLabel(n.balance)}.`;
  const firstDay = plusDays(n.issueDate, -PAID_AHEAD_DAYS);
  const badDay = `Pick a date between ${dayOf(firstDay)} and today.`;
  const show = (found: Errors): void => {
    setErrors(found);
    // After it is drawn, to the first field that needs work.
    setTimeout(() => {
      element.current?.querySelector<HTMLElement>('[aria-invalid=true]')?.focus();
    });
  };
  const refused = (error: ApiError): void => {
    const at = (field: string) => error.fields.find((f) => f.pointer === `/body/${field}`);
    show({
      ...(at('amount')
        ? { amount: "That's more than the balance due. It may have changed just now." }
        : {}),
      ...(at('reference')
        ? {
            reference:
              // It names the invoice, which only the API knows.
              at('reference')?.code === 'used'
                ? at('reference')?.message
                : 'Check this. It is plain text, up to 60 characters.',
          }
        : {}),
      ...(at('paidOn') ? { paidOn: badDay } : {}),
    });
  };
  const submit = async (event: SyntheticEvent): Promise<void> => {
    event.preventDefault();
    if (busy) return;
    const amount = amountOf(form.amount);
    const reference = form.reference.trim();
    const found: Errors = {
      ...(amount === null || Number(amount) === 0
        ? { amount: 'Enter an amount like 1500 or 1500.50' }
        : Number(amount) > Number(n.balance)
          ? { amount: over }
          : {}),
      ...(form.method === 'mpesa' && !/^[A-Za-z0-9]{8,12}$/.test(reference)
        ? { reference: 'Enter the code from the M-Pesa message, like the one the patient got.' }
        : {}),
      ...(form.paidOn < firstDay || form.paidOn > n.today ? { paidOn: badDay } : {}),
    };
    if (amount === null || Object.keys(found).length > 0) {
      show(found);
      return;
    }
    const body = {
      amount,
      method: form.method,
      reference: reference === '' ? null : reference,
      paidOn: form.paidOn,
    };
    const sent = JSON.stringify(body);
    if (last.current.sent !== sent) last.current = { sent, key: crypto.randomUUID() };
    await run(
      () =>
        call(recordPayment, {
          params: { labId, invoiceId: n.id },
          body,
          idempotencyKey: last.current.key,
        }),
      'Payment recorded',
      refused,
    );
  };
  return (
    <Card title="Record payment">
      <form
        ref={element}
        noValidate
        className="flex flex-col gap-5"
        onSubmit={(e) => void submit(e)}
      >
        <Field
          label="Amount (KES)"
          inputMode="decimal"
          className="font-mono"
          hint="You can record part of it."
          value={form.amount}
          error={errors.amount}
          onChange={(e) => {
            edit({ amount: e.target.value });
          }}
        />
        <RadioCards
          legend="Method"
          className="grid-cols-2"
          options={METHODS}
          value={form.method}
          onChange={(method) => {
            edit({ method: method as PaymentMethod, reference: '' });
          }}
        />
        <Field
          label={METHOD[form.method].reference}
          maxLength={60}
          autoComplete="off"
          className="font-mono"
          {...(form.method === 'mpesa' ? {} : { hint: 'Optional.' })}
          value={form.reference}
          error={errors.reference}
          onChange={(e) => {
            edit({ reference: e.target.value });
          }}
        />
        <Field
          label="Date paid"
          type="date"
          min={firstDay}
          max={n.today}
          value={form.paidOn}
          error={errors.paidOn}
          onChange={(e) => {
            edit({ paidOn: e.target.value });
          }}
        />
        {problem && <ErrorNote>{problem}</ErrorNote>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => {
              setForm(start);
              setErrors({});
            }}
          >
            Cancel
          </Button>
          <Button type="submit" busy={busy}>
            Record payment
          </Button>
        </div>
      </form>
    </Card>
  );
}
