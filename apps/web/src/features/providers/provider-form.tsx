// Adding a provider and editing one (W-33). REQ-PRV-01.
import {
  createProvider,
  PROVIDER_KINDS,
  updateProvider,
  USUAL_TERMS_DAYS,
  type SentBodyOf,
} from '@labflow/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import {
  PROVIDER_LABELS,
  providerQuery,
  providersKey,
  type Provider,
} from '../../shared/data/providers.js';
import { call, isApiError } from '../../shared/lib/api.js';
import { actionError, withFreshCode } from '../../shared/lib/step-up.js';
import { Field, RadioCards, Switch } from '../../shared/ui/field.js';
import { FormDialog } from '../../shared/ui/form-dialog.js';
import { toast } from '../../shared/ui/toast.js';

type Details = SentBodyOf<typeof createProvider>;

const EMPTY = {
  name: '',
  kind: '',
  contactName: '',
  contactPhone: '',
  billingEmail: '',
  address: '',
  termsDays: String(USUAL_TERMS_DAYS),
  active: true,
  reason: '',
};
export type ProviderForm = typeof EMPTY;
type Errors = Partial<Record<keyof ProviderForm, string>>;

const ERROR_TEXT: Readonly<Record<keyof ProviderForm, string>> = {
  name: "Enter the provider's name",
  kind: 'Pick a type',
  contactName: "Check the contact person's name",
  contactPhone: 'Check the phone number',
  billingEmail: 'Check the email address',
  address: 'Check the address',
  termsDays: 'Enter the days as a whole number, from 1 to 365',
  active: 'Say why, in a few words',
  reason: 'Say why, in a few words',
};

const formOf = (p: Provider): ProviderForm => ({
  name: p.name,
  kind: p.kind,
  contactName: p.contactName ?? '',
  contactPhone: p.contactPhone ?? '',
  billingEmail: p.billingEmail ?? '',
  address: p.address ?? '',
  termsDays: String(p.termsDays),
  active: p.inactive === null,
  reason: p.inactive?.reason ?? '',
});

const orNull = (typed: string): string | null => typed.trim() || null;

/** The contract checks it, so the page and the API never disagree. */
export function checkProvider(
  form: ProviderForm,
): { readonly details: Details } | { readonly errors: Errors } {
  const parsed = createProvider.body.safeParse({
    name: form.name,
    kind: form.kind,
    contactName: orNull(form.contactName),
    contactPhone: orNull(form.contactPhone),
    billingEmail: orNull(form.billingEmail),
    address: orNull(form.address),
    termsDays: /^\d{1,3}$/.test(form.termsDays.trim()) ? Number(form.termsDays) : null,
  });
  const errors: Errors = {};
  for (const issue of parsed.error?.issues ?? []) {
    const field = issue.path[0] as keyof ProviderForm;
    errors[field] = ERROR_TEXT[field];
  }
  if (!form.active && form.reason.trim().length < 3) errors.reason = ERROR_TEXT.reason;
  return parsed.success && Object.keys(errors).length === 0 ? { details: parsed.data } : { errors };
}

