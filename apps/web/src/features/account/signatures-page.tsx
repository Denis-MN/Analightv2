// A-01 Signatures: your own, one for each lab where you work on results.
// REQ-ACC-19, SEC-C-63. The API checks and redraws every picture. What is
// checked here only saves a wait.
import {
  permissionsOf,
  removeMySignature,
  setMySignature,
  SIGNATURE_MAX_BYTES,
  type Permission,
} from '@labflow/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Upload } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { call, isApiError } from '../../shared/lib/api.js';
import type { MyLab } from '../../shared/lib/session.js';
import { actionError, withFreshCode } from '../../shared/lib/step-up.js';
import { Button } from '../../shared/ui/button.js';
import { ConfirmDialog } from '../../shared/ui/dialog.js';
import { Badge, Card, ErrorNote, QuietNote, textLink, WarnNote } from '../../shared/ui/surface.js';
import { toast } from '../../shared/ui/toast.js';
import { dayText, signatureQuery, useAccount } from './data.js';

const RESULT_WORK: readonly Permission[] = ['results.enter', 'results.check', 'results.approve'];
const WRONG_FILE = 'Choose a PNG or JPG under 1 MB.';
const REASON = 'Changing your signature needs a fresh code.';

/** The file as base64, without the "data:…," in front. */
const base64Of = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      resolve(typeof reader.result === 'string' ? reader.result.replace(/^[^,]*,/, '') : '');
    };
    reader.onerror = () => {
      reject(new Error('The file could not be read'));
    };
    reader.readAsDataURL(file);
  });

export function AccountSignatures() {
  const { labs } = useAccount();
  const mine = labs.filter((l) => {
    const can = permissionsOf(l.roles);
    return RESULT_WORK.some((p) => can.has(p));
  });
  return (
    <>
      {mine.length === 0 && (
        <Card title="Signatures">
          <p className="text-muted">
            You don't enter, check or approve results in any lab, so you don't need a signature.
          </p>
        </Card>
      )}
      {mine.map((lab) => (
        <SignatureCard key={lab.id} lab={lab} />
      ))}
      <QuietNote>
        Signatures belong to one lab each, so a lab can't reuse yours elsewhere. Only you can upload
        or remove them. Each change is logged, and we email you.
      </QuietNote>
    </>
  );
}

