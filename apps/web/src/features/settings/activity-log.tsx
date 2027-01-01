// W-29: what happened in the lab. REQ-CMP-02, security/68. Lab Admins and Auditors. Who, when
// and what, never what was written: the page a line links to shows that, and records the look.
import {
  ACTIVITY,
  ACTIVITY_AREAS,
  MONEY_EVENTS,
  searchActivity,
  type ActivityArea,
  type ActivityEvent,
  type AnswerOf,
  type MoneyKind,
  type Permission,
  type SentBodyOf,
} from '@labflow/contracts';
import { keepPreviousData, queryOptions, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState, type ReactNode } from 'react';
import { MONEY_LABELS } from '../../shared/data/billing.js';
import { addDays } from '../../shared/data/bookings.js';
import type { ActiveLab } from '../../shared/data/catalogue.js';
import { membersQuery } from '../../shared/data/members.js';
import { momentOf } from '../../shared/data/results.js';
import { call } from '../../shared/lib/api.js';
import { FIRST_DAY, isDay, todayHere } from '../../shared/lib/days.js';
import { useCleared } from '../../shared/lib/hooks.js';
import { actionError } from '../../shared/lib/step-up.js';
import { Button } from '../../shared/ui/button.js';
import { Checkbox, Field, SelectField } from '../../shared/ui/field.js';
import { Badge, Card, ErrorNote, QuietNote, textLink } from '../../shared/ui/surface.js';

type Line = AnswerOf<typeof searchActivity>['data'][number];

const AREAS: Readonly<Record<ActivityArea, string>> = {
  patients: 'Patients',
  bookings: 'Bookings',
  visits: 'Visits',
  results: 'Results',
  reports: 'Reports',
  billing: 'Billing',
  providers: 'Providers',
  catalogue: 'Catalogue',
  staff: 'Staff',
  settings: 'Lab settings',
};
const WORDS: Readonly<Record<ActivityEvent, string>> = {
  'patient.registered': 'Registered a patient',
  'patient.changed': "Changed a patient's details",
  'patient.deactivated': 'Deactivated a patient',
  'patient.reactivated': 'Reactivated a patient',
  'patient.limit_reached': 'Reached the hourly limit of patients shown',
  'booking.made': 'Booked a patient',
  'booking.changed': 'Changed a booking',
  'booking.arrived': 'Marked a booking as arrived',
  'booking.cancelled': 'Cancelled a booking',
  'visit.opened': 'Opened a visit',
  'visit.payer_changed': 'Changed who pays for a visit',
  'visit.form_added': 'Added a request form',
  'visit.form_erased': 'Erased a request form',
  'order.cancelled': 'Cancelled an order',
  'result.entered': 'Entered a result',
  'result.amended': 'Amended a result',
  'result.withdrawn': 'Withdrew an amendment',
  'result.returned': 'Sent back a result',
  'result.checked': 'Checked a result',
  'result.approved': 'Approved a result',
  'result.released': 'Released a result',
  'trend.exported': 'Saved a trend chart',
  'report.issued': 'Issued a report',
  'invoice.price_changed': 'Changed a price or discount',
  'invoice.sent': 'Printed or sent an invoice',
  'invoice.cancelled': 'Cancelled an invoice',
  'payment.recorded': 'Recorded a payment',
  'payment.voided': 'Voided a payment',
  'payment.split_changed': 'Changed how a payment is split',
  'provider_invoice.made': 'Made a provider invoice',
  'provider_invoice.sent': 'Sent a provider invoice',
  'provider_invoice.cancelled': 'Cancelled a provider invoice',
  'provider.added': 'Added a provider',
  'provider.changed': "Changed a provider's details",
  'provider.deactivated': 'Deactivated a provider',
  'provider.reactivated': 'Reactivated a provider',
  'test.added': 'Added a test or package',
  'test.changed': 'Changed a test or package',
  'test.price_changed': 'Changed the price of a test',
  'test.deactivated': 'Deactivated a test or package',
  'test.reactivated': 'Reactivated a test or package',
  'test.imported': 'Imported tests from a file',
  'category.changed': 'Changed the test categories',
  'member.invited': 'Invited someone',
  'member.invite_withdrawn': 'Withdrew an invite',
  'member.joined': 'Joined the lab',
  'member.changed': "Changed someone's details on reports",
  'member.suspended': 'Suspended someone',
  'member.reactivated': 'Reactivated someone',
  'member.removed': 'Removed someone',
  'member.signed_out': 'Signed someone out',
  'member.roles_changed': "Changed someone's roles",
  'member.permission_changed': "Changed someone's extra permissions",
  'doctor.asked': 'Asked a Doctor to be the designated Doctor',
  'doctor.opted_in': 'Accepted being the designated Doctor',
  'doctor.ended': 'Ended the designated Doctor',
  'settings.profile': 'Changed the lab profile',
  'settings.branding': 'Changed the branding',
  'settings.numbering': 'Changed the numbering',
  'settings.payments': 'Changed the payment details',
  'settings.approval': 'Changed result approval',
  'settings.roles': 'Changed the role settings',
  'settings.security': 'Changed the security settings',
  'settings.privacy_draft': 'Changed the privacy notice draft',
  'settings.privacy_published': 'Published the privacy notice',
  'view.patient': "Looked at a patient's page",
  'view.patients': 'Looked at a list with patients',
  'view.visit': 'Looked at a visit',
  'view.result': 'Looked at results',
  'view.report': 'Looked at a report',
  'view.invoice': 'Looked at an invoice',
  'view.provider': "Looked at a provider's page",
  'view.page': 'Looked at a page',
};
const CELL = 'px-3 py-3 align-top';

