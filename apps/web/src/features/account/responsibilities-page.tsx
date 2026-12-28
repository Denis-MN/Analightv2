// A-01 Responsibilities: a Doctor says yes or no to being the designated Doctor of a lab,
// and can withdraw at any time. REQ-LAB-09, REQ-ACC-16, D-33. Nobody else can do it.
import type { getMyResponsibility } from '@labflow/contracts';
import { optInAsDoctor, permissionsOf, withdrawAsDoctor, type AnswerOf } from '@labflow/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { call, isApiError } from '../../shared/lib/api.js';
import type { MyLab } from '../../shared/lib/session.js';
import { actionError, withFreshCode } from '../../shared/lib/step-up.js';
import { Button } from '../../shared/ui/button.js';
import { ConfirmDialog } from '../../shared/ui/dialog.js';
import { Checkbox } from '../../shared/ui/field.js';
import { Badge, Card, ErrorNote, QuietNote, textLink, WarnNote } from '../../shared/ui/surface.js';
import { toast } from '../../shared/ui/toast.js';
import { dayText, responsibilityQuery, useAccount } from './data.js';

type Mine = AnswerOf<typeof getMyResponsibility>;

export function AccountResponsibilities() {
  const { labs } = useAccount();
  const mine = labs.filter((l) => permissionsOf(l.roles).has('results.approve'));
  return (
    <>
      {mine.length === 0 && (
        <Card title="Responsibilities">
          <p className="text-muted">
            You don&apos;t approve results in any lab, so no lab can ask you to be its designated
            Doctor.
          </p>
        </Card>
      )}
      {mine.map((lab) => (
        <LabCard key={lab.id} lab={lab} />
      ))}
      <QuietNote>
        A designated Doctor is responsible for results a lab&apos;s Technicians release without a
        separate approval. Each lab asks for itself, and only you can answer. Its Lab Admins see
        your answer. Every change is logged.
      </QuietNote>
    </>
  );
}

const badge = (now: Mine) =>
  now.status === 'opted_in' ? (
    <Badge tone="green">Accepted</Badge>
  ) : now.status === 'asked' ? (
    <Badge tone="amber">Waiting for you</Badge>
  ) : undefined;

function LabCard({ lab }: { readonly lab: MyLab }) {
  const client = useQueryClient();
  const query = responsibilityQuery(lab.id);
  const now = useQuery(query);
  const own = now.data;
  const readOnly = lab.status === 'suspended';
  const [accepts, setAccepts] = useState(false);
  const [busy, setBusy] = useState(false);
  const [ending, setEnding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (send: () => Promise<Mine>, words: string): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      client.setQueryData(query.queryKey, await send());
      setAccepts(false);
      toast(words);
      // The steps of the lab may have changed with it.
      void client.invalidateQueries({ queryKey: ['lab', lab.id, 'context'] });
    } catch (e) {
      setError(actionError(e));
      if (isApiError(e, 'DOCTOR_NOT_ASKED')) void now.refetch();
    } finally {
      setBusy(false);
      setEnding(false);
    }
  };
  const params = { labId: lab.id };
  const accept = (): Promise<void> =>
    run(
      () =>
        withFreshCode('Accepting this responsibility needs a fresh code.', () =>
          call(optInAsDoctor, { params, body: { accept: true } }),
        ),
      `You are now the designated Doctor of ${lab.name}`,
    );
  const end = (): Promise<void> =>
    run(
      () => call(withdrawAsDoctor, { params }),
      own?.status === 'asked' ? `You said no to ${lab.name}` : `You withdrew from ${lab.name}`,
    );

  return (
    <Card title={lab.name} end={own && badge(own)}>
      {error && <ErrorNote>{error}</ErrorNote>}
      {!own ? (
        now.error ? (
          <>
            <ErrorNote>{actionError(now.error)}</ErrorNote>
            {isApiError(now.error, 'MFA_ENROLMENT_REQUIRED') ? (
              <Link
                to="/account/security/mfa"
                search={{ returnTo: '/account/responsibilities' }}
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
      ) : own.status === 'asked' ? (
        <>
          <p>
            {own.askedBy ?? 'A Lab Admin'} asks you to be the designated Doctor of {lab.name}
            {own.since !== null && `, ${dayText(own.since)}`}.
          </p>
          <ul className="flex list-disc flex-col gap-1 pl-5 text-muted">
            <li>
              The lab can then let its Technicians release results without a separate approval.
            </li>
            <li>Those reports carry your name, title, registration number and signature.</li>
            <li>You are responsible for them, also for the ones you haven&apos;t seen.</li>
            <li>You can withdraw at any time. It takes effect at once.</li>
          </ul>
          {!own.ready && <NotReady />}
          {!readOnly && (
            <>
              <Checkbox
                label="I accept responsibility"
                hint={`For results ${lab.name} releases under my name.`}
                checked={accepts}
                disabled={busy || !own.ready}
                onChange={(e) => {
                  setAccepts(e.target.checked);
                }}
              />
              <div className="flex flex-wrap gap-2">
                <Button busy={busy} disabled={!accepts || !own.ready} onClick={() => void accept()}>
                  Accept
                </Button>
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={() => {
                    setEnding(true);
                  }}
                >
                  Say no
                </Button>
              </div>
            </>
          )}
        </>
      ) : own.status === 'opted_in' ? (
        <>
          <p>
            You are the designated Doctor of {lab.name}
            {own.since !== null && ` since ${dayText(own.since)}`}.{' '}
            {own.inUse
              ? 'Its Technicians release results, and the reports carry your name and signature.'
              : "The lab doesn't use it now: every result still gets a separate approval."}
          </p>
          {!own.ready && <NotReady />}
          {!readOnly && (
            <Button
              variant="dangerOutline"
              className="self-start"
              disabled={busy}
              onClick={() => {
                setEnding(true);
              }}
            >
              Withdraw
            </Button>
          )}
        </>
      ) : (
        <p className="text-muted">
          {own.status === 'ended' && own.since !== null
            ? `You stopped being asked, or stopped being its designated Doctor, on ${dayText(own.since)}. Reports already released keep your name.`
            : `${lab.name} isn't asking you to be its designated Doctor.`}
        </p>
      )}
      {readOnly && (
        <p className="text-subtle">
          This lab is suspended and read only, so nothing is released and nothing can change now.
        </p>
      )}
      {ending && own && (
        <ConfirmDialog
          title={own.status === 'asked' ? `Say no to ${lab.name}?` : `Withdraw from ${lab.name}?`}
          text={
            own.status === 'asked'
              ? 'Its Lab Admins get an email. They can ask you again.'
              : own.inUse
                ? 'The lab goes back to One approval at once. Results that are not released yet wait for an approval. Reports already released keep your name and signature. Every Lab Admin gets an email.'
                : 'Every Lab Admin gets an email. The lab can ask you again.'
          }
          confirm={own.status === 'asked' ? 'Say no' : 'Withdraw'}
          danger
          busy={busy}
          onConfirm={() => void end()}
          onCancel={() => {
            setEnding(false);
          }}
        />
      )}
    </Card>
  );
}

const NotReady = () => (
  <WarnNote>
    Reports need your signature, title and registration number. Add your signature under{' '}
    <Link to="/account/signatures" className={textLink}>
      Signatures
    </Link>
    , and ask a Lab Admin for the other two.
  </WarnNote>
);
