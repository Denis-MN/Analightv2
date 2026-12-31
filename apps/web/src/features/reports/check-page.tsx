// P-10: is this report genuine? REQ-REP-06, D-40, D-119. Opened by the QR on a report,
// by anyone, usually on a phone. The answer says nothing about the patient.
import { checkReport, PRODUCT_NAME, type AnswerOf } from '@labflow/contracts';
import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { call, isApiError } from '../../shared/lib/api.js';
import { useTitle } from '../../shared/lib/hooks.js';
import { dayOf } from '../../shared/lib/labels.js';
import { actionError } from '../../shared/lib/step-up.js';
import { Button } from '../../shared/ui/button.js';
import { Badge, ErrorNote } from '../../shared/ui/surface.js';

export function CheckPage({ code }: { readonly code: string }) {
  useTitle('Report check');
  const { data, error, refetch, isFetching } = useQuery({
    queryKey: ['report-check', code],
    queryFn: () => call(checkReport, { body: { code } }),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  return (
    <main className="mx-auto flex min-h-full w-full max-w-[480px] flex-col gap-5 px-4 py-8">
      <div className="flex items-center gap-2">
        <img src="/brand/laki-health-icon-blue.svg" alt="" width={22} height={22} />
        <h1 className="text-h3">{PRODUCT_NAME} report check</h1>
      </div>
      <div
        aria-live="polite"
        className="flex flex-col items-start gap-5 rounded-lg border border-line bg-surface p-6 shadow-sm"
      >
        {data ? (
          <Found report={data} />
        ) : isApiError(error, 'NOT_FOUND') ? (
          <>
            <Badge tone="red">Not found</Badge>
            <p>Scan the full code again, or ask the lab that gave you the report.</p>
          </>
        ) : error ? (
          <>
            <ErrorNote>{actionError(error)}</ErrorNote>
            <Button busy={isFetching} onClick={() => void refetch()}>
              Try again
            </Button>
          </>
        ) : (
          <p className="text-muted">Checking the report…</p>
        )}
      </div>
    </main>
  );
}

const Line = ({ name, children }: { readonly name: string; readonly children: ReactNode }) => (
  <div>
    <dt className="text-muted">{name}</dt>
    <dd className="font-medium break-words">{children}</dd>
  </div>
);

const CHIPS = {
  valid: { tone: 'green', label: 'Valid' },
  amended: { tone: 'amber', label: 'Amended' },
  replaced: { tone: 'neutral', label: 'Replaced' },
} as const;

function Found({ report: r }: { readonly report: AnswerOf<typeof checkReport> }) {
  // A newer version exists. The words say so for both, whichever way it changed (D-124).
  const old = r.status !== 'valid';
  return (
    <>
      <div className="flex flex-wrap gap-2">
        <Badge tone={CHIPS[r.status].tone}>{CHIPS[r.status].label}</Badge>
        {r.interim && !old && <Badge tone="amber">Interim</Badge>}
      </div>
      {old ? (
        <p>A newer version of this report exists. Ask the lab for the latest one.</p>
      ) : (
        r.interim && (
          <p>Some tests in this visit aren't approved yet. The lab will issue a final report.</p>
        )
      )}
      <dl className="flex w-full flex-col gap-3">
        <Line name="Laboratory">{r.laboratory}</Line>
        <Line name="Lab status">{r.verified ? 'Verified' : 'Not verified'}</Line>
        {r.licenceNumber !== null && (
          <Line name="Licence number">
            <span className="font-mono">{r.licenceNumber}</span>
          </Line>
        )}
        <Line name="Report number">
          <span className="font-mono">{r.reportNumber}</span>
        </Line>
        <Line name="Report date">{dayOf(r.reportDate)}</Line>
      </dl>
      <p className="border-t border-line pt-5 text-muted">
        For privacy, this page never shows patient details. Compare the report number with the one
        printed on your report.
      </p>
    </>
  );
}
