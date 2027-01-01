// "Email to provider" on W-35, and what became of it. REQ-PRV-05, D-120.
import { sendProviderInvoice } from '@labflow/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { billingKey } from '../../shared/data/billing.js';
import type { ProviderInvoice } from '../../shared/data/provider-billing.js';
import { providerQuery, providersKey } from '../../shared/data/providers.js';
import { call, isApiError } from '../../shared/lib/api.js';
import { actionError } from '../../shared/lib/step-up.js';
import { Button } from '../../shared/ui/button.js';
import { toast } from '../../shared/ui/toast.js';
import { untilMade, useHere } from './download.js';

const moment = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
const when = (at: string): string => moment.format(Date.parse(at));
type Sent = NonNullable<ProviderInvoice['sent']>;

const ENDED: Readonly<Record<NonNullable<Sent['ended']>, string>> = {
  replaced: 'a new one was sent',
  cancelled: 'the invoice was cancelled',
  email_changed: 'the billing email changed',
  provider_inactive: 'the provider was switched off',
  tries: 'too many wrong codes',
};

export function SentLine({ sent }: { readonly sent: Sent }) {
  return (
    <p className="break-words text-muted">
      Sent {when(sent.at)} to {sent.to}.{' '}
      {sent.openedAt !== null
        ? `Opened ${when(sent.openedAt)}.`
        : sent.live
          ? `Not opened yet. The link works until ${when(sent.until)}.`
          : `Link ended: ${sent.ended === null ? "it wasn't opened in 48 hours" : ENDED[sent.ended]}.`}
    </p>
  );
}

export function SendToProvider({
  labId,
  providerId,
  providerInvoiceId,
  again,
}: {
  readonly labId: string;
  readonly providerId: string;
  readonly providerInvoiceId: string;
  readonly again: boolean;
}) {
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const here = useHere();
  const line = useId();
  // The server says no as well, when this changed just now.
  const provider = useQuery(providerQuery(labId, providerId)).data;
  const missing =
    provider === undefined
      ? null
      : provider.inactive !== null
        ? 'This provider is switched off. Switch it on to send.'
        : provider.billingEmail === null
          ? 'This provider has no billing email. Add it on the provider first.'
          : null;
  const send = async (): Promise<void> => {
    setBusy(true);
    try {
      const sent = await untilMade(
        () => call(sendProviderInvoice, { params: { labId, providerInvoiceId } }),
        here,
      );
      if (!here.current) return;
      toast(
        sent === null
          ? 'The PDF is taking longer than usual, so nothing was sent. Try again in a minute.'
          : `Sent to ${sent.to}.`,
      );
      await client.invalidateQueries({ queryKey: billingKey(labId) });
    } catch (error) {
      const problem = actionError(error);
      if (problem !== null) toast(problem);
      if (isApiError(error, 'PROVIDER_NO_ADDRESS')) {
        await client.invalidateQueries({ queryKey: providersKey(labId) });
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex max-w-[260px] flex-col gap-1">
      <Button
        className="self-start"
        busy={busy}
        disabled={missing !== null}
        aria-describedby={missing === null ? undefined : line}
        onClick={() => void send()}
      >
        {again ? 'Send again' : 'Email to provider'}
      </Button>
      {missing !== null && (
        <p id={line} className="text-small text-muted">
          {missing}
        </p>
      )}
    </div>
  );
}
