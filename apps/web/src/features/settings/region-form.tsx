// W-25 Region. REQ-SET-06, D-14.
import { useState, type SyntheticEvent } from 'react';
import { SelectField } from '../../shared/ui/field.js';
import { Card } from '../../shared/ui/surface.js';
import { SaveRow } from '../../shared/ui/save-row.js';
import { useSaveLab, type FormProps } from './save.js';

const COUNTRIES = ['KE', 'UG', 'TZ', 'RW', 'BI', 'ET', 'SS', 'SO', 'CD'];
const CURRENCIES = ['KES', 'UGX', 'TZS', 'RWF', 'BIF', 'ETB', 'SSP', 'SOS', 'CDF', 'USD'];
const ZONES = [
  'Africa/Nairobi',
  'Africa/Kampala',
  'Africa/Dar_es_Salaam',
  'Africa/Kigali',
  'Africa/Bujumbura',
  'Africa/Addis_Ababa',
  'Africa/Juba',
  'Africa/Mogadishu',
  'Africa/Kinshasa',
  'Africa/Lubumbashi',
];

const country = new Intl.DisplayNames('en', { type: 'region' });
const currency = new Intl.DisplayNames('en', { type: 'currency' });
function zoneName(timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, timeZoneName: 'long' }).formatToParts(
    0,
  );
  const long = parts.find((p) => p.type === 'timeZoneName')?.value ?? timeZone;
  return `${long} (${(timeZone.split('/').at(-1) ?? timeZone).replaceAll('_', ' ')})`;
}

/** What the lab has now is always offered, even when it isn't on our short list. */
const options = (list: readonly string[], now: string, name: (value: string) => string) =>
  (list.includes(now) ? list : [now, ...list]).map((value) => ({ value, label: name(value) }));

export function RegionForm({ settings, readOnly, onSaved }: FormProps) {
  const start = {
    countryCode: settings.countryCode,
    currency: settings.currency,
    timezone: settings.timezone,
  };
  const [values, setValues] = useState(start);
  const [today] = useState(() => new Date());
  const { save, busy, problem } = useSaveLab({ settings, onSaved });
  const names = Object.keys(start) as (keyof typeof start)[];
  const changed = names.filter((n) => values[n] !== start[n]);

  const submit = async (event: SyntheticEvent): Promise<void> => {
    event.preventDefault();
    if (busy || readOnly) return;
    await save(Object.fromEntries(changed.map((n) => [n, values[n]])));
  };
  const select = (name: keyof typeof start, label: string, list: ReturnType<typeof options>) => (
    <SelectField
      label={label}
      options={list}
      disabled={readOnly}
      value={values[name]}
      onChange={(e) => {
        setValues({ ...values, [name]: e.target.value });
      }}
    />
  );
  const when = new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: values.timezone,
  }).format(today);
  const amount = new Intl.NumberFormat('en-KE', { minimumFractionDigits: 2 }).format(3450);
  return (
    <form className="flex flex-col gap-5" noValidate onSubmit={(e) => void submit(e)}>
      <Card title="Region">
        {problem}
        {select(
          'countryCode',
          'Country',
          options(COUNTRIES, settings.countryCode, (c) => country.of(c) ?? c),
        )}
        {select(
          'currency',
          'Currency',
          options(CURRENCIES, settings.currency, (c) => `${c}, ${currency.of(c) ?? c}`),
        )}
        {select('timezone', 'Time zone', options(ZONES, settings.timezone, zoneName))}
        <p className="rounded-sm bg-sunken px-3 py-2">
          Collected {when} · Total {values.currency} {amount}
        </p>
        <p className="text-subtle">
          Currency can't change once you have invoices. Your data stays in Kenya whatever you pick
          here.
        </p>
      </Card>
      {!readOnly && (
        <SaveRow
          dirty={changed.length > 0}
          busy={busy}
          onCancel={() => {
            setValues(start);
          }}
        />
      )}
    </form>
  );
}
