// W-20 Profile. REQ-SET-01, SEC-C-32.
import { useState, type SyntheticEvent } from 'react';
import { Field } from '../../shared/ui/field.js';
import { Badge, Card } from '../../shared/ui/surface.js';
import { SaveRow } from '../../shared/ui/save-row.js';
import { useSaveLab, type FormProps } from './save.js';

const FIELDS = {
  name: { label: 'Lab name', max: 120, wrong: 'Enter the lab name.' },
  licenceNumber: { label: 'Licence number', max: 60, wrong: 'Enter the licence number.' },
  phone: {
    label: 'Phone',
    max: 20,
    wrong: 'Enter a phone number. Digits and spaces only, with + in front if you like.',
  },
  email: { label: 'Email', max: 254, wrong: 'Enter a full email address.' },
  address: { label: 'Address', max: 300, wrong: 'Enter the address.' },
  city: { label: 'City', max: 80, wrong: 'Enter the city.' },
  poBox: { label: 'P.O. Box', max: 40, wrong: 'Check the P.O. Box.' },
} as const;
type Name = keyof typeof FIELDS;
const NAMES = Object.keys(FIELDS) as Name[];
const OPTIONAL: Name = 'poBox';
const EMPTIED = "This field can't be emptied once set. Change it instead.";

export function ProfileForm({ settings, readOnly, onSaved }: FormProps) {
  const saved = (name: Name): string => settings[name] ?? '';
  const start = () => Object.fromEntries(NAMES.map((n) => [n, saved(n)])) as Record<Name, string>;
  const [values, setValues] = useState(start);
  const [wrong, setWrong] = useState<ReadonlySet<Name>>(new Set());
  const { save, busy, problem } = useSaveLab({ settings, onSaved });
  const changed = NAMES.filter((n) => values[n].trim() !== saved(n));

  const submit = async (event: SyntheticEvent): Promise<void> => {
    event.preventDefault();
    if (busy || readOnly) return;
    // Emptied by mistake. A field that never had a value can wait.
    const missing = changed.filter((n) => n !== OPTIONAL && !values[n].trim());
    setWrong(new Set(missing));
    if (missing.length > 0) return;
    const fields = await save(
      Object.fromEntries(changed.map((n) => [n, values[n].trim() || null])),
    );
    if (fields.length > 0) {
      setWrong(new Set(NAMES.filter((n) => fields.some((f) => f.pointer === `/body/${n}`))));
    }
  };

  const field = (name: Name, extra: Partial<Parameters<typeof Field>[0]> = {}) => (
    <Field
      label={FIELDS[name].label}
      name={name}
      maxLength={FIELDS[name].max}
      disabled={readOnly}
      value={values[name]}
      error={wrong.has(name) ? (values[name].trim() ? FIELDS[name].wrong : EMPTIED) : null}
      onChange={(e) => {
        setValues({ ...values, [name]: e.target.value });
        setWrong(new Set([...wrong].filter((n) => n !== name)));
      }}
      {...extra}
    />
  );
  const review = 'Changing it after verification sends the lab for a quick platform review.';
  return (
    <form className="flex flex-col gap-5" noValidate onSubmit={(e) => void submit(e)}>
      <Card title="Profile">
        {problem}
        {field('name', { hint: review })}
        {field('licenceNumber', {
          hint: review,
          className: 'font-mono',
          labelEnd: settings.licenceReviewRequired ? (
            <Badge tone="amber">In review</Badge>
          ) : (
            settings.status === 'active' &&
            settings.licenceNumber !== null && <Badge tone="green">Verified</Badge>
          ),
        })}
        <div className="grid gap-5 sm:grid-cols-2">
          {field('phone', { type: 'tel' })}
          {field('email', { type: 'email' })}
        </div>
        {field('address')}
        <div className="grid gap-5 sm:grid-cols-2">
          {field('city')}
          {field('poBox')}
        </div>
      </Card>
      {!readOnly && (
        <SaveRow
          dirty={changed.length > 0}
          busy={busy}
          onCancel={() => {
            setValues(start());
            setWrong(new Set());
          }}
        />
      )}
    </form>
  );
}
