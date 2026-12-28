// The photo of a paper request (W-06, D-105, SEC-B-33): picked while ordering, and
// seen, changed or taken off on the visit later. PDFs come with the scanner.
import {
  getRequestForm,
  removeRequestForm,
  REQUEST_FORM_MAX_BYTES,
  setRequestForm,
} from '@labflow/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Paperclip } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { visitsKey, type Visit } from '../../shared/data/visits.js';
import { call, isApiError } from '../../shared/lib/api.js';
import { smallPhoto } from '../../shared/lib/photo.js';
import { actionError } from '../../shared/lib/step-up.js';
import { Button, LinkButton } from '../../shared/ui/button.js';
import { ConfirmDialog, Dialog } from '../../shared/ui/dialog.js';
import { ErrorNote } from '../../shared/ui/surface.js';
import { toast } from '../../shared/ui/toast.js';

export interface Photo {
  readonly name: string;
  /** A small JPEG, in base64. */
  readonly image: string;
}
/** reading: being made smaller. dropped: a shared computer was locked (SEC-C-51). */
export type PhotoState = Photo | 'reading' | 'dropped' | null;
export const picked = (photo: PhotoState): Photo | null =>
  typeof photo === 'string' ? null : photo;
const WRONG_FILE = 'Choose a JPG or PNG photo.';

export const saveForm = (labId: string, visitId: string, { image }: Photo) =>
  call(setRequestForm, { params: { labId, visitId }, body: { image } });

function PhotoButton({
  label,
  busy = false,
  describedBy,
  onReading,
  onPhoto,
  onWrong,
}: {
  readonly label: string;
  readonly busy?: boolean;
  readonly describedBy?: string;
  readonly onReading?: () => void;
  readonly onPhoto: (photo: Photo) => void;
  readonly onWrong: (why: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
  const read = async (file: File): Promise<void> => {
    setReading(true);
    onReading?.();
    const image = await smallPhoto(file, REQUEST_FORM_MAX_BYTES).catch(() => null);
    setReading(false);
    if (image === null) onWrong(WRONG_FILE);
    else onPhoto({ name: file.name, image });
  };
  return (
    <>
      <input
        ref={input}
        type="file"
        accept="image/png,image/jpeg"
        className="hidden"
        aria-label="Photo of the request form"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void read(file);
          // So the same file can be chosen again.
          e.target.value = '';
        }}
      />
      <Button
        variant="secondary"
        busy={busy || reading}
        aria-describedby={describedBy}
        onClick={() => input.current?.click()}
      >
        <span className="flex items-center gap-2">
          <Paperclip aria-hidden className="size-4" />
          {label}
        </span>
      </Button>
    </>
  );
}

function PhotoDialog({ src, onClose }: { readonly src: string; readonly onClose: () => void }) {
  // The whole page first, then its real size for the small print.
  const [close, setClose] = useState(false);
  return (
    <Dialog title="Request form" place="form" onClose={onClose}>
      <div className="self-start">
        <Button
          variant="secondary"
          onClick={() => {
            setClose(!close);
          }}
        >
          {close ? 'Zoom out' : 'Zoom in'}
        </Button>
      </div>
      <div
        role="region"
        aria-label="Photo"
        tabIndex={0}
        className="max-h-[70vh] overflow-auto rounded-sm border border-line"
      >
        <img src={src} alt="The paper request" className={close ? 'max-w-none' : 'w-full'} />
      </div>
    </Dialog>
  );
}

