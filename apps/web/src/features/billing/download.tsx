// "Download PDF" of one invoice (W-15, W-16). REQ-FIN-02, REQ-FIN-08, D-02, D-46.
import { downloadInvoice } from '@labflow/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { billingKey } from '../../shared/data/billing.js';
import { visitsKey } from '../../shared/data/visits.js';
import { call } from '../../shared/lib/api.js';
import { actionError } from '../../shared/lib/step-up.js';
import { Button } from '../../shared/ui/button.js';
import { toast } from '../../shared/ui/toast.js';

/** It takes a few seconds the first time, and after anything on the invoice changed. */
const ASK_AGAIN_MS = [1_000, 2_000, 3_000, 4_000, 5_000, 5_000];
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function DownloadInvoice({
  labId,
  invoiceId,
}: {
  readonly labId: string;
  readonly invoiceId: string;
}) {
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  // Gone when the page is left or a shared computer locks. Nothing downloads after that.
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  const ask = async (): Promise<string | null> => {
    for (const again of [...ASK_AGAIN_MS, null]) {
      const file = await call(downloadInvoice, { params: { labId, invoiceId } });
      if (file.state === 'ready') return file.url;
      if (again === null) break;
      await wait(again);
      if (!here.current) break;
    }
    return null;
  };
  const download = async (): Promise<void> => {
    setBusy(true);
    try {
      const url = await ask();
      if (!here.current) return;
      if (url === null) {
        toast('The PDF is taking longer than usual. Try again in a minute.');
        return;
      }
      // The file is sent as an attachment, so the page stays where it is.
      location.assign(url);
      // It may be Sent now, here and on the visit.
      await Promise.all([
        client.invalidateQueries({ queryKey: billingKey(labId) }),
        client.invalidateQueries({ queryKey: visitsKey(labId) }),
      ]);
    } catch (error) {
      const problem = actionError(error);
      if (problem !== null) toast(problem);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button variant="secondary" busy={busy} onClick={() => void download()}>
      {busy ? 'Preparing PDF' : 'Download PDF'}
    </Button>
  );
}
