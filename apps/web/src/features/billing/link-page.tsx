// P-12: a provider opens its invoice from the email. REQ-PRV-05, REQ-CMP-04, D-120,
// architecture/25, security/50. Nobody is signed in. The token came after the "#" and is in
// memory only, and so is what downloads the PDF again.
import {
  downloadInvoiceAgain,
  openInvoiceLink,
  PRODUCT_NAME,
  sendInvoiceCode,
  unlockInvoiceLink,
  type AnswerOf,
} from '@labflow/contracts';
import { useQuery } from '@tanstack/react-query';
import { CircleCheck } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode, type SyntheticEvent } from 'react';
import { call, isApiError } from '../../shared/lib/api.js';
import { useTitle, useWait } from '../../shared/lib/hooks.js';
import { actionError } from '../../shared/lib/step-up.js';
import { Button } from '../../shared/ui/button.js';
import { Field } from '../../shared/ui/field.js';
import { ErrorNote } from '../../shared/ui/surface.js';

const moment = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
type Link = AnswerOf<typeof openInvoiceLink>;
type Code = AnswerOf<typeof sendInvoiceCode>;
type Invoice = Extract<AnswerOf<typeof unlockInvoiceLink>, { state: 'open' }>;

export function InvoiceLinkPage({ token }: { readonly token: string | null }) {
  useTitle('Invoice');
  return (
    <main className="mx-auto flex min-h-full w-full max-w-[420px] flex-col gap-5 px-4 py-8">
      <div className="flex items-center gap-2">
        <img src="/brand/laki-health-icon-blue.svg" alt="" width={22} height={22} />
        <span className="text-h3">{PRODUCT_NAME}</span>
      </div>
      <div className="flex flex-col gap-5 rounded-lg border border-line bg-surface p-[22px] shadow-sm">
        {token === null ? (
          // Loaded again: the token isn't in the address any more.
          <>
            <Heading>Open the link in your email again</Heading>
            <p>This page forgets the link when it is closed or loaded again.</p>
          </>
        ) : (
          <WithLink token={token} />
        )}
      </div>
      <p className="text-small text-subtle">
        This page never asks for a password or payment. If an email asks for those in {PRODUCT_NAME}
        's name, don't reply.
      </p>
    </main>
  );
}

/** Each new state starts here, also for a screen reader. */
function Heading({ children }: { readonly children: ReactNode }) {
  const at = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    at.current?.focus();
  }, []);
  return (
    <h1 ref={at} tabIndex={-1} className="text-h2 break-words outline-none">
      {children}
    </h1>
  );
}

