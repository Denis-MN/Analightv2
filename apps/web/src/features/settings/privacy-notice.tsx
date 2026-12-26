// W-32: what the lab tells its patients. REQ-PAT-02, D-35, D-87. Editing makes a
// draft. Only publishing changes what the next patient is given.
import {
  hidesDirection,
  publishPrivacyNotice,
  savePrivacyNoticeDraft,
  type labContext,
  type AnswerOf,
  type NoticeSections,
} from '@labflow/contracts';
import { useState, type ReactNode, type SyntheticEvent } from 'react';
import { call } from '../../shared/lib/api.js';
import { HIDDEN_DIRECTION } from '../../shared/lib/labels.js';
import { Button, LinkButton } from '../../shared/ui/button.js';
import { ConfirmDialog, Dialog } from '../../shared/ui/dialog.js';
import { TextArea } from '../../shared/ui/field.js';
import {
  NOTICE_ORDER,
  NOTICE_TITLES,
  NoticeBody,
  NoticeText,
  type NoticeSection,
} from '../../shared/ui/notice.js';
import { Badge, Card, ErrorNote, QuietNote } from '../../shared/ui/surface.js';
import { lastChanged, privacyNoticeQuery, type PrivacyNoticeSettings } from './data.js';
import { useSave } from './save.js';

const MAX = 2000;
const LINE_MIN = 20;
const LINE_MAX = 1000;

export function PrivacyNotice({
  lab,
  saved,
  readOnly,
}: {
  readonly lab: AnswerOf<typeof labContext>['lab'];
  readonly saved: PrivacyNoticeSettings;
  readonly readOnly: boolean;
}) {
  const { live, draft, template } = saved;
  const [open, setOpen] = useState<NoticeSection | 'preview' | 'publish' | null>(null);
  const params = { labId: lab.id };
  const { queryKey } = privacyNoticeQuery(lab.id);
  const saveDraft = (sections: NoticeSections) =>
    call(savePrivacyNoticeDraft, { params, body: { version: draft?.version ?? 0, sections } });
  const save = useSave({
    queryKey,
    // Closes only once it is saved, so nothing typed is lost when it isn't.
    send: async (sections: NoticeSections) => {
      const now = await saveDraft(sections);
      setOpen(null);
      return now;
    },
  });
  const publish = useSave({
    queryKey,
    send: async () => {
      // Our words as they are can be published too. They become the lab's own first.
      const version = draft?.version ?? (await saveDraft(template)).draft?.version ?? 0;
      return call(publishPrivacyNotice, { params, body: { version } });
    },
  });
  const sections = draft?.sections ?? live?.sections ?? template;
  const next = (live?.number ?? 0) + 1;
  const canPublish = !readOnly && (draft !== null || live === null);
  const close = (): void => {
    setOpen(null);
  };
  return (
    <>
      <Card
        title="Privacy notice"
        end={
          <span className="flex flex-wrap items-center gap-2">
            {live && <Badge tone="green">Version {live.number}, live</Badge>}
            {draft && <Badge tone="amber">Draft of version {next}</Badge>}
            {!live && !draft && <Badge tone="amber">Not published yet</Badge>}
            <Button
              variant="secondary"
              className="no-print"
              onClick={() => {
                window.print();
              }}
            >
              Print
            </Button>
          </span>
        }
      >
        {publish.problem}
        {!live && (
          <QuietNote>
            Patients can't be registered until you publish this. The words below are a start. Check
            them with your own adviser and change what doesn't fit your lab.
          </QuietNote>
        )}
        {NOTICE_ORDER.map((name) => (
          <section
            key={name}
            className="flex flex-col gap-1 border-t border-line pt-4 first-of-type:border-0"
          >
            <div className="flex items-baseline justify-between gap-3">
              <h3 className="text-h3">{NOTICE_TITLES[name]}</h3>
              {!readOnly && (
                <LinkButton
                  className="no-print"
                  aria-label={`Edit ${NOTICE_TITLES[name]}`}
                  onClick={() => {
                    setOpen(name);
                  }}
                >
                  Edit
                </LinkButton>
              )}
            </div>
            <NoticeBody sections={sections} name={name} />
          </section>
        ))}
      </Card>
      <div className="no-print flex flex-wrap items-center justify-end gap-2">
        <p className="mr-auto text-subtle">
          {live && lastChanged({ changedAt: live.publishedAt, changedBy: live.publishedBy })}
        </p>
        <Button
          variant="secondary"
          onClick={() => {
            setOpen('preview');
          }}
        >
          Preview as patient
        </Button>
        {canPublish && (
          <Button
            busy={publish.busy}
            onClick={() => {
              setOpen('publish');
            }}
          >
            Publish version {next}
          </Button>
        )}
      </div>
      {open === 'preview' && (
        <Dialog place="side" title="Privacy notice" description={lab.name} onClose={close}>
          <NoticeText sections={sections} />
        </Dialog>
      )}
      {open === 'publish' && (
        <ConfirmDialog
          title={`Publish version ${String(next)}?`}
          text="Patients registered from now on are given this version. Everyone else keeps the version they were given. A published version can't be changed."
          confirm={`Publish version ${String(next)}`}
          onConfirm={() => {
            close();
            void publish.save(undefined);
          }}
          onCancel={close}
        />
      )}
      {open !== null && open !== 'preview' && open !== 'publish' && (
        <EditSection
          name={open}
          sections={sections}
          busy={save.busy}
          problem={save.problem}
          onClose={close}
          onSave={async (changed) => (await save.save({ ...sections, ...changed })).length === 0}
        />
      )}
    </>
  );
}

