// "Is it the same person?" (W-03). Shows the least that can answer it, and
// never stops anyone: families share phones.
import { phoneNumber } from '@labflow/contracts';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { useSettled } from '../../shared/lib/hooks.js';
import { Button } from '../../shared/ui/button.js';
import {
  ageLabel,
  SEX_LABELS,
  similarQuery,
  type ActiveLab,
  type Patient,
} from '../../shared/data/patients.js';
import { dayFrom, formOf, type PatientForm } from './form.js';

/** What to look for, or null. When editing, only what changed. */
function lookFor(form: PatientForm, patient?: Patient): string | null {
  const before = patient && formOf(patient);
  const phone = phoneNumber(form.phone);
  const day = form.bornUnknown ? null : dayFrom(form.born);
  const name = form.fullName.trim();
  const byPhone = phone !== null && phone !== before?.phone;
  const byName =
    name !== '' && day !== null && (name !== before?.fullName || form.born !== before.born);
  if (!byPhone && !byName) return null;
  return JSON.stringify({
    ...(byPhone ? { phone } : {}),
    ...(byName ? { fullName: name, birthDate: day } : {}),
    ...(patient ? { exceptId: patient.id } : {}),
  });
}

export function SimilarPatients({
  lab,
  form,
  patient,
  onLeave,
}: {
  readonly lab: ActiveLab['lab'];
  readonly form: PatientForm;
  /** The one being edited. */
  readonly patient?: Patient | undefined;
  readonly onLeave: () => void;
}) {
  const navigate = useNavigate();
  const [ignored, setIgnored] = useState<string | null>(null);
  const asked = useSettled(lookFor(form, patient));
  const found = useQuery({
    ...similarQuery(lab.id, JSON.parse(asked ?? '{}') as object),
    enabled: asked !== null,
  }).data;
  const first = asked === null || asked === ignored ? undefined : found?.[0];
  return (
    <div role="status" className="empty:hidden">
      {first && (
        <div className="flex flex-col gap-3 rounded-md bg-badge-amber-bg p-4 text-badge-amber-fg">
          <p className="font-semibold">
            {first.match === 'phone'
              ? 'This phone number is already on a patient.'
              : 'A patient with this name and date of birth is already registered.'}
          </p>
          <ul className="flex flex-col gap-2">
            {found?.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-3">
                <span>
                  {p.initials} · <span className="font-mono">{p.patientNumber}</span> ·{' '}
                  {ageLabel(p.age)} · {SEX_LABELS[p.sex]}
                </span>
                <Button
                  variant="secondary"
                  aria-label={`Open that patient, ${p.patientNumber}`}
                  onClick={() => {
                    onLeave();
                    void navigate({
                      to: '/l/$labSlug/patients/$patientId',
                      params: { labSlug: lab.slug, patientId: p.id },
                    });
                  }}
                >
                  Open that patient
                </Button>
              </li>
            ))}
          </ul>
          <Button
            variant="secondary"
            className="self-start"
            onClick={() => {
              setIgnored(asked);
            }}
          >
            {patient ? 'No, keep editing' : 'No, keep registering'}
          </Button>
        </div>
      )}
    </div>
  );
}