function SignatureCard({ lab }: { readonly lab: MyLab }) {
  const client = useQueryClient();
  const query = signatureQuery(lab.id);
  const now = useQuery(query);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const hint = useId();
  const readOnly = lab.status === 'suspended';
  const own = now.data;

  const run = async (action: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      const field = isApiError(e, 'VALIDATION_FAILED')
        ? e.fields.find((f) => f.pointer === '/body/image')
        : undefined;
      if (field?.code === 'blank') setError(field.message);
      else if (isApiError(e, 'VALIDATION_FAILED', 'PAYLOAD_TOO_LARGE')) setError(WRONG_FILE);
      else if (isApiError(e, 'RATE_LIMITED')) {
        setError("You've changed it too many times today. Try again tomorrow.");
      } else setError(actionError(e));
    } finally {
      setBusy(false);
      setRemoving(false);
    }
  };
  const upload = (file: File | undefined): void => {
    if (!file || busy) return;
    if (!/^image\/(png|jpeg)$/.test(file.type) || file.size > SIGNATURE_MAX_BYTES) {
      setError(WRONG_FILE);
      return;
    }
    void run(async () => {
      const body = { image: await base64Of(file) };
      const saved = await withFreshCode(REASON, () =>
        call(setMySignature, { params: { labId: lab.id }, body }),
      );
      client.setQueryData(query.queryKey, saved);
      toast(`Signature saved for ${lab.name}`);
    });
  };
  const remove = (): void => {
    void run(async () => {
      await withFreshCode(REASON, () => call(removeMySignature, { params: { labId: lab.id } }));
      await client.invalidateQueries({ queryKey: query.queryKey });
      toast(`Signature removed from ${lab.name}`);
    });
  };

  const picker = (
    <input
      ref={input}
      type="file"
      accept="image/png,image/jpeg"
      className="hidden"
      aria-label={`Signature picture for ${lab.name}`}
      onChange={(e) => {
        upload(e.target.files?.[0]);
        // So the same file can be chosen again.
        e.target.value = '';
      }}
    />
  );
  const choose = (): void => input.current?.click();

  return (
    <Card
      title={lab.name}
      end={
        own && (
          <Badge tone={own.signature ? 'green' : 'amber'}>
            {own.signature ? 'In use' : 'Missing'}
          </Badge>
        )
      }
    >
      {error && <ErrorNote>{error}</ErrorNote>}
      {readOnly && (
        <p className="text-subtle">
          This lab is suspended and read only, so you can't change your signature now.
        </p>
      )}
      {!own ? (
        now.error ? (
          <>
            <ErrorNote>{actionError(now.error)}</ErrorNote>
            {isApiError(now.error, 'MFA_ENROLMENT_REQUIRED') ? (
              <Link
                to="/account/security/mfa"
                search={{ returnTo: '/account/signatures' }}
                className={`self-start ${textLink}`}
              >
                Turn on two-step sign in
              </Link>
            ) : (
              <Button className="self-start" onClick={() => void now.refetch()}>
                Try again
              </Button>
            )}
          </>
        ) : (
          <p role="status" className="text-muted">
            Loading…
          </p>
        )
      ) : own.signature ? (
        <>
          <div className="flex flex-wrap items-center gap-5">
            <img
              src={own.signature.image}
              alt={`Your signature in ${lab.name}`}
              className="h-24 w-[280px] max-w-full rounded-sm border border-line bg-surface object-contain p-1"
            />
            <div className="min-w-0">
              <p className="font-medium break-words">{own.name}</p>
              <p className="text-muted">
                {[own.title, own.registrationNumber && `Reg. no. ${own.registrationNumber}`]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
              <p className="text-subtle">Uploaded {dayText(own.signature.uploadedAt)}</p>
            </div>
          </div>
          {!readOnly && (
            <div className="flex flex-wrap gap-2">
              {picker}
              <Button variant="secondary" busy={busy} onClick={choose}>
                Upload new
              </Button>
              <Button
                variant="dangerOutline"
                disabled={busy}
                onClick={() => {
                  setRemoving(true);
                }}
              >
                Remove
              </Button>
            </div>
          )}
          <p className="text-subtle">
            Removing it stops new reports from carrying it. Reports already released keep the old
            one.
          </p>
        </>
      ) : (
        !readOnly && (
          <>
            {picker}
            <button
              type="button"
              disabled={busy}
              aria-busy={busy || undefined}
              aria-describedby={hint}
              onClick={choose}
              onDragOver={(e) => {
                e.preventDefault();
                setOver(true);
              }}
              onDragLeave={() => {
                setOver(false);
              }}
              onDrop={(e) => {
                e.preventDefault();
                setOver(false);
                upload(e.dataTransfer.files[0]);
              }}
              className={`flex min-h-24 flex-col items-center justify-center gap-2 rounded-md border border-dashed p-4 text-center font-medium text-primary disabled:opacity-60 ${over ? 'border-primary bg-primary-subtle' : 'border-line-strong hover:bg-sunken'}`}
            >
              <Upload aria-hidden className="size-5" />
              {busy ? 'Saving…' : 'Drop a picture of your signature, or choose a file'}
            </button>
            <p id={hint} className="text-subtle">
              PNG or JPG, dark ink on white, up to 1 MB. We trim the edges.
            </p>
            {permissionsOf(lab.roles).has('results.approve') && (
              <WarnNote>Until you add one, you can't approve results in {lab.name}.</WarnNote>
            )}
          </>
        )
      )}
      {removing && (
        <ConfirmDialog
          title="Remove your signature?"
          text={`New reports from ${lab.name} won't carry it. Reports already released keep it.`}
          confirm="Remove"
          danger
          busy={busy}
          onConfirm={remove}
          onCancel={() => {
            setRemoving(false);
          }}
        />
      )}
    </Card>
  );
}
