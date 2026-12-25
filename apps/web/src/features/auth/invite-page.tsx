// P-08: accept an invite. REQ-ACC-06, REQ-ACC-12, SEC-B-03, SEC-B-32.
// The API never says whether the invited address has an account, so the page
// offers both: create one, or sign in.
import { acceptInvitation, previewInvitation, register, type AnswerOf } from '@labflow/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { LockKeyhole } from 'lucide-react';
import { useEffect, useState, type ReactNode, type SyntheticEvent } from 'react';
import { call, isApiError } from '../../shared/lib/api.js';
import { emailLink } from '../../shared/lib/email-link.js';
import { useTitle, useWait, waitLabel } from '../../shared/lib/hooks.js';
import { roleNames } from '../../shared/lib/labels.js';
import { passwordProblem } from '../../shared/lib/password.js';
import { locked, meQuery, myLabsQuery, signOut } from '../../shared/lib/session.js';
import { onOtherTab } from '../../shared/lib/tabs.js';
import { Button, LinkButton } from '../../shared/ui/button.js';
import { Field } from '../../shared/ui/field.js';
import {
  Badge,
  ButtonLink,
  CardPage,
  ErrorNote,
  InitialsTile,
  textLink,
} from '../../shared/ui/surface.js';
import { toast } from '../../shared/ui/toast.js';
import { Captcha } from './captcha.js';
import { NewPassword } from './new-password.js';

type Invite = AnswerOf<typeof previewInvitation>;
type Ended = 'expired' | 'inactive' | 'no_link';

const TRY_AGAIN = 'Something went wrong. Try again.';
const SIGN_OUT_FAILED = "We couldn't sign you out. Check your connection and try again.";

const day = new Intl.DateTimeFormat('en-GB', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  timeZone: 'Africa/Nairobi',
});
const time = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Africa/Nairobi',
});

/** "test@example.test" becomes "t•••••t@example.test". */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  const name = email.slice(0, at);
  return `${name.slice(0, 1)}•••••${name.length > 2 ? name.slice(-1) : ''}${email.slice(at)}`;
}

export function InvitePage({ token }: { readonly token: string | null }) {
  // After signing out, everything on the page starts again.
  const [round, setRound] = useState(0);
  if (token === null) return <InviteEnded why="no_link" />;
  return (
    <OpenInvite
      key={round}
      token={token}
      onSignedOut={() => {
        setRound(round + 1);
      }}
    />
  );
}

function OpenInvite({
  token,
  onSignedOut,
}: {
  readonly token: string;
  readonly onSignedOut: () => void;
}) {
  useTitle('Join a lab');
  const client = useQueryClient();
  const [ended, setEnded] = useState<Ended | null>(null);
  const [registered, setRegistered] = useState(false);
  const me = useQuery(meQuery);
  const invite = useQuery({
    queryKey: ['invite', token],
    queryFn: () => call(previewInvitation, { body: { token } }),
    staleTime: Infinity,
    gcTime: 0,
  });
  const state = me.data?.session.state;
  useEffect(() => {
    if (state === 'locked') locked.set(true);
  }, [state]);
  // They confirmed their email in another tab, which signed them in.
  useEffect(
    () =>
      onOtherTab((event) => {
        if (event.kind === 'signed_in') {
          void client.invalidateQueries({ queryKey: meQuery.queryKey, exact: true });
        }
      }),
    [client],
  );

  const failed = invite.error ?? me.error;
  if (isApiError(invite.error, 'TOKEN_INVALID')) return <InviteEnded why="inactive" />;
  if (failed) {
    return (
      <CardPage>
        <h1 className="text-h2">This page didn't load</h1>
        <p className="text-muted">{isApiError(failed) ? failed.message : TRY_AGAIN}</p>
        <Button
          onClick={() => {
            void invite.refetch();
            void me.refetch();
          }}
        >
          Try again
        </Button>
      </CardPage>
    );
  }
  if (!invite.data || me.data === undefined) {
    return (
      <CardPage>
        <p role="status" className="text-muted">
          Opening your invite…
        </p>
      </CardPage>
    );
  }
  if (ended) return <InviteEnded why={ended} />;
  if (invite.data.state !== 'live') {
    return <InviteEnded why={invite.data.state === 'expired' ? 'expired' : 'inactive'} />;
  }
  const signedIn = me.data !== null && state !== 'mfa_pending' ? me.data.user.email : null;
  if (signedIn !== null) {
    return signedIn.toLowerCase() === invite.data.email.toLowerCase() ? (
      <Accept invite={invite.data} token={token} onEnded={setEnded} />
    ) : (
      <SomeoneElse invited={invite.data.email} signedIn={signedIn} onSignedOut={onSignedOut} />
    );
  }
  return registered ? (
    <ConfirmFirst invite={invite.data} />
  ) : (
    <CreateAccount
      invite={invite.data}
      onDone={() => {
        setRegistered(true);
      }}
    />
  );
}

