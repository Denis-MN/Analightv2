// W-22 Payments. REQ-SET-03, REQ-ACC-16, SEC-B-27.
import { updatePaymentSettings, type SentBodyOf } from '@labflow/contracts';
import { useId, useState, type SyntheticEvent } from 'react';
import { call } from '../../shared/lib/api.js';
import { withFreshCode } from '../../shared/lib/step-up.js';
import { Field, SelectField } from '../../shared/ui/field.js';
import { SaveRow } from '../../shared/ui/save-row.js';
import { Card, QuietNote, WarnNote } from '../../shared/ui/surface.js';
import { lastChanged, paymentsQuery, type PaymentSettings } from './data.js';
import { useSave } from './save.js';

type Body = Omit<SentBodyOf<typeof updatePaymentSettings>, 'version'>;
type Kind = Body['mpesa']['kind'];
type Reference = Extract<Body['mpesa'], { kind: 'paybill' }>['reference']['kind'];

const KINDS: readonly { readonly value: Kind; readonly label: string }[] = [
  { value: 'paybill', label: 'Paybill' },
  { value: 'till', label: 'Till number' },
  { value: 'none', label: 'None' },
];
const REFERENCES: readonly { readonly value: Reference; readonly label: string }[] = [
  { value: 'invoice_number', label: 'Invoice number' },
  { value: 'patient_id', label: 'Patient ID' },
  { value: 'fixed', label: 'The same account number for everyone' },
];

const start = ({ mpesa, bank }: PaymentSettings) => ({
  kind: mpesa.kind,
  paybill: mpesa.kind === 'paybill' ? mpesa.number : '',
  till: mpesa.kind === 'till' ? mpesa.number : '',
  reference: mpesa.kind === 'paybill' ? mpesa.reference.kind : ('invoice_number' as Reference),
  account:
    mpesa.kind === 'paybill' && mpesa.reference.kind === 'fixed' ? mpesa.reference.account : '',
  bankName: bank?.name ?? '',
  bankBranch: bank?.branch ?? '',
  bankAccountName: bank?.accountName ?? '',
  bankAccountNumber: bank?.accountNumber ?? '',
});
type Values = ReturnType<typeof start>;
type Text = Exclude<keyof Values, 'kind' | 'reference'>;

const SHORT_CODE = /^[0-9]{5,8}$/;
const ACCOUNT = /^[A-Za-z0-9][A-Za-z0-9 -]*$/;
const NEEDED = 'Fill in this field, or empty all the bank fields.';

function check(v: Values): Partial<Record<Text, string>> {
  const wrong: Partial<Record<Text, string>> = {};
  if (v.kind === 'paybill') {
    if (!SHORT_CODE.test(v.paybill)) wrong.paybill = 'Enter the Paybill number, 5 to 8 digits.';
    if (v.reference === 'fixed' && !ACCOUNT.test(v.account)) {
      wrong.account = 'Enter the account number. Letters, digits, spaces and dashes only.';
    }
  }
  if (v.kind === 'till' && !SHORT_CODE.test(v.till)) {
    wrong.till = 'Enter the Till number, 5 to 8 digits.';
  }
  if (v.bankName || v.bankBranch || v.bankAccountName || v.bankAccountNumber) {
    if (!v.bankName) wrong.bankName = NEEDED;
    if (!v.bankAccountName) wrong.bankAccountName = NEEDED;
    if (!v.bankAccountNumber) wrong.bankAccountNumber = NEEDED;
    else if (!ACCOUNT.test(v.bankAccountNumber)) {
      wrong.bankAccountNumber = 'Letters, digits, spaces and dashes only.';
    }
  }
  return wrong;
}

function toBody(v: Values): Body {
  return {
    mpesa:
      v.kind === 'none'
        ? { kind: 'none' }
        : v.kind === 'till'
          ? { kind: 'till', number: v.till }
          : {
              kind: 'paybill',
              number: v.paybill,
              reference:
                v.reference === 'fixed'
                  ? { kind: 'fixed', account: v.account }
                  : { kind: v.reference },
            },
    bank: v.bankName
      ? {
          name: v.bankName,
          branch: v.bankBranch || null,
          accountName: v.bankAccountName,
          accountNumber: v.bankAccountNumber,
        }
      : null,
  };
}

const POINTERS: Readonly<Record<string, Text>> = {
  '/body/mpesa/reference/account': 'account',
  '/body/bank/name': 'bankName',
  '/body/bank/branch': 'bankBranch',
  '/body/bank/accountName': 'bankAccountName',
  '/body/bank/accountNumber': 'bankAccountNumber',
};