/** While ordering. It is only sent once the order is saved, so nothing is left behind. */
export function PickRequestForm({
  photo,
  onChange,
}: {
  readonly photo: PhotoState;
  readonly onChange: (photo: PhotoState) => void;
}) {
  const hint = useId();
  const [error, setError] = useState<string | null>(null);
  const [seeing, setSeeing] = useState(false);
  const chosen = picked(photo);
  return (
    <div className="flex flex-col items-start gap-2">
      <span className="font-medium text-muted">Request form</span>
      {chosen ? (
        <p className="flex max-w-full flex-wrap items-center gap-x-4 gap-y-1">
          <span className="min-w-0 break-all">{chosen.name}</span>
          <LinkButton
            aria-label="View the request form"
            onClick={() => {
              setSeeing(true);
            }}
          >
            View
          </LinkButton>
          <LinkButton
            aria-label="Remove the request form"
            onClick={() => {
              setSeeing(false);
              onChange(null);
            }}
          >
            Remove
          </LinkButton>
        </p>
      ) : (
        <PhotoButton
          label="Attach photo"
          describedBy={hint}
          onReading={() => {
            setError(null);
            onChange('reading');
          }}
          onPhoto={onChange}
          onWrong={(why) => {
            setError(why);
            onChange(null);
          }}
        />
      )}
      {error !== null && !chosen && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
      {photo === 'dropped' && (
        <p role="status">
          The photo was taken off when the screen locked. Attach it again if you need it.
        </p>
      )}
      <p id={hint} className="text-subtle">
        Optional. The signed paper request, if the patient brought one. JPG or PNG.
      </p>
      {seeing && chosen && (
        <PhotoDialog
          src={`data:image/jpeg;base64,${chosen.image}`}
          onClose={() => {
            setSeeing(false);
          }}
        />
      )}
    </div>
  );
}

const moment = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' });

/** On a visit. */
export function VisitRequestForm({
  labId,
  visit,
  maySee,
  mayChange,
}: {
  readonly labId: string;
  readonly visit: Visit;
  readonly maySee: boolean;
  readonly mayChange: boolean;
}) {
  const client = useQueryClient();
  const [open, setOpen] = useState<'see' | 'remove' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const now = visit.requestForm;
  const close = (): void => {
    setOpen(null);
  };
  const save = async (work: () => Promise<unknown>, done: string): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await work();
      await client.invalidateQueries({ queryKey: visitsKey(labId) });
      toast(done);
    } catch (e) {
      const field = isApiError(e, 'VALIDATION_FAILED') ? e.fields[0]?.message : undefined;
      setError(
        isApiError(e, 'RATE_LIMITED')
          ? "You've added too many photos today. Try again tomorrow."
          : (field ?? actionError(e)),
      );
    }
    setBusy(false);
    close();
  };
  return (
    <div className="flex min-w-0 flex-col items-start gap-2">
      <span className="break-words">
        {now
          ? `Added ${moment.format(Date.parse(now.addedAt))}${now.addedBy === null ? '' : ` by ${now.addedBy}`}`
          : 'None'}
      </span>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 empty:hidden">
        {now && maySee && (
          <Button
            variant="secondary"
            onClick={() => {
              setOpen('see');
            }}
          >
            View request form
          </Button>
        )}
        {mayChange && (
          <PhotoButton
            label={now ? 'Replace photo' : 'Attach photo'}
            busy={busy}
            onPhoto={(photo) =>
              void save(() => saveForm(labId, visit.id, photo), 'Request form saved')
            }
            onWrong={setError}
          />
        )}
        {now && mayChange && (
          <LinkButton
            aria-label="Remove the request form"
            onClick={() => {
              setOpen('remove');
            }}
          >
            Remove
          </LinkButton>
        )}
      </div>
      {error !== null && <ErrorNote>{error}</ErrorNote>}
      {open === 'see' && <SeeForm labId={labId} visitId={visit.id} onClose={close} />}
      {open === 'remove' && (
        <ConfirmDialog
          title="Remove the request form?"
          text="It comes off this visit. You can attach another one."
          confirm="Remove"
          danger
          busy={busy}
          onConfirm={() =>
            void save(
              () => call(removeRequestForm, { params: { labId, visitId: visit.id } }),
              'Request form removed',
            )
          }
          onCancel={close}
        />
      )}
    </div>
  );
}

/** Each look is recorded (SEC-B-15), so it is asked for on a click and not kept. */
function SeeForm({
  labId,
  visitId,
  onClose,
}: {
  readonly labId: string;
  readonly visitId: string;
  readonly onClose: () => void;
}) {
  const { data, error } = useQuery({
    queryKey: [...visitsKey(labId), 'request-form', visitId],
    queryFn: () => call(getRequestForm, { params: { labId, visitId } }),
    gcTime: 0,
  });
  if (data) return <PhotoDialog src={data.image} onClose={onClose} />;
  return (
    <Dialog title="Request form" place="form" onClose={onClose}>
      {error ? (
        <ErrorNote>{actionError(error)}</ErrorNote>
      ) : (
        <p role="status" className="text-muted">
          Loading…
        </p>
      )}
    </Dialog>
  );
}