function InviteHeader({ invite }: { readonly invite: Invite }) {
  const expires = new Date(invite.expiresAt);
  return (
    <div className="flex flex-col gap-3">
      <InitialsTile name={invite.labName} size="size-12" />
      <h1 className="text-h1 break-words">Join {invite.labName}</h1>
      <div className="flex flex-wrap items-center gap-2 text-muted">
        <span className="break-words">{invite.inviterName} invited you as</span>
        {invite.roles.map((role) => (
          <Badge key={role} tone="blue">
            {roleNames([role])}
          </Badge>
        ))}
      </div>
      <p className="text-subtle">
        This invite expires on {day.format(expires)} at {time.format(expires)}.
      </p>
    </div>
  );
}

function CreateAccount({
  invite,
  onDone,
}: {
  readonly invite: Invite;
  readonly onDone: () => void;
}) {
  const [fullName, setFullName] = useState('');
  const [password, setPassword] = useState('');
  const [refused, setRefused] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [captcha, setCaptcha] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const [left, wait] = useWait();

  const submit = async (event: SyntheticEvent): Promise<void> => {
    event.preventDefault();
    if (busy || left > 0) return;
    setRefused(null);
    if (!captcha) {
      setError("Tick “I'm not a robot” first.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await call(register, {
        body: { fullName: fullName.trim(), email: invite.email, password, captcha },
      });
      onDone();
    } catch (e) {
      // An answer works once.
      setCaptcha(null);
      setTries((n) => n + 1);
      if (!isApiError(e)) setError(TRY_AGAIN);
      else {
        if (e.retryAfter !== null) wait(e.retryAfter);
        const why = passwordProblem(e);
        if (why) setRefused(why);
        else setError(e.message);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <CardPage
      below={
        <>
          Already use LabFlow?{' '}
          <Link to="/login" search={{ returnTo: '/invite' }} className={textLink}>
            Sign in to accept
          </Link>
        </>
      }
    >
      <InviteHeader invite={invite} />
      {error && <ErrorNote>{error}</ErrorNote>}
      <form className="flex flex-col gap-5" noValidate onSubmit={(e) => void submit(e)}>
        <Field
          label="Full name"
          name="name"
          autoComplete="name"
          required
          maxLength={200}
          value={fullName}
          onChange={(e) => {
            setFullName(e.target.value);
          }}
        />
        <Field
          label="Email"
          type="email"
          name="email"
          autoComplete="username"
          disabled
          value={invite.email}
          hint="The invite only works for this address."
          adornment={<LockKeyhole aria-hidden className="size-4 text-muted" />}
        />
        <NewPassword
          label="Password"
          value={password}
          onChange={(value) => {
            setPassword(value);
            setRefused(null);
          }}
          error={refused}
        />
        <Captcha key={tries} onSolved={setCaptcha} />
        <Button
          type="submit"
          className="w-full"
          busy={busy}
          disabled={left > 0 || !fullName.trim() || !password}
        >
          {left > 0 ? waitLabel(left) : 'Create account and join'}
        </Button>
      </form>
    </CardPage>
  );
}

function ConfirmFirst({ invite }: { readonly invite: Invite }) {
  const client = useQueryClient();
  const [notYet, setNotYet] = useState(false);
  const [busy, setBusy] = useState(false);
  const check = async (): Promise<void> => {
    setBusy(true);
    setNotYet(false);
    // Signed in now? Then the page above shows the accept step.
    const me = await client.query({ ...meQuery, staleTime: 0 }).catch(() => null);
    if (me === null) setNotYet(true);
    setBusy(false);
  };
  return (
    <CardPage>
      <div role="status">
        <h1 className="text-h1">Check your email</h1>
        <p className="break-words text-muted">
          We've sent a link to {invite.email}. Open it to confirm your address, then come back here
          to join {invite.labName}.
        </p>
      </div>
      {notYet && (
        <ErrorNote>
          Not confirmed in this browser yet. If you used another device, sign in below.
        </ErrorNote>
      )}
      <Button className="w-full" busy={busy} onClick={() => void check()}>
        I've confirmed my email
      </Button>
      <p className="text-subtle">
        Can't find it? Look in your spam folder. Or{' '}
        <Link to="/login" search={{ returnTo: '/invite' }} className={textLink}>
          sign in
        </Link>
        , and we'll send a new link if you need one.
      </p>
    </CardPage>
  );
}

function Accept({
  invite,
  token,
  onEnded,
}: {
  readonly invite: Invite;
  readonly token: string;
  readonly onEnded: (why: Ended) => void;
}) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const accept = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const { lab } = await call(acceptInvitation, { body: { token } });
      client.removeQueries({ queryKey: myLabsQuery.queryKey });
      await navigate({
        to: '/l/$labSlug/dashboard',
        params: { labSlug: lab.slug },
        replace: true,
      });
      emailLink.set(null);
      toast(`You've joined ${lab.name}`);
    } catch (e) {
      if (isApiError(e, 'INVITATION_EXPIRED')) onEnded('expired');
      else if (isApiError(e, 'INVITATION_INACTIVE', 'TOKEN_INVALID')) onEnded('inactive');
      else setError(isApiError(e) ? e.message : TRY_AGAIN);
    } finally {
      setBusy(false);
    }
  };
  return (
    <CardPage>
      <InviteHeader invite={invite} />
      {error && <ErrorNote>{error}</ErrorNote>}
      <Button className="w-full" busy={busy} onClick={() => void accept()}>
        Accept and join {invite.labName}
      </Button>
      <p className="break-words text-subtle">You're signed in as {invite.email}.</p>
    </CardPage>
  );
}