function WithLink({ token }: { readonly token: string }) {
  const { data, error, refetch, isFetching } = useQuery({
    queryKey: ['invoice-link', token],
    queryFn: () => call(openInvoiceLink, { body: { token } }),
    retry: false,
    gcTime: 0,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const [code, setCode] = useState<Code | null>(null);
  const [invoice, setInvoice] = useState<Invoice | null>(null);
  const [ended, setEnded] = useState(false);
  const onEnded = (): void => {
    setEnded(true);
  };
  // One answer for every link that can't be used (security/50, change 1).
  if (ended || isApiError(error, 'NOT_FOUND')) {
    return (
      <>
        <Heading>This link has ended</Heading>
        <p>Ask the lab that sent it for a new one.</p>
      </>
    );
  }
  if (invoice) return <Opened token={token} invoice={invoice} />;
  if (data && code) {
    return (
      <EnterCode
        token={token}
        first={code}
        onOpen={(opened) => {
          setInvoice(opened);
          // Sent as an attachment, so this page stays.
          location.assign(opened.url);
        }}
        onEnded={onEnded}
      />
    );
  }
  if (data) return <Start token={token} link={data} onSent={setCode} onEnded={onEnded} />;
  if (!error) {
    return (
      <p role="status" className="text-muted">
        Opening the link…
      </p>
    );
  }
  return (
    <>
      <ErrorNote>{actionError(error)}</ErrorNote>
      <Button busy={isFetching} onClick={() => void refetch()}>
        Try again
      </Button>
    </>
  );
}

function Start({
  token,
  link,
  onSent,
  onEnded,
}: {
  readonly token: string;
  readonly link: Link;
  readonly onSent: (code: Code) => void;
  readonly onEnded: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      onSent(await call(sendInvoiceCode, { body: { token } }));
    } catch (e) {
      if (isApiError(e, 'NOT_FOUND')) onEnded();
      else setError(actionError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Heading>Invoice from {link.laboratory}</Heading>
      <p>To open it, we'll email a 6 digit code to the billing address this invoice was sent to.</p>
      {error !== null && <ErrorNote>{error}</ErrorNote>}
      <Button busy={busy} onClick={() => void send()}>
        Send me a code
      </Button>
      <p className="text-muted">The link works until {moment.format(Date.parse(link.until))}.</p>
    </>
  );
}

function EnterCode({
  token,
  first,
  onOpen,
  onEnded,
}: {
  readonly token: string;
  readonly first: Code;
  readonly onOpen: (invoice: Invoice) => void;
  readonly onEnded: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [typed, setTyped] = useState('');
  const [codesLeft, setCodesLeft] = useState(first.codesLeft);
  const [busy, setBusy] = useState<'open' | 'send' | null>(null);
  const [wrong, setWrong] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [left, wait] = useWait();
  useEffect(() => {
    input.current?.focus();
    wait(first.waitSeconds);
    // Once, for the code this page began with.
  }, []);

  const act = async (what: 'open' | 'send', work: () => Promise<void>): Promise<void> => {
    if (busy !== null) return;
    setBusy(what);
    setWrong(null);
    setError(null);
    try {
      await work();
    } catch (e) {
      if (isApiError(e, 'NOT_FOUND')) onEnded();
      else setError(actionError(e));
    } finally {
      setBusy(null);
    }
  };
  const open = (event: SyntheticEvent): void => {
    event.preventDefault();
    const code = typed.replace(/\s/g, '');
    if (!/^\d{6}$/.test(code)) {
      setWrong('Enter the 6 digits from the email.');
      input.current?.focus();
      return;
    }
    void act('open', async () => {
      const answer = await call(unlockInvoiceLink, { body: { token, code } });
      if (answer.state === 'open') {
        onOpen(answer);
        return;
      }
      if (answer.state === 'wrong' && answer.triesLeft <= 0) {
        onEnded();
        return;
      }
      setWrong(
        answer.state === 'expired'
          ? 'That code has expired. Send a new one.'
          : `That code isn't right. ${String(answer.triesLeft)} ${answer.triesLeft === 1 ? 'try' : 'tries'} left.`,
      );
      input.current?.focus();
    });
  };
  const sendAgain = () =>
    act('send', async () => {
      const code = await call(sendInvoiceCode, { body: { token } });
      setCodesLeft(code.codesLeft);
      wait(code.waitSeconds);
      if (code.sent) setTyped('');
      input.current?.focus();
    });
  return (
    <>
      <h1 className="text-h2">Enter the code</h1>
      <p>We sent a 6 digit code to the billing email. It works for 10 minutes.</p>
      {error !== null && <ErrorNote>{error}</ErrorNote>}
      <form className="flex flex-col gap-4" noValidate onSubmit={open}>
        <Field
          ref={input}
          label="Code"
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          className="text-center font-mono text-2xl font-medium tracking-[0.3em]"
          value={typed}
          error={wrong}
          errorRole="alert"
          onChange={(e) => {
            setTyped(e.target.value);
          }}
        />
        <Button type="submit" busy={busy === 'open'} disabled={busy !== null}>
          Open invoice
        </Button>
        {codesLeft > 0 && (
          <Button
            variant="secondary"
            busy={busy === 'send'}
            disabled={busy !== null || left > 0}
            onClick={() => void sendAgain()}
          >
            Send a new code
          </Button>
        )}
      </form>
      <p className="text-muted">
        {codesLeft === 0
          ? "You've used all 3 codes. Ask the lab for a new link."
          : left > 0
            ? `You can ask for a new code in ${String(left)} s. ${String(codesLeft)} of 3 codes left.`
            : `${String(codesLeft)} of 3 codes left.`}
      </p>
    </>
  );
}

function Opened({ token, invoice }: { readonly token: string; readonly invoice: Invoice }) {
  const [left, setLeft] = useState(invoice.downloadsLeft);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const timer = setTimeout(
      () => {
        setOver(true);
      },
      Math.max(0, Date.parse(invoice.until) - Date.now()),
    );
    return () => {
      clearTimeout(timer);
    };
  }, [invoice.until]);
  const again = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const file = await call(downloadInvoiceAgain, { body: { token, grant: invoice.grant } });
      setLeft(file.downloadsLeft);
      location.assign(file.url);
    } catch (e) {
      if (isApiError(e, 'NOT_FOUND')) setOver(true);
      else setError(actionError(e));
    } finally {
      setBusy(false);
    }
  };
  const may = !over && left > 0;
  return (
    <>
      <CircleCheck aria-hidden className="size-8 text-success" />
      <Heading>Your invoice is downloading</Heading>
      <p className="break-words">
        <span className="font-mono">{invoice.invoiceNumber}</span>
        <br />
        {invoice.laboratory}
      </p>
      {error !== null && <ErrorNote>{error}</ErrorNote>}
      {may && (
        <Button variant="secondary" busy={busy} onClick={() => void again()}>
          Download again
        </Button>
      )}
      <p className="text-muted">
        {may
          ? `Works on this page for 15 minutes. ${String(left)} ${left === 1 ? 'download' : 'downloads'} left. The link is now used; ask the lab if you need it later.`
          : 'Ask the lab for a new link if you need it again.'}
      </p>
    </>
  );
}