export function ProviderSheet({
  labId,
  provider,
  onClose,
}: {
  readonly labId: string;
  /** null: a new one. */
  readonly provider: Provider | null;
  readonly onClose: () => void;
}) {
  const client = useQueryClient();
  // Only what was typed, on top of the saved record, so it survives someone
  // else's change.
  const [typed, setTyped] = useState<Partial<ProviderForm>>({});
  const [errors, setErrors] = useState<Errors>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const saved = provider ? formOf(provider) : EMPTY;
  const form: ProviderForm = { ...saved, ...typed };
  const dirty = JSON.stringify(form) !== JSON.stringify(saved);
  const change = (next: Partial<ProviderForm>): void => {
    setTyped((now) => ({ ...now, ...next }));
    setErrors((now) => Object.fromEntries(Object.entries(now).filter(([name]) => !(name in next))));
  };
  const text = (name: Exclude<keyof ProviderForm, 'active' | 'kind'>) => ({
    value: form[name],
    error: errors[name],
    autoComplete: 'off',
    onChange: (e: { target: { value: string } }) => {
      change({ [name]: e.target.value });
    },
  });

  const send = async (details: Details): Promise<void> => {
    if (!provider) {
      await call(createProvider, { params: { labId }, body: details });
      return;
    }
    const before = checkProvider(saved);
    const changed = Object.entries(details).filter(
      ([key, value]) => !('details' in before) || before.details[key as keyof Details] !== value,
    );
    const inactive =
      form.active === saved.active && form.reason.trim() === saved.reason
        ? {}
        : { inactive: form.active ? null : { reason: form.reason } };
    const now = await withFreshCode(
      'Changing a billing email needs a fresh code from your authenticator app.',
      () =>
        call(updateProvider, {
          params: { labId, providerId: provider.id },
          body: { ...Object.fromEntries(changed), ...inactive, version: provider.version },
        }),
    );
    client.setQueryData(providerQuery(labId, provider.id).queryKey, now);
  };
  const submit = async (): Promise<void> => {
    const checked = checkProvider(form);
    setProblem(null);
    setErrors('errors' in checked ? checked.errors : {});
    if ('errors' in checked) return;
    if (provider && !dirty) {
      onClose();
      return;
    }
    setBusy(true);
    try {
      await send(checked.details);
      toast(provider ? 'Provider saved' : 'Provider added');
      onClose();
    } catch (error) {
      const found: Errors = {};
      for (const e of isApiError(error, 'VALIDATION_FAILED') ? error.fields : []) {
        const path = e.pointer.replace('/body/', '');
        const field = path.startsWith('inactive') ? 'reason' : (path as keyof ProviderForm);
        if (field in ERROR_TEXT) found[field] = ERROR_TEXT[field];
      }
      if (Object.keys(found).length > 0) setErrors(found);
      else setProblem(actionError(error));
      setBusy(false);
    }
    // After a lost race too: the newest record comes in under what was typed.
    await client.invalidateQueries({ queryKey: providersKey(labId) });
  };

  return (
    <FormDialog
      place="side"
      title={provider ? 'Edit provider' : 'Add provider'}
      dirty={dirty}
      busy={busy}
      problem={problem}
      submitLabel={provider ? 'Save' : 'Add provider'}
      errors={errors}
      onSubmit={() => void submit()}
      onClose={onClose}
    >
      <Field label="Name" maxLength={200} {...text('name')} />
      <RadioCards
        legend="Type"
        className="grid-cols-2"
        options={PROVIDER_KINDS.map((value) => ({ value, label: PROVIDER_LABELS[value] }))}
        value={form.kind}
        error={errors.kind}
        onChange={(kind) => {
          change({ kind });
        }}
      />
      <Field label="Contact person (optional)" maxLength={200} {...text('contactName')} />
      <Field
        label="Phone (optional)"
        type="tel"
        className="font-mono"
        maxLength={20}
        {...text('contactPhone')}
      />
      <Field
        label="Billing email (optional)"
        type="email"
        hint="Statements go here."
        maxLength={254}
        {...text('billingEmail')}
      />
      <Field label="Address (optional)" maxLength={300} {...text('address')} />
      <Field
        label="Pays in (days)"
        inputMode="numeric"
        hint="Sets the due date on each provider invoice."
        maxLength={3}
        {...text('termsDays')}
      />
      {provider && (
        <Switch
          label="Active"
          hint="Inactive providers can't be picked for new visits. Their history stays."
          checked={form.active}
          onChange={(e) => {
            change({ active: e.target.checked, reason: e.target.checked ? '' : saved.reason });
          }}
        />
      )}
      {!form.active && <Field label="Why is it inactive?" maxLength={200} {...text('reason')} />}
    </FormDialog>
  );
}
