// W-21 Branding. REQ-SET-02, REQ-LAB-12. The API checks and redraws every logo.
// What is checked here only saves a wait.
import {
  FOOTER_LINES,
  FOOTER_MAX,
  hidesDirection,
  LOGO_MAX_BYTES,
  REPORT_HEADER_LINES,
  REPORT_HEADER_MAX,
  updateBrandingSettings,
  type SentBodyOf,
} from '@labflow/contracts';
import { Upload } from 'lucide-react';
import { useId, useRef, useState, type SyntheticEvent } from 'react';
import { call } from '../../shared/lib/api.js';
import { base64Of } from '../../shared/lib/files.js';
import { HIDDEN_DIRECTION } from '../../shared/lib/labels.js';
import { withFreshCode } from '../../shared/lib/step-up.js';
import { Button } from '../../shared/ui/button.js';
import { TextArea } from '../../shared/ui/field.js';
import { SaveRow } from '../../shared/ui/save-row.js';
import { Card, ErrorNote, WarnNote } from '../../shared/ui/surface.js';
import { brandingQuery, lastChanged, type BrandingSettings } from './data.js';
import { PaperPreview, type Branding } from './paper-preview.js';
import { useSave } from './save.js';

type Text = 'reportHeader' | 'reportFooter' | 'invoiceFooter';
type Body = Omit<SentBodyOf<typeof updateBrandingSettings>, 'version'>;

const WRONG_FILE = 'Choose a PNG or JPG under 1 MB.';
const LINES: Readonly<Record<Text, number>> = {
  reportHeader: REPORT_HEADER_LINES,
  reportFooter: FOOTER_LINES,
  invoiceFooter: FOOTER_LINES,
};

