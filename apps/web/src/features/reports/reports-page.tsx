// W-11: the reports archive. REQ-REP-01, REQ-REP-04, REQ-REP-07, SEC-B-06, SEC-C-51.
// One row for each visit. No result is shown here, only names, days and people.
import { REPORT_STATUSES, REPORTS_PER_PAGE } from '@labflow/contracts';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { useId, useState } from 'react';
import type { ActiveLab } from '../../shared/data/catalogue.js';
import {
  pdfState,
  reportSearchQuery,
  visitReportQuery,
  type ArchiveRow,
  type ReportSearch,
} from '../../shared/data/reports.js';
import { useCleared, useSettled, useTitle, useWide } from '../../shared/lib/hooks.js';
import { actionError } from '../../shared/lib/step-up.js';
import { Button } from '../../shared/ui/button.js';
import { Field, SelectField } from '../../shared/ui/field.js';
import { Badge, ErrorNote, QuietNote, textLink } from '../../shared/ui/surface.js';
import { DownloadPdf, NOT_VERIFIED, PdfChip, Versions } from './visit-report.js';

type Status = (typeof REPORT_STATUSES)[number];
const STATUS: Readonly<
  Record<
    Status,
    { readonly label: string; readonly tone: 'green' | 'blue' | 'amber' | 'red' | 'neutral' }
  >
> = {
  released: { label: 'Released', tone: 'green' },
  amended: { label: 'Amended', tone: 'blue' },
  waiting: { label: 'Waiting for approval', tone: 'amber' },
  sent_back: { label: 'Sent back', tone: 'red' },
  not_released: { label: 'Not released', tone: 'neutral' },
};
const WHEN = [
  { value: '', label: 'Any day' },
  { value: '1', label: 'Today' },
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
  { value: 'pick', label: 'Pick dates' },
];
const ANY = { value: '', label: 'All' };
const FIRST_DAY = '2000-01-01';
/** Typing a year passes through 0002 on its way, and every search is counted. */
const isDay = (day: string): boolean => day >= FIRST_DAY && day < '2100';

const moment = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' });

export function ReportsPage({ active }: { readonly active: ActiveLab }) {
  useTitle('Reports');
  const { lab } = active;
  const cleared = useCleared();
  const [typed, setTyped] = useState('');
  const [status, setStatus] = useState('');
  const [when, setWhen] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [payment, setPayment] = useState('');
  const [page, setPage] = useState(1);
  const term = useSettled(typed.trim());
  const days = { 1: 1, 7: 7, 30: 30 } as const;
  const between = when === 'pick' && isDay(from) && isDay(to) && from <= to;
  const search: ReportSearch = {
    term,
    status: REPORT_STATUSES.find((s) => s === status) ?? null,
    released: between
      ? { kind: 'between', from, to }
      : when === '1' || when === '7' || when === '30'
        ? { kind: 'last', days: days[when] }
        : null,
    payment: payment === 'cash' || payment === 'credit' ? payment : null,
    page,
  };
  /** A new question starts at the first page. */
  const ask = (set: (value: string) => void) => (e: { target: { value: string } }) => {
    set(e.target.value);
    setPage(1);
  };
  return (
    <>
      <div>
        <h1 className="text-h1">Reports</h1>
        <p className="text-muted">One row per visit. Open a row to see every version.</p>
      </div>
      {lab.status !== 'active' && <QuietNote>{NOT_VERIFIED}</QuietNote>}
      <section
        aria-label="Find reports"
        className="flex flex-wrap items-end gap-5 rounded-lg border border-line bg-surface p-6 shadow-sm"
      >
        <div className="min-w-[240px] flex-1">
          <Field
            label="Search reports"
            type="search"
            placeholder="Patient name, ID or report number"
            autoComplete="off"
            spellCheck={false}
            maxLength={100}
            value={typed}
            onChange={ask(setTyped)}
          />
        </div>
        <SelectField
          label="Status"
          value={status}
          onChange={ask(setStatus)}
          options={[
            ANY,
            ...REPORT_STATUSES.map((value) => ({ value, label: STATUS[value].label })),
          ]}
        />
        <SelectField label="Released" value={when} onChange={ask(setWhen)} options={WHEN} />
        {when === 'pick' && (
          <>
            <Field label="From" type="date" min={FIRST_DAY} value={from} onChange={ask(setFrom)} />
            <Field
              label="To"
              type="date"
              min={FIRST_DAY}
              value={to}
              onChange={ask(setTo)}
              error={isDay(from) && isDay(to) && from > to ? 'Choose a day after From.' : null}
            />
          </>
        )}
        <SelectField
          label="Payment"
          value={payment}
          onChange={ask(setPayment)}
          options={[ANY, { value: 'cash', label: 'Cash' }, { value: 'credit', label: 'Credit' }]}
        />
      </section>
      {!cleared &&
        (when === 'pick' && !between ? (
          <p role="status" className="text-muted">
            Choose both dates.
          </p>
        ) : (
          <Results active={active} search={search} onPage={setPage} />
        ))}
    </>
  );
}

