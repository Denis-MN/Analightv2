// Recording what a provider paid, and sharing it again later (W-35). REQ-PRV-06.
import {
  changePaymentSplit,
  PAID_AHEAD_DAYS,
  PROVIDER_PAYMENT_METHODS,
  recordProviderPayment,
  type ProviderPaymentMethod,
} from '@labflow/contracts';
import { useRef, useState, type SyntheticEvent } from 'react';
import { amountOf, plainAmount, plusDays } from '../../shared/data/billing.js';
import { priceLabel } from '../../shared/data/catalogue.js';
import {
  centsOf,
  PROVIDER_METHOD,
  type ProviderInvoice,
} from '../../shared/data/provider-billing.js';
import { call, type ApiError } from '../../shared/lib/api.js';
import { dayOf } from '../../shared/lib/labels.js';
import { withFreshCode } from '../../shared/lib/step-up.js';
import { Button, LinkButton } from '../../shared/ui/button.js';
import { Field, RadioCards } from '../../shared/ui/field.js';
import { FormDialog } from '../../shared/ui/form-dialog.js';
import { Card, ErrorNote } from '../../shared/ui/surface.js';
import { useChange } from './change.js';
import { oldestFirst, sharesOf, SplitFields, splitOf, type Typed } from './split.js';

const METHODS = PROVIDER_PAYMENT_METHODS.map((value) => ({
  value,
  label: PROVIDER_METHOD[value].label,
}));
type Errors = Partial<Record<'amount' | 'reference' | 'paidOn', string | undefined>>;