export function BrandingForm({
  labId,
  saved,
  readOnly,
}: {
  readonly labId: string;
  readonly saved: BrandingSettings;
  readonly readOnly: boolean;
}) {
  const start: Branding = {
    logo: saved.logo,
    reportHeader: saved.reportHeader ?? '',
    reportFooter: saved.reportFooter ?? '',
    invoiceFooter: saved.invoiceFooter ?? '',
  };
  const [values, setValues] = useState(start);
  const [errors, setErrors] = useState<Partial<Record<keyof Branding, string>>>({});
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const hint = useId();
  const { save, busy, problem } = useSave({
    queryKey: brandingQuery(labId).queryKey,
    send: (body: Body) =>
      withFreshCode('Changing branding needs a fresh code from your authenticator app.', () =>
        call(updateBrandingSettings, {
          params: { labId },
          body: { version: saved.version, ...body },
        }),
      ),
  });
  const names = Object.keys(start) as (keyof Branding)[];
  const dirty = names.some((n) => values[n] !== start[n]);
  const set = (name: keyof Branding, value: string | null): void => {
    setValues((now) => ({ ...now, [name]: value }));
    setErrors((now) => ({ ...now, [name]: undefined }));
  };

  const choose = async (file: File | undefined): Promise<void> => {
    if (!file || busy) return;
    if (!/^image\/(png|jpeg)$/.test(file.type) || file.size > LOGO_MAX_BYTES) {
      setErrors((now) => ({ ...now, logo: WRONG_FILE }));
      return;
    }
    try {
      set('logo', `data:${file.type};base64,${await base64Of(file)}`);
    } catch {
      setErrors((now) => ({ ...now, logo: WRONG_FILE }));
    }
  };

  const submit = async (event: SyntheticEvent): Promise<void> => {
    event.preventDefault();
    if (busy || readOnly) return;
    const found: typeof errors = {};
    for (const name of Object.keys(LINES) as Text[]) {
      if (values[name].trim().split('\n').length > LINES[name]) {
        found[name] = `Use ${String(LINES[name])} lines at most.`;
      }
      if (hidesDirection(values[name])) found[name] = HIDDEN_DIRECTION;
    }
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    const text = (name: Text): string | null => values[name].trim() || null;
    const refused = await save({
      ...(values.logo === start.logo ? {} : { logo: values.logo?.replace(/^[^,]*,/, '') ?? null }),
      reportHeader: text('reportHeader'),
      reportFooter: text('reportFooter'),
      invoiceFooter: text('invoiceFooter'),
    });
    if (refused.length === 0) return;
    setErrors(
      Object.fromEntries(
        names.flatMap((name) => {
          const field = refused.find((f) => f.pointer === `/body/${name}`);
          if (!field) return [];
          return [[name, name === 'logo' ? field.message : 'Check this field.']];
        }),
      ),
    );
  };

  const area = (name: Text, label: string, max: number, help: string) => (
    <TextArea
      label={label}
      hint={help}
      error={errors[name]}
      rows={LINES[name]}
      maxLength={max}
      disabled={readOnly}
      value={values[name]}
      onChange={(e) => {
        set(name, e.target.value);
      }}
    />
  );
  return (
    <form className="flex flex-col gap-5" noValidate onSubmit={(e) => void submit(e)}>
      <div className="flex items-start gap-5 max-[1279px]:flex-col">
        <div className="flex w-full min-w-0 flex-1 flex-col gap-5">
          {problem}
          <Card title="Logo">
            {errors.logo && <ErrorNote>{errors.logo}</ErrorNote>}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setOver(!readOnly);
              }}
              onDragLeave={() => {
                setOver(false);
              }}
              onDrop={(e) => {
                e.preventDefault();
                setOver(false);
                if (!readOnly) void choose(e.dataTransfer.files[0]);
              }}
              className={`flex flex-col items-center gap-3 rounded-md border border-dashed p-4 text-center ${over ? 'border-primary bg-primary-subtle' : 'border-line-strong'}`}
            >
              {values.logo ? (
                <img
                  src={values.logo}
                  alt="Your logo"
                  className="max-h-24 max-w-full bg-surface object-contain"
                />
              ) : (
                <p className="text-muted">No logo yet. Your lab's name is printed instead.</p>
              )}
              {!readOnly && (
                <div className="flex flex-wrap justify-center gap-2">
                  <input
                    ref={input}
                    type="file"
                    accept="image/png,image/jpeg"
                    className="hidden"
                    aria-label="Logo file"
                    onChange={(e) => {
                      void choose(e.target.files?.[0]);
                      // So the same file can be chosen again.
                      e.target.value = '';
                    }}
                  />
                  <Button
                    variant="secondary"
                    aria-describedby={hint}
                    disabled={busy}
                    onClick={() => input.current?.click()}
                  >
                    <Upload aria-hidden className="mr-2 inline size-4" />
                    {values.logo ? 'Replace logo' : 'Choose a logo'}
                  </Button>
                  {values.logo && (
                    <Button
                      variant="secondary"
                      disabled={busy}
                      onClick={() => {
                        set('logo', null);
                      }}
                    >
                      Remove
                    </Button>
                  )}
                </div>
              )}
              <p id={hint} className="text-subtle">
                PNG or JPG, at least 600 px wide, under 1 MB. A wide logo prints best.
              </p>
            </div>
          </Card>
          <Card title="Text on your papers">
            {area(
              'reportHeader',
              'Report header',
              REPORT_HEADER_MAX,
              'Under your logo. 2 lines at most.',
            )}
            {area(
              'reportFooter',
              'Report footer',
              FOOTER_MAX,
              'At the end of every report. 4 lines at most.',
            )}
            {area(
              'invoiceFooter',
              'Invoice footer',
              FOOTER_MAX,
              'At the end of every invoice. How to pay is added from Payments.',
            )}
          </Card>
        </div>
        <section aria-label="Preview" className="shrink-0">
          <PaperPreview letterhead={saved.letterhead} values={values} />
        </section>
      </div>
      {!readOnly && (
        <>
          <WarnNote>
            Saving asks for your 6-digit code. Reports and invoices already issued don't change.
          </WarnNote>
          <SaveRow
            dirty={dirty}
            busy={busy}
            note={lastChanged(saved)}
            onCancel={() => {
              setValues(start);
              setErrors({});
            }}
          />
        </>
      )}
    </form>
  );
}
