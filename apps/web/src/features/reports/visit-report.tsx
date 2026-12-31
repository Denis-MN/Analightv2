// The report of one visit, on the visit page. REQ-REP-04, REQ-REP-07, REQ-LAB-10, D-119.
// Nobody issues a report by hand: approving results does. No result is shown here.
import { downloadReport, getReportCheckLink } from '@labflow/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { LoaderCircle } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { ActiveLab } from '../../shared/data/catalogue.js';
import {
  pdfState,
  reportsKey,
  visitReportQuery,
  type IssuedReport,
  type PdfState,
  type ReportVersion,
} from '../../shared/data/reports.js';
import { call } from '../../shared/lib/api.js';
import { useCleared } from '../../shared/lib/hooks.js';
import { actionError } from '../../shared/lib/step-up.js';
import { Button, LinkButton } from '../../shared/ui/button.js';
import { Badge, Card, ErrorNote, QuietNote } from '../../shared/ui/surface.js';
import { toast } from '../../shared/ui/toast.js';

const moment = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
const tell = (problem: string | null): void => {
  if (problem !== null) toast(problem);
};
export const NOT_VERIFIED = "Reports can't be issued until your lab is verified.";
const SOON = 'The PDF will be ready in a few seconds.';

export function VisitReport({
  active: { lab, permissions },
  visitId,
}: {
  readonly active: ActiveLab;
  readonly visitId: string;
}) {
  const cleared = useCleared();
  const query = useQuery({ ...visitReportQuery(lab.id, visitId), enabled: !cleared });
  const report = cleared ? undefined : query.data;
  return (
    <Card title="Report">
      {lab.status !== 'active' && <QuietNote>{NOT_VERIFIED}</QuietNote>}
      {report ? (
        <>
          <p className="font-mono">{report.number}</p>
          <Versions
            labId={lab.id}
            report={report}
            at={query.dataUpdatedAt}
            mayDownload={permissions.includes('reports.download')}
          />
        </>
      ) : report === null ? (
        lab.status === 'active' && (
          <p className="text-muted">No report yet. It is issued when results are approved.</p>
        )
      ) : query.error && !cleared ? (
        <div className="flex flex-col items-start gap-3">
          <ErrorNote>{actionError(query.error)}</ErrorNote>
          <LinkButton onClick={() => void query.refetch()}>Try again</LinkButton>
        </div>
      ) : (
        <p role="status" className="text-muted">
          Loading report…
        </p>
      )}
    </Card>
  );
}

/** Every version, newest first (REQ-REP-04). */
export function Versions({
  labId,
  report,
  at,
  mayDownload,
}: {
  readonly labId: string;
  readonly report: IssuedReport;
  /** When the report was loaded. */
  readonly at: number;
  readonly mayDownload: boolean;
}) {
  return (
    <div className="flex flex-col gap-5">
      <ul className="flex flex-col">
        {report.versions.map((v, i) => (
          <Version
            key={v.id}
            labId={labId}
            version={v}
            current={i === 0}
            pdf={pdfState(v, at)}
            mayDownload={mayDownload}
          />
        ))}
      </ul>
      <p className="text-muted">
        Every PDF is stored unchanged. Downloading again gives the same file.
      </p>
    </div>
  );
}

export function PdfChip({ pdf }: { readonly pdf: PdfState }) {
  if (pdf === 'ready') return null;
  if (pdf === 'late') return <Badge tone="amber">PDF not ready</Badge>;
  return (
    <Badge tone="neutral">
      <span className="flex items-center gap-1">
        <LoaderCircle
          role="img"
          aria-label="Preparing the PDF"
          className="size-3 motion-safe:animate-spin"
        />
        Preparing PDF
      </span>
    </Badge>
  );
}

/** Also asks for the PDF again when it is late. */
export function DownloadPdf({
  labId,
  version: v,
  pdf,
  label,
  variant,
  children,
}: {
  readonly labId: string;
  readonly version: ReportVersion;
  readonly pdf: PdfState;
  /** Which one, for a screen reader. */
  readonly label: string;
  readonly variant: 'primary' | 'secondary';
  readonly children: ReactNode;
}) {
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const download = async (): Promise<void> => {
    setBusy(true);
    try {
      const file = await call(downloadReport, { params: { labId, reportVersionId: v.id } });
      // The file is sent as an attachment, so the page stays where it is.
      if (file.state === 'ready') location.assign(file.url);
      else toast(SOON);
      if (pdf !== 'ready') {
        await client.invalidateQueries({ queryKey: [...reportsKey(labId), 'visit'] });
      }
    } catch (error) {
      tell(actionError(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button
      variant={variant}
      busy={busy}
      disabled={pdf === 'preparing'}
      title={pdf === 'preparing' ? SOON : undefined}
      aria-label={label}
      onClick={() => void download()}
    >
      {children}
    </Button>
  );
}

function Version({
  labId,
  version: v,
  current,
  pdf,
  mayDownload,
}: {
  readonly labId: string;
  readonly version: ReportVersion;
  readonly current: boolean;
  readonly pdf: PdfState;
  readonly mayDownload: boolean;
}) {
  const copy = async (): Promise<void> => {
    try {
      const { url } = await call(getReportCheckLink, {
        params: { labId, reportVersionId: v.id },
      });
      await navigator.clipboard.writeText(url);
      toast('Check link copied.');
    } catch (error) {
      tell(
        error instanceof DOMException
          ? "We couldn't copy the link. Try again."
          : actionError(error),
      );
    }
  };
  return (
    <li className="flex flex-col gap-3 border-b border-line py-4 first:pt-0 last:border-0">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">Version {v.version}</span>
        {current ? <Badge tone="green">Current</Badge> : <Badge tone="neutral">Replaced</Badge>}
        {v.interim && <Badge tone="amber">Interim</Badge>}
        {v.amended && <Badge tone="blue">Amended</Badge>}
        <PdfChip pdf={pdf} />
      </div>
      <p className="break-words text-muted">
        Issued {moment.format(Date.parse(v.issuedAt))}
        {v.approvedBy.length > 0 && ` · Approved by ${v.approvedBy.join(', ')}`}
      </p>
      {v.changes.map((c) => (
        <p key={c.test} className="break-words">
          {c.test} was amended. Reason: {c.reason}
        </p>
      ))}
      {pdf === 'late' && (
        <p>
          We couldn't build the PDF. We're trying again. If it's still not ready in 10 minutes, tell
          support.
        </p>
      )}
      {mayDownload && (
        <div className="flex flex-wrap gap-2">
          <DownloadPdf
            labId={labId}
            version={v}
            pdf={pdf}
            label={`Download PDF of version ${String(v.version)}`}
            variant={current ? 'primary' : 'secondary'}
          >
            Download PDF
          </DownloadPdf>
          {current && (
            <Button variant="secondary" onClick={() => void copy()}>
              Copy check link
            </Button>
          )}
        </div>
      )}
    </li>
  );
}