export function ActivityLog({
  active,
  day,
  kind,
}: {
  readonly active: ActiveLab;
  /** From the daily money card. */
  readonly day: string | undefined;
  readonly kind: MoneyKind | undefined;
}) {
  const { lab, permissions } = active;
  const cleared = useCleared();
  const today = todayHere();
  const [from, setFrom] = useState(day ?? addDays(today, -29));
  const [to, setTo] = useState(day ?? today);
  const [membershipId, setMembershipId] = useState('');
  const [area, setArea] = useState('');
  const [views, setViews] = useState(false);
  const [only, setOnly] = useState(kind);
  /** Where each page after the first starts. */
  const [pages, setPages] = useState<readonly string[]>([]);
  const members = useQuery({
    ...membersQuery(lab.id),
    enabled: permissions.includes('members.read'),
  });
  const restart = () => {
    setPages([]);
  };
  const ask = (set: (value: string) => void) => (e: { target: { value: string } }) => {
    set(e.target.value);
    restart();
  };
  const days = isDay(from) && isDay(to);
  const wrong = !days
    ? null
    : from > to
      ? 'Choose a day after From.'
      : addDays(from, 365) < to
        ? 'Choose a year or less.'
        : null;
  const body = {
    from,
    to,
    membershipId: membershipId === '' ? null : membershipId,
    area: ACTIVITY_AREAS.find((a) => a === area) ?? null,
    views: only === undefined && views,
    events: only === undefined ? null : [...MONEY_EVENTS[only]],
    before: pages.at(-1) ?? null,
  };
  return (
    <Card title="Activity log">
      <p className="text-muted">
        Who did what in your lab. Nobody can change or delete a line. To see what was written, open
        the page it links to.
      </p>
      <section aria-label="Find activity" className="flex flex-wrap items-end gap-5">
        {members.data && (
          <SelectField
            label="Person"
            value={membershipId}
            onChange={ask(setMembershipId)}
            options={[
              { value: '', label: 'Everyone' },
              ...members.data.map((m) => ({ value: m.id, label: m.displayName ?? m.fullName })),
            ]}
          />
        )}
        {only === undefined && (
          <SelectField
            label="Area"
            value={area}
            onChange={ask(setArea)}
            options={[
              { value: '', label: 'All' },
              ...ACTIVITY_AREAS.map((value) => ({ value, label: AREAS[value] })),
            ]}
          />
        )}
        <Field label="From" type="date" min={FIRST_DAY} value={from} onChange={ask(setFrom)} />
        <Field
          label="To"
          type="date"
          min={FIRST_DAY}
          value={to}
          onChange={ask(setTo)}
          error={wrong}
        />
        {only === undefined && (
          <div className="pb-2">
            <Checkbox
              label="Show views as well"
              checked={views}
              onChange={(e) => {
                setViews(e.target.checked);
                restart();
              }}
            />
          </div>
        )}
      </section>
      {only !== undefined && (
        <div className="flex flex-wrap items-center gap-3">
          <Badge tone="amber">Only: {MONEY_LABELS[only]}</Badge>
          <Button
            variant="secondary"
            onClick={() => {
              setOnly(undefined);
              restart();
            }}
          >
            Show everything
          </Button>
        </div>
      )}
      {(only === 'written_off' || only === 'large_discount') && (
        <QuietNote>Every price and discount change is listed, the small ones too.</QuietNote>
      )}
      {cleared ? null : !days || wrong !== null ? (
        <p role="status" className="text-muted">
          Choose both dates.
        </p>
      ) : (
        <Found
          active={active}
          body={body}
          first={pages.length === 0}
          onOlder={(next) => {
            setPages([...pages, next]);
          }}
          onNewer={() => {
            setPages(pages.slice(0, -1));
          }}
        />
      )}
    </Card>
  );
}

