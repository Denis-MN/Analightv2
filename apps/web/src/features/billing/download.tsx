// "Download PDF" and "Print" of one invoice, a patient's (W-15) or a provider's (W-35). W-16. REQ-FIN-02, REQ-FIN-08, D-02, D-46.
import type { AnswerOf, downloadInvoice } from '@labflow/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { billingKey } from '../../shared/data/billing.js';
import { visitsKey } from '../../shared/data/visits.js';
import { actionError } from '../../shared/lib/step-up.js';
import { Button } from '../../shared/ui/button.js';
import { toast } from '../../shared/ui/toast.js';

/** It takes a few seconds the first time, and after anything on the invoice changed. */
const ASK_AGAIN_MS = [1_000, 2_000, 3_000, 4_000, 5_000, 5_000];
/**
 * Asks until the PDF is made. null: it takes too long, or nobody is there any more.
 */
export async function untilMade<T extends { readonly state: string }>(
  ask: () => Promise<T>,
  here: { readonly current: boolean },
): Promise<Exclude<T, { readonly state: 'preparing' }> | null> {
  for (const again of [...ASK_AGAIN_MS, null]) {
    const answer = await ask();
    if (answer.state !== 'preparing') {
      return answer as Exclude<T, { readonly state: 'preparing' }>;
    }
    if (again === null) break;
    await wait(again);
    if (!here.current) break;
  }
  return null;
}
/** false once the page is left or a shared computer locks. Nothing opens after that. */
export function useHere(): { readonly current: boolean } {
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  return here;
}
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
export type Use = 'save' | 'print';

/** A browser opens a new tab only soon after a press. An old browser can't say, so try. */
const mayOpenTab = (): boolean =>
  (navigator as Partial<Navigator>).userActivation?.isActive !== false;

export function DownloadInvoice({
  labId,
  link,
  prints,
}: {
  readonly labId: string;
  /** Asks for the PDF once. */
  readonly link: (use: Use) => Promise<AnswerOf<typeof downloadInvoice>>;
  readonly prints: boolean;
}) {
  const client = useQueryClient();
  const [busy, setBusy] = useState<Use | null>(null);
  /** Made, but too late to open by itself. The next press opens it. */
  const [late, setLate] = useState(false);
  const here = useHere();
  const get = async (use: Use): Promise<void> => {
    setBusy(use);
    setLate(false);
    try {
      const url = (await untilMade(() => link(use), here))?.url ?? null;
      if (!here.current) return;
      if (url === null) {
        toast('The PDF is taking longer than usual. Try again in a minute.');
        return;
      }
      if (use === 'save') {
        // The file is sent as an attachment, so the page stays where it is.
        location.assign(url);
      } else if (mayOpenTab()) {
        // The tab knows nothing of this page (security/57).
        window.open(url, '_blank', 'noopener,noreferrer');
      } else {
        setLate(true);
        toast('The PDF is ready. Press "Open to print".');
      }
      // It may be Sent now, here and on the visit.
      await Promise.all([
        client.invalidateQueries({ queryKey: billingKey(labId) }),
        client.invalidateQueries({ queryKey: visitsKey(labId) }),
      ]);
    } catch (error) {
      const problem = actionError(error);
      if (problem !== null) toast(problem);
    } finally {
      setBusy(null);
    }
  };
  const button = (use: Use, label: string) => (
    <Button
      variant="secondary"
      busy={busy === use}
      disabled={busy !== null}
      onClick={() => void get(use)}
    >
      {busy === use ? 'Preparing PDF' : label}
    </Button>
  );
  return (
    <>
      {button('save', 'Download PDF')}
      {prints && button('print', late ? 'Open to print' : 'Print')}
    </>
  );
}