export function ProviderPaymentPanel({
  labId,
  invoice: n,
}: {
  readonly labId: string;
  readonly invoice: ProviderInvoice;
}) {
  const { busy, problem, run } = useChange(labId);
  const start = {
    amount: '',
    method: 'cheque' as ProviderPaymentMethod,
    reference: '',
    paidOn: n.today,
  };
  const [form, setForm] = useState(start);
  // null: oldest first, and it follows the amount.
  const [own, setOwn] = useState<Typed | null>(null);
  const [all, setAll] = useState(false);
  const [tried, setTried] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  // The same payment sent again, after a lost answer, is saved once.
  const last = useRef({ sent: '', key: '' });
  const element = useRef<HTMLFormElement>(null);
  const edit = (change: Partial<typeof form>): void => {
    setForm({ ...form, ...change });
    setErrors({});
  };
  const shares = sharesOf(n);
  const amount = amountOf(form.amount);
  const cents = amount === null ? 0 : centsOf(amount);
  const over = `That's more than the balance due of ${priceLabel(n.balance)}.`;
  const typed = own ?? oldestFirst(shares, cents);
  const fits = cents > 0 && cents <= centsOf(n.balance);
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
      ...(at('amount') || error.fields.some((f) => f.pointer.startsWith('/body/split'))
        ? { amount: 'This no longer fits what is owed. It may have changed just now.' }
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
    const reference = form.reference.trim();
    const { label } = PROVIDER_METHOD[form.method];
    const found: Errors = {
      ...(cents === 0
        ? { amount: 'Enter an amount like 1500 or 1500.50' }
        : fits
          ? {}
          : { amount: over }),
      ...(form.method === 'mpesa' && !/^[A-Za-z0-9]{8,12}$/.test(reference)
        ? { reference: 'Enter the code from the M-Pesa message.' }
        : reference === ''
          ? { reference: `Enter the ${PROVIDER_METHOD[form.method].reference.toLowerCase()}.` }
          : {}),
      ...(form.paidOn < firstDay || form.paidOn > n.today ? { paidOn: badDay } : {}),
    };
    const split = own === null ? null : splitOf(shares, own, cents);
    const wrongSplit = own !== null && split === null;
    setTried(wrongSplit);
    if (amount === null || wrongSplit || Object.keys(found).length > 0) {
      show(found);
      return;
    }
    const body = { amount, method: form.method, reference, paidOn: form.paidOn, split };
    const sent = JSON.stringify(body);
    if (last.current.sent !== sent) last.current = { sent, key: crypto.randomUUID() };
    await run(
      () =>
        call(recordProviderPayment, {
          params: { labId, providerInvoiceId: n.id },
          body,
          idempotencyKey: last.current.key,
        }),
      `${label} payment recorded`,
      refused,
    );
  };
  return (
    <Card title="Record provider payment">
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
          hint={`Balance due is ${priceLabel(n.balance)}.`}
          value={form.amount}
          error={errors.amount}
          onChange={(e) => {
            edit({ amount: e.target.value });
          }}
        />
        <RadioCards
          legend="Method"
          className="grid-cols-1"
          options={METHODS}
          value={form.method}
          onChange={(method) => {
            edit({ method: method as ProviderPaymentMethod, reference: '' });
          }}
        />
        <Field
          label={PROVIDER_METHOD[form.method].reference}
          maxLength={60}
          autoComplete="off"
          className="font-mono"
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
        {fits && (
          <SplitFields
            shares={shares}
            typed={typed}
            amount={cents}
            tried={tried}
            all={all}
            onAll={() => {
              setAll(true);
            }}
            onChange={setOwn}
          >
            {own !== null && (
              <LinkButton
                className="self-start"
                onClick={() => {
                  setOwn(null);
                  setTried(false);
                }}
              >
                Reset to oldest first
              </LinkButton>
            )}
          </SplitFields>
        )}
        {problem && <ErrorNote>{problem}</ErrorNote>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => {
              setForm(start);
              setOwn(null);
              setAll(false);
              setTried(false);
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

export function ChangeSplitDialog({
  labId,
  invoice: n,
  payment,
  onClose,
}: {
  readonly labId: string;
  readonly invoice: ProviderInvoice;
  readonly payment: ProviderInvoice['payments'][number];
  readonly onClose: () => void;
}) {
  const { busy, problem, run } = useChange(labId);
  const shares = sharesOf(n, payment);
  const amount = centsOf(payment.amount);
  const [start] = useState<Typed>(() =>
    Object.fromEntries(payment.split.map((s) => [s.invoiceId, plainAmount(s.amount)])),
  );
  const [typed, setTyped] = useState(start);
  const [all, setAll] = useState(false);
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<{ split?: true; reason?: string }>({});
  const submit = async (): Promise<void> => {
    const split = splitOf(shares, typed, amount);
    const why = reason.trim();
    setErrors({
      ...(split === null ? { split: true } : {}),
      ...(why.length < 3 ? { reason: 'Say why, in a few words.' } : {}),
    });
    if (split === null || why.length < 3) return;
    const saved = await run(
      () =>
        withFreshCode('Changing a split needs a fresh code from your authenticator app.', () =>
          call(changePaymentSplit, {
            params: { labId, paymentId: payment.id },
            body: { split, reason: why },
          }),
        ),
      'Split changed',
      (error) => {
        setErrors(
          error.fields.some((f) => f.pointer === '/body/reason')
            ? { reason: 'Check this. It is plain text, up to 200 characters.' }
            : { split: true },
        );
      },
    );
    if (saved) onClose();
  };
  return (
    <FormDialog
      title="Change split"
      description={`${PROVIDER_METHOD[payment.method].label} ${payment.reference}, ${priceLabel(payment.amount)}, paid ${dayOf(payment.paidOn)}.`}
      place="form"
      dirty={typed !== start || reason !== ''}
      busy={busy}
      problem={problem}
      submitLabel="Save"
      errors={errors}
      onSubmit={() => void submit()}
      onClose={onClose}
    >
      <SplitFields
        shares={shares}
        typed={typed}
        amount={amount}
        tried={errors.split === true}
        all={all}
        onAll={() => {
          setAll(true);
        }}
        onChange={(to) => {
          setTyped(to);
          setErrors({});
        }}
      >
        <LinkButton
          className="self-start"
          onClick={() => {
            setTyped(oldestFirst(shares, amount));
            setErrors({});
          }}
        >
          Reset to oldest first
        </LinkButton>
      </SplitFields>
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