/** The "How to pay" lines, with what the person has typed so far. */
function howToPay(v: Values): string[] {
  const lines: string[] = [];
  if (v.kind === 'till' && v.till) lines.push(`M-Pesa, Buy Goods. Till number ${v.till}.`);
  if (v.kind === 'paybill' && v.paybill) {
    const account = {
      invoice_number: 'the invoice number',
      patient_id: 'the patient ID',
      fixed: v.account || '…',
    }[v.reference];
    lines.push(`M-Pesa Paybill ${v.paybill}. Account number: ${account}.`);
  }
  if (v.bankName) {
    const bank = [v.bankName, v.bankBranch].filter(Boolean).join(', ');
    lines.push(
      `Bank transfer to ${bank}. Account ${v.bankAccountNumber || '…'}, ${v.bankAccountName || '…'}.`,
    );
  }
  return lines;
}

export function PaymentsForm({
  labId,
  saved,
  readOnly,
}: {
  readonly labId: string;
  readonly saved: PaymentSettings;
  readonly readOnly: boolean;
}) {
  const [values, setValues] = useState(() => start(saved));
  const [wrong, setWrong] = useState<Partial<Record<Text, string>>>({});
  const group = useId();
  const { save, busy, problem } = useSave({
    queryKey: paymentsQuery(labId).queryKey,
    send: (body: Body) =>
      withFreshCode(
        'Changing payment details needs a fresh code from your authenticator app.',
        () =>
          call(updatePaymentSettings, {
            params: { labId },
            body: { version: saved.version, ...body },
          }),
      ),
  });

  const trimmed = Object.fromEntries(
    Object.entries(values).map(([k, v]) => [k, v.trim()]),
  ) as Values;
  const dirty = JSON.stringify(toBody(trimmed)) !== JSON.stringify(toBody(start(saved)));

  const submit = async (event: SyntheticEvent): Promise<void> => {
    event.preventDefault();
    if (busy || readOnly) return;
    const found = check(trimmed);
    setWrong(found);
    if (Object.keys(found).length > 0) return;
    const refused = await save(toBody(trimmed));
    setWrong(
      Object.fromEntries(
        refused.map((f) => [
          POINTERS[f.pointer] ?? (values.kind === 'till' ? 'till' : 'paybill'),
          'Check this field.',
        ]),
      ),
    );
  };
  const change = (some: Partial<Values>): void => {
    setValues({ ...values, ...some });
    setWrong({});
  };
  const field = (name: Text, label: string, max: number, mono = false) => (
    <Field
      label={label}
      name={name}
      maxLength={max}
      disabled={readOnly}
      autoComplete="off"
      value={values[name]}
      error={wrong[name]}
      {...(mono ? { className: 'font-mono' } : {})}
      onChange={(e) => {
        change({ [name]: e.target.value });
      }}
    />
  );
  const lines = howToPay(trimmed);
  return (
    <form className="flex flex-col gap-5" noValidate onSubmit={(e) => void submit(e)}>
      <Card title="M-Pesa">
        {problem}
        <fieldset disabled={readOnly} className="grid gap-3 sm:grid-cols-3">
          <legend className="mb-1 font-medium text-muted">How patients pay</legend>
          {KINDS.map(({ value, label }) => (
            <label
              key={value}
              className="flex items-center gap-3 rounded-md border border-line-strong p-3 font-medium has-checked:border-primary has-checked:bg-primary-subtle"
            >
              <input
                type="radio"
                name={group}
                value={value}
                checked={values.kind === value}
                className="size-4 accent-primary"
                onChange={() => {
                  change({ kind: value });
                }}
              />
              {label}
            </label>
          ))}
        </fieldset>
        {values.kind === 'till' && field('till', 'Till number', 8, true)}
        {values.kind === 'paybill' && (
          <>
            {field('paybill', 'Paybill number', 8, true)}
            <SelectField
              label="Account number on invoices"
              options={REFERENCES}
              disabled={readOnly}
              value={values.reference}
              onChange={(e) => {
                const next = REFERENCES.find((r) => r.value === e.target.value);
                if (next) change({ reference: next.value });
              }}
            />
            {values.reference === 'fixed' && field('account', 'Account number', 30, true)}
          </>
        )}
      </Card>
      <Card title="Bank transfer (optional)">
        <div className="grid gap-5 sm:grid-cols-2">
          {field('bankName', 'Bank', 80)}
          {field('bankBranch', 'Branch (optional)', 80)}
          {field('bankAccountName', 'Account name', 120)}
          {field('bankAccountNumber', 'Bank account number', 34, true)}
        </div>
      </Card>
      <Card title="On the invoice">
        <QuietNote>
          {lines.length === 0
            ? "No payment details yet. Invoices won't say how to pay."
            : lines.map((l) => (
                <span key={l} className="block">
                  {l}
                </span>
              ))}
        </QuietNote>
      </Card>
      {!readOnly && (
        <>
          <WarnNote>
            Saving asks for your 6-digit code, and every Lab Admin gets an email about the change.
          </WarnNote>
          <SaveRow
            dirty={dirty}
            busy={busy}
            note={lastChanged(saved)}
            onCancel={() => {
              setValues(start(saved));
              setWrong({});
            }}
          />
        </>
      )}
    </form>
  );
}
