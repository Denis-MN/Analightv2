// Who pays for a visit (W-15). REQ-PRV-02, D-87. Until anything is paid.
import { changePayer } from '@labflow/contracts';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import type { Invoice } from '../../shared/data/billing.js';
import {
  daysLabel,
  PROVIDER_LABELS,
  providersQuery,
  usualProvidersQuery,
  type ProviderRow,
} from '../../shared/data/providers.js';
import { call } from '../../shared/lib/api.js';
import { actionError } from '../../shared/lib/step-up.js';
import { Checkbox, Field, RadioCards, SelectField } from '../../shared/ui/field.js';
import { FormDialog } from '../../shared/ui/form-dialog.js';
import { useChange } from './change.js';

type Payer = Pick<ProviderRow, 'id' | 'name' | 'kind'> & { readonly termsDays?: number };

export function PayerDialog({
  labId,
  invoice: { id: invoiceId, billTo, requester },
  seesProviders,
  onClose,
}: {
  readonly labId: string;
  readonly invoice: Invoice;
  /** The days a provider pays in are only for people who may see providers. */
  readonly seesProviders: boolean;
  readonly onClose: () => void;
}) {
  const { busy, problem, run } = useChange(labId);
  const all = useQuery({ ...providersQuery(labId), enabled: seesProviders });
  const usual = useQuery({ ...usualProvidersQuery(labId), enabled: !seesProviders });
  const active: readonly Payer[] =
    (seesProviders ? all.data?.filter((p) => p.active) : usual.data) ?? [];
  // The one who pays now may be inactive. It stays, so its member number can be corrected.
  const payers =
    billTo === null || active.some((p) => p.id === billTo.providerId)
      ? active
      : [{ id: billTo.providerId, name: billTo.name, kind: billTo.kind }, ...active];
  const unread = (seesProviders ? all : usual).error;

  const start = {
    mode: billTo === null ? ('cash' as const) : ('credit' as const),
    providerId: billTo?.providerId ?? '',
    member: billTo?.memberNumber ?? '',
    keep: false,
    reason: '',
  };
  const [form, setForm] = useState<
    Omit<typeof start, 'mode'> & { readonly mode: 'cash' | 'credit' }
  >(start);
  const [errors, setErrors] = useState<{ payer?: string; member?: string; reason?: string }>({});
  const edit = (change: Partial<typeof form>): void => {
    setForm({ ...form, ...change });
    setErrors({});
  };
  const credit = form.mode === 'credit';
  const member = form.member.trim();
  const same =
    form.mode === start.mode &&
    (!credit || (form.providerId === start.providerId && member === start.member));

  const submit = async (): Promise<void> => {
    const wrong = {
      ...(credit && form.providerId === '' ? { payer: 'Pick a provider.' } : {}),
      ...(same && (!credit || form.providerId !== '')
        ? { payer: 'They already pay for this visit.' }
        : {}),
      ...(form.reason.trim().length < 3 ? { reason: 'Say why, in a few words.' } : {}),
    };
    setErrors(wrong);
    if (Object.keys(wrong).length > 0) return;
    const body = {
      payment: credit
        ? {
            mode: 'credit' as const,
            providerId: form.providerId,
            memberNumber: member || null,
            keepFromRequester: form.keep,
          }
        : { mode: 'cash' as const },
      reason: form.reason.trim(),
    };
    const saved = await run(
      () => call(changePayer, { params: { labId, invoiceId }, body }),
      'Saved who pays',
      (error) => {
        const at = (field: string) =>
          error.fields.find((e) => e.pointer.startsWith(`/body/${field}`));
        if (at('payment/memberNumber')) {
          setErrors({ member: 'Check this. It is plain text, up to 40 characters.' });
        } else if (at('payment')) {
          setErrors({ payer: at('payment')?.message ?? 'Pick another.' });
        } else setErrors({ reason: 'Check this. It is plain text, up to 200 characters.' });
      },
    );
    if (saved) onClose();
  };
  return (
    <FormDialog
      title="Change who pays"
      description="For this visit only. The patient's usual way to pay stays as it is."
      place="small"
      dirty={JSON.stringify(form) !== JSON.stringify(start)}
      busy={busy}
      problem={problem ?? (unread ? actionError(unread) : null)}
      submitLabel="Save"
      errors={errors}
      onSubmit={() => void submit()}
      onClose={onClose}
    >
      <RadioCards
        legend="Payment"
        className="grid-cols-2"
        options={[
          { value: 'cash', label: 'Cash' },
          { value: 'credit', label: 'Credit' },
        ]}
        value={form.mode}
        error={credit ? undefined : errors.payer}
        onChange={(mode) => {
          edit({ mode: mode === 'credit' ? 'credit' : 'cash' });
        }}
      />
      {credit ? (
        <>
          <SelectField
            label="Bill to"
            hint="The whole visit is billed to them, no co-pay."
            options={[
              { value: '', label: 'Pick a provider' },
              ...payers.map((p) => ({
                value: p.id,
                label: `${p.name} · ${PROVIDER_LABELS[p.kind]}${p.termsDays === undefined ? '' : ` · pays in ${daysLabel(p.termsDays)}`}`,
              })),
            ]}
            value={form.providerId}
            error={errors.payer}
            onChange={(e) => {
              // A number typed for one provider is not another one's.
              const providerId = e.target.value;
              edit({ providerId, member: providerId === start.providerId ? start.member : '' });
            }}
          />
          <Field
            label="Member number"
            autoComplete="off"
            maxLength={40}
            value={form.member}
            error={errors.member}
            onChange={(e) => {
              edit({ member: e.target.value });
            }}
          />
          {requester &&
            (requester.keptFrom ? (
              <p className="text-muted">
                Results are not shared with {requester.name}. The patient asked for that.
              </p>
            ) : (
              billTo === null && (
                <Checkbox
                  label={`Don't share results with ${requester.name}`}
                  hint="Only if the patient asks. Results normally go back to the provider who requested the tests."
                  checked={form.keep}
                  onChange={(e) => {
                    edit({ keep: e.target.checked });
                  }}
                />
              )
            ))}
        </>
      ) : (
        billTo !== null && (
          <p className="text-muted">The patient pays at the lab, within 7 days from today.</p>
        )
      )}
      <Field
        label="Reason"
        maxLength={200}
        value={form.reason}
        error={errors.reason}
        onChange={(e) => {
          edit({ reason: e.target.value });
        }}
      />
    </FormDialog>
  );
}