type Body = SentBodyOf<typeof searchActivity>;
const activityQuery = (labId: string, body: Body) =>
  queryOptions({
    queryKey: ['lab', labId, 'activity', body],
    queryFn: ({ signal }) => call(searchActivity, { params: { labId }, body, signal }),
  });

function Found({
  active: { lab, permissions },
  body,
  first,
  onOlder,
  onNewer,
}: {
  readonly active: ActiveLab;
  readonly body: Body;
  readonly first: boolean;
  readonly onOlder: (next: string) => void;
  readonly onNewer: () => void;
}) {
  const { data, error, isPlaceholderData, refetch } = useQuery({
    ...activityQuery(lab.id, body),
    placeholderData: keepPreviousData,
  });
  if (error) {
    return (
      <>
        <ErrorNote>{actionError(error)}</ErrorNote>
        <Button className="self-start" onClick={() => void refetch()}>
          Try again
        </Button>
      </>
    );
  }
  if (!data) {
    return (
      <p role="status" className="text-muted">
        Loading activity…
      </p>
    );
  }
  const { next } = data;
  return (
    <>
      {data.data.length === 0 ? (
        <p role="status" className="text-muted">
          Nothing here. Change the filters to see more.
        </p>
      ) : (
        <div
          aria-busy={isPlaceholderData}
          className="relative overflow-x-auto aria-busy:opacity-70"
        >
          <table aria-label="Activity" className="w-full min-w-[600px] border-collapse text-left">
            <thead>
              <tr className="border-b border-line">
                {['When', 'Who', 'What', 'Area'].map((name) => (
                  <th key={name} scope="col" className={`text-small text-subtle ${CELL}`}>
                    {name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.data.map((l) => (
                <tr key={l.id} className="border-b border-line last:border-0">
                  <td className={`whitespace-nowrap ${CELL}`}>{momentOf(l.at)}</td>
                  <td className={`break-words ${CELL}`}>{l.by ?? 'Laki Health'}</td>
                  <td className={CELL}>
                    <p>
                      {WORDS[l.event]}
                      {l.times > 1 && ` (${String(l.times)} times)`}
                    </p>
                    <Open line={l} labSlug={lab.slug} can={(p) => permissions.includes(p)} />
                  </td>
                  <td className={CELL}>
                    <Badge tone="neutral">{AREAS[ACTIVITY[l.event]]}</Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {(!first || next !== null) && (
        <div className="flex gap-2">
          <Button variant="secondary" disabled={first || isPlaceholderData} onClick={onNewer}>
            Newer
          </Button>
          <Button
            variant="secondary"
            disabled={next === null || isPlaceholderData}
            onClick={() => {
              if (next !== null) onOlder(next);
            }}
          >
            Older
          </Button>
        </div>
      )}
    </>
  );
}

function Open({
  line: { target },
  labSlug,
  can,
}: {
  readonly line: Line;
  readonly labSlug: string;
  readonly can: (permission: Permission) => boolean;
}): ReactNode {
  if (target === null) return null;
  const { kind, id, providerId } = target;
  if (kind === 'patient' && can('patients.read')) {
    return (
      <Link to="/l/$labSlug/patients/$patientId" params={{ labSlug, patientId: id }} className={textLink}>
        Open the patient
      </Link>
    ); // prettier-ignore
  }
  if (kind === 'visit' && can('orders.read')) {
    return (
      <Link to="/l/$labSlug/visits/$visitId" params={{ labSlug, visitId: id }} className={textLink}>
        Open the visit
      </Link>
    );
  }
  if (kind === 'invoice' && can('billing.read')) {
    return (
      <Link to="/l/$labSlug/finance/invoices/$invoiceId" params={{ labSlug, invoiceId: id }} className={textLink}>
        Open the invoice
      </Link>
    ); // prettier-ignore
  }
  if (kind === 'provider_invoice' && providerId !== null && can('billing.read')) {
    return (
      <Link to="/l/$labSlug/finance/providers/$providerId/invoices/$prvId" params={{ labSlug, providerId, prvId: id }} className={textLink}>
        Open the invoice
      </Link>
    ); // prettier-ignore
  }
  if (kind === 'provider' && can('providers.read')) {
    return (
      <Link to="/l/$labSlug/finance/providers/$providerId" params={{ labSlug, providerId: id }} className={textLink}>
        Open the provider
      </Link>
    ); // prettier-ignore
  }
  return null;
}