function SomeoneElse({
  invited,
  signedIn,
  onSignedOut,
}: {
  readonly invited: string;
  readonly signedIn: string;
  readonly onSignedOut: () => void;
}) {
  const client = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <CardPage>
      <div>
        <h1 className="text-h2">You're signed in as someone else</h1>
        <p className="break-words text-muted">
          This invite is for {maskEmail(invited)}. You're signed in as {signedIn}.
        </p>
      </div>
      {error && <ErrorNote>{error}</ErrorNote>}
      <Button
        className="w-full"
        busy={busy}
        onClick={() => {
          setBusy(true);
          setError(null);
          signOut(client).then(onSignedOut, () => {
            setBusy(false);
            setError(SIGN_OUT_FAILED);
          });
        }}
      >
        Sign out and continue
      </Button>
      <StaySignedIn />
    </CardPage>
  );
}

function StaySignedIn() {
  const navigate = useNavigate();
  return (
    <LinkButton
      onClick={() => {
        emailLink.set(null);
        void navigate({ to: '/labs', replace: true });
      }}
    >
      Stay signed in
    </LinkButton>
  );
}

const ENDED: Readonly<Record<Ended, readonly [heading: string, text: string]>> = {
  expired: [
    'This invite has expired',
    'Invites last 72 hours. Ask the person who invited you to send a new one.',
  ],
  inactive: [
    'This invite is no longer active',
    "It was already used or cancelled by the lab. If you still need access, ask the lab's admin.",
  ],
  no_link: [
    'Open your invite again',
    'Use the link in the invite email to come back to this page.',
  ],
};

function InviteEnded({ why }: { readonly why: Ended }): ReactNode {
  useTitle('Join a lab');
  const [heading, text] = ENDED[why];
  return (
    <CardPage>
      <div>
        <h1 className="text-h2">{heading}</h1>
        <p className="text-muted">{text}</p>
      </div>
      <ButtonLink to="/labs" variant="secondary">
        Go to LabFlow
      </ButtonLink>
    </CardPage>
  );
}
