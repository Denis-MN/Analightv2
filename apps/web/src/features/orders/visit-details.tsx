// Who asked, when, and who pays (W-06). REQ-ORD-07, REQ-PRV-02, REQ-PRV-03, D-87.
import { useState } from 'react';
import type { Patient } from '../../shared/data/patients.js';
import { daysLabel, PROVIDER_LABELS, type ProviderRow } from '../../shared/data/providers.js';
import { LinkButton } from '../../shared/ui/button.js';
import { Checkbox, Field, RadioCards, SelectField } from '../../shared/ui/field.js';
import { PickField } from '../../shared/ui/pick-field.js';
import { Card } from '../../shared/ui/surface.js';
import { paymentOf, type OrderErrors, type OrderForm } from './cart.js';
import { PickRequestForm, type PhotoState } from './request-form.js';

/** The days are only known to people who may see providers. */
export type Payer = Pick<ProviderRow, 'id' | 'name' | 'kind'> & { readonly termsDays?: number };

export function VisitDetails({
  form,
  errors,
  patient,
  when,
  today,
  providers,
  photo,
  onPhoto,
  onChange,
}: {
  readonly form: OrderForm;
  readonly errors: OrderErrors;
  /** Gone while a shared computer is locked. */
  readonly patient: Patient | undefined;
  readonly when: { readonly date: string; readonly time: string };
  readonly today: string;
  readonly photo: PhotoState;
  readonly onPhoto: (photo: PhotoState) => void;
  readonly providers: readonly Payer[];
  readonly onChange: (change: Partial<OrderForm>) => void;
}) {
  const usual = patient?.usualPayer ?? null;
  const pay = paymentOf(form, usual);
  const requester = providers.find((p) => p.id === form.requesterId);
  return (
    <Card title="Visit details">
      <div className="grid items-start gap-5 md:grid-cols-2 xl:grid-cols-4">
        <div className="flex flex-col gap-3 md:col-span-2">
          <Requester
            form={form}
            error={errors.requester}
            providers={providers}
            onChange={onChange}
          />
          <Checkbox
            label="Self"
            hint="The patient asked for the tests."
            checked={form.self}
            onChange={(e) => {
              onChange({ self: e.target.checked, requester: '', requesterId: null, facility: '' });
            }}
          />
        </div>
        <div className="md:col-span-2">
          <Field
            label="Facility"
            autoComplete="off"
            maxLength={200}
            hint="Where the clinician works, if known."
            disabled={form.self}
            value={form.facility}
            error={errors.facility}
            onChange={(e) => {
              onChange({ facility: e.target.value });
            }}
          />
        </div>
        <Field
          label="Collected on"
          type="date"
          max={today}
          value={when.date}
          error={errors.date}
          onChange={(e) => {
            onChange({ date: e.target.value });
          }}
        />
        <Field
          label="Collected at"
          type="time"
          value={when.time}
          error={errors.time}
          onChange={(e) => {
            onChange({ time: e.target.value });
          }}
        />
        <div className="md:col-span-2">
          <PickRequestForm photo={photo} onChange={onPhoto} />
        </div>
      </div>
      <div className="grid items-start gap-5 border-t border-line pt-5 md:grid-cols-2 xl:grid-cols-4">
        <RadioCards
          legend="Payment"
          className="grid-cols-2"
          options={[
            { value: 'cash', label: 'Cash' },
            { value: 'credit', label: 'Credit' },
          ]}
          value={patient || form.mode ? pay.mode : ''}
          onChange={(mode) => {
            onChange({ mode: mode === 'credit' ? 'credit' : 'cash' });
          }}
        />
        {pay.mode === 'credit' && (
          <>
            <div className="xl:col-span-2">
              <SelectField
                label="Bill to"
                hint={`${usual?.providerId === pay.billTo ? "The patient's usual provider. Change it for this visit if needed. " : ''}The whole visit is billed to them, no co-pay.`}
                options={[
                  { value: '', label: 'Pick a provider' },
                  ...providers.map((p) => ({
                    value: p.id,
                    label: `${p.name} · ${PROVIDER_LABELS[p.kind]}${p.termsDays === undefined ? '' : ` · pays in ${daysLabel(p.termsDays)}`}`,
                  })),
                ]}
                value={pay.billTo}
                error={errors.billTo}
                onChange={(e) => {
                  // A number typed for one provider is not another one's.
                  onChange({ billTo: e.target.value, member: null });
                }}
              />
            </div>
            <Field
              label="Member number"
              autoComplete="off"
              maxLength={40}
              value={pay.member}
              error={errors.member}
              onChange={(e) => {
                onChange({ member: e.target.value });
              }}
            />
            {requester && !form.self && (
              <div className="md:col-span-2 xl:col-span-4">
                <Checkbox
                  label={`Don't share results with ${requester.name}`}
                  hint="Only if the patient asks. Results normally go back to the provider who requested the tests."
                  checked={form.keep}
                  onChange={(e) => {
                    onChange({ keep: e.target.checked });
                  }}
                />
              </div>
            )}
          </>
        )}
      </div>
    </Card>
  );
}

/** A provider of the lab, or any name. */
function Requester({
  form,
  error,
  providers,
  onChange,
}: {
  readonly form: OrderForm;
  readonly error: string | undefined;
  readonly providers: readonly Payer[];
  readonly onChange: (change: Partial<OrderForm>) => void;
}) {
  const [refocus, setRefocus] = useState(false);
  const picked = providers.find((p) => p.id === form.requesterId);
  const hint =
    'The requesting clinician. Pick a provider or type a name. This never decides who pays.';
  if (form.requesterId !== null) {
    return (
      <div className="flex flex-col gap-1">
        <span className="font-medium text-muted">Referred by</span>
        <div
          className={`flex items-start justify-between gap-3 rounded-sm bg-sunken px-3 py-2 ${error ? 'border border-danger' : ''}`}
        >
          <span className="min-w-0 break-words">
            {picked ? `${picked.name} · ${PROVIDER_LABELS[picked.kind]}` : 'Not active any more'}
          </span>
          <LinkButton
            aria-label="Change who asked for the tests"
            onClick={() => {
              setRefocus(true);
              onChange({ requesterId: null, requester: '', facility: '', keep: false });
            }}
          >
            Change
          </LinkButton>
        </div>
        {error && (
          <p role="alert" className="text-danger">
            {error}
          </p>
        )}
        <p className="text-subtle">{hint}</p>
      </div>
    );
  }
  const words = form.requester.trim().toLowerCase();
  return (
    <PickField
      label="Referred by"
      placeholder="Provider or name"
      hint={hint}
      autoFocus={refocus}
      typed={form.requester}
      onTyped={(requester) => {
        onChange({ requester });
      }}
      error={error}
      disabled={form.self}
      picks={(words === ''
        ? []
        : providers.filter((p) => p.name.toLowerCase().includes(words))
      ).map((p) => ({
        id: p.id,
        label: `Pick ${p.name}`,
        content: (
          <>
            {p.name} <span className="text-muted">· {PROVIDER_LABELS[p.kind]}</span>
          </>
        ),
      }))}
      none={null}
      onPick={(id) => {
        const provider = providers.find((p) => p.id === id);
        const place = provider?.kind === 'hospital' || provider?.kind === 'clinic';
        onChange({
          requesterId: id,
          requester: '',
          ...(place ? { facility: provider.name } : {}),
        });
      }}
    />
  );
}