function EditSection({
  name,
  sections,
  busy,
  problem,
  onSave,
  onClose,
}: {
  readonly name: NoticeSection;
  readonly sections: NoticeSections;
  readonly busy: boolean;
  readonly problem: ReactNode;
  /** False when the API refused the text itself. */
  readonly onSave: (changed: Partial<NoticeSections>) => Promise<boolean>;
  readonly onClose: () => void;
}) {
  const [text, setText] = useState(sections[name]);
  const [providerLine, setProviderLine] = useState(sections.providerLine);
  const [tried, setTried] = useState(false);
  const [refused, setRefused] = useState(false);
  const textError =
    text.trim() === '' ? 'Write this section' : hidesDirection(text) ? HIDDEN_DIRECTION : null;
  const lineError =
    name !== 'whoSees'
      ? null
      : providerLine.trim().length < LINE_MIN
        ? 'This line has to stay. You can use other words.'
        : hidesDirection(providerLine)
          ? HIDDEN_DIRECTION
          : null;
  const submit = async (event: SyntheticEvent): Promise<void> => {
    event.preventDefault();
    setTried(true);
    if (busy || textError || lineError) return;
    setRefused(!(await onSave({ [name]: text, ...(name === 'whoSees' ? { providerLine } : {}) })));
  };
  return (
    <Dialog
      place="wide"
      title={NOTICE_TITLES[name]}
      description="Saved as a draft. Patients see it once you publish."
      onClose={onClose}
    >
      <form noValidate className="flex flex-col gap-5" onSubmit={(e) => void submit(e)}>
        {problem}
        {refused && (
          <ErrorNote>
            This text has characters we can't save, or more than 40 lines. Change it and try again.
          </ErrorNote>
        )}
        <TextArea
          label="Text"
          rows={8}
          maxLength={MAX}
          value={text}
          error={tried ? textError : null}
          onChange={(e) => {
            setText(e.target.value);
          }}
        />
        {name === 'whoSees' && (
          <TextArea
            label="Results go back to the provider"
            hint="Say that results go back to whoever asked for the tests, and how to object. You can use other words, but the line has to stay."
            rows={3}
            maxLength={LINE_MAX}
            value={providerLine}
            error={tried ? lineError : null}
            onChange={(e) => {
              setProviderLine(e.target.value);
            }}
          />
        )}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy}>
            Save draft
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