/** Taken off the page while a shared computer is locked, so nothing found stays. */
function Results({
  active,
  search,
  onPage,
}: {
  readonly active: ActiveLab;
  readonly search: ReportSearch;
  readonly onPage: (page: number) => void;
}) {
  const { data, error, isPlaceholderData, refetch } = useQuery({
    ...reportSearchQuery(active.lab.id, search),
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
        Loading reports…
      </p>
    );
  }
  const { page = 1 } = search;
  const { total } = data;
  const first = (page - 1) * REPORTS_PER_PAGE + 1;
  return (
    <section
      aria-label="Reports found"
      aria-busy={isPlaceholderData}
      className="flex flex-col gap-4 rounded-lg border border-line bg-surface p-6 shadow-sm aria-busy:opacity-70"
    >
      {data.data.length > 0 && (
        <ul className="flex flex-col">
          {data.data.map((r) => (
            <VisitRow key={r.visitId} active={active} row={r} />
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p role="status" className="text-muted">
          {total === 0
            ? 'No visit matches. Check the spelling, or change the filters.'
            : data.data.length === 0
              ? `Nothing on this page. ${String(total)} visits in all`
              : `Showing ${String(first)} to ${String(first + data.data.length - 1)} of ${String(total)} ${total === 1 ? 'visit' : 'visits'}`}
        </p>
        {total > REPORTS_PER_PAGE && (
          <div className="flex gap-2">
            <Button
              variant="secondary"
              disabled={page === 1 || isPlaceholderData}
              onClick={() => {
                onPage(page - 1);
              }}
            >
              Previous
            </Button>
            <Button
              variant="secondary"
              disabled={page * REPORTS_PER_PAGE >= total || isPlaceholderData}
              onClick={() => {
                onPage(page + 1);
              }}
            >
              Next
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}

function VisitRow({ active, row }: { readonly active: ActiveLab; readonly row: ArchiveRow }) {
  const { lab, permissions } = active;
  const wide = useWide();
  const [open, setOpen] = useState(false);
  const panel = useId();
  // Only this visit is asked about while its PDF is made, not the whole list again.
  const waiting = row.report?.versions.some((v) => !v.ready) === true;
  const own = useQuery({ ...visitReportQuery(lab.id, row.visitId), enabled: waiting });
  const report = own.data ?? row.report;
  const current = report?.versions[0];
  const pdf = current && pdfState(current, own.dataUpdatedAt || Date.now());
  const status = STATUS[row.status];
  const mayDownload = permissions.includes('reports.download');
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <li className="flex flex-col gap-3 border-b border-line py-4 first:pt-0 last:border-0">
      <div className="grid items-start gap-x-5 gap-y-2 lg:grid-cols-[minmax(0,11rem)_minmax(0,1fr)_minmax(0,1.2fr)_auto]">
        <div className="flex min-w-0 items-start gap-1">
          {report ? (
            <button
              type="button"
              aria-expanded={open}
              aria-controls={panel}
              aria-label={`Versions of ${report.number}`}
              className="-ml-2 grid size-9 shrink-0 place-items-center rounded-sm text-muted hover:bg-sunken"
              onClick={() => {
                setOpen(!open);
              }}
            >
              <Chevron aria-hidden className="size-5" />
            </button>
          ) : (
            wide && <span aria-hidden className="-ml-2 size-9 shrink-0" />
          )}
          <span className="flex min-w-0 flex-col pt-2">
            <Link
              to="/l/$labSlug/visits/$visitId"
              params={{ labSlug: lab.slug, visitId: row.visitId }}
              className={`font-mono whitespace-nowrap ${textLink}`}
            >
              {report?.number ?? row.visitNumber}
            </Link>
            <span className="text-small font-mono text-muted">
              {report ? row.visitNumber : 'No report yet'}
            </span>
          </span>
        </div>
        <div className="min-w-0 pt-2">
          <p className="font-medium break-words">{row.patient.fullName}</p>
          <p className="text-small font-mono text-muted">{row.patient.patientNumber}</p>
        </div>
        <div className="min-w-0 pt-2">
          <p className="break-words">{row.tests.join(', ')}</p>
          {current && (
            <p className="text-small break-words text-muted">
              {moment.format(Date.parse(current.issuedAt))}
              {current.approvedBy.length > 0 && ` · Approved by ${current.approvedBy.join(', ')}`}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2 lg:justify-end">
          <Badge tone={status.tone}>{status.label}</Badge>
          {current?.interim && <Badge tone="amber">Interim</Badge>}
          {pdf && <PdfChip pdf={pdf} />}
          {current && pdf && mayDownload && (
            <DownloadPdf
              labId={lab.id}
              version={current}
              pdf={pdf}
              label={`Download PDF of ${report.number}`}
              variant="secondary"
            >
              PDF
            </DownloadPdf>
          )}
        </div>
      </div>
      {report && open && (
        <div id={panel} className="rounded-sm bg-sunken p-4">
          <Versions
            labId={lab.id}
            report={report}
            at={own.dataUpdatedAt || Date.now()}
            mayDownload={mayDownload}
          />
        </div>
      )}
    </li>
  );
}
