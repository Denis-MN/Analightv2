// S-02 (lab switcher) and the account menu at the bottom of the sidebar.
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate, useRouter } from '@tanstack/react-router';
import { ChevronsUpDown } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { roleNames } from '../../shared/lib/labels.js';
import { myLabsQuery, signOut, type MyLab } from '../../shared/lib/session.js';
import { usePortal } from '../../shared/ui/portal.js';
import { Badge, InitialsTile } from '../../shared/ui/surface.js';
import { toast } from '../../shared/ui/toast.js';
import { useLab } from './lab.js';

const MENU = 'z-20 w-[300px] rounded-lg border border-line bg-surface p-2 shadow-md';
const ITEM =
  'flex w-full cursor-pointer items-center justify-between gap-3 rounded-sm px-3 py-2 outline-none data-highlighted:bg-sunken';
/**
 * To the list of labs. A page with unsaved changes can stop it, so lab data is
 * dropped only once the person has really left (REQ-ACC-05).
 */
export function useToPicker(): () => Promise<void> {
  const client = useQueryClient();
  const navigate = useNavigate();
  const router = useRouter();
  return async () => {
    await client.invalidateQueries({ queryKey: myLabsQuery.queryKey, refetchType: 'none' });
    await navigate({ to: '/labs' });
    if (router.state.location.pathname === '/labs') client.removeQueries({ queryKey: ['lab'] });
  };
}

export function useSignOut(): () => void {
  const client = useQueryClient();
  const navigate = useNavigate();
  return () => {
    signOut(client).then(
      () => void navigate({ to: '/login', replace: true }),
      () => {
        toast("We couldn't sign you out. Check your connection and try again.");
      },
    );
  };
}

const NAME = 'min-w-0 flex-1 truncate font-semibold max-lg:sr-only';

export function LabSwitcher({ labs }: { readonly labs: readonly MyLab[] }) {
  const { lab } = useLab();
  const portal = usePortal();
  const navigate = useNavigate();
  const router = useRouter();
  const toPicker = useToPicker();

  const card = (
    <>
      <InitialsTile name={lab.name} />
      <span className={NAME}>{lab.name}</span>
    </>
  );
  const frame =
    'flex w-full items-center gap-3 rounded-md border border-line p-2 text-left max-lg:p-1';
  if (labs.length < 2) return <div className={frame}>{card}</div>;

  const open = async (next: MyLab): Promise<void> => {
    if (next.id === lab.id) return;
    // Leave first, so an unsaved form can still stop it. Then nothing from the
    // old lab may stay in memory (REQ-ACC-05).
    await navigate({ to: '/l/$labSlug/dashboard', params: { labSlug: next.slug } });
    // A lab can send the person to two-step setup first. Then they aren't in it yet.
    if (router.state.location.pathname.startsWith(`/l/${next.slug}/`)) {
      toast(`Now working in ${next.name}`);
    }
  };
  const ordered = [...labs].sort((a, b) => Number(b.id === lab.id) - Number(a.id === lab.id));

  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger className={`${frame} hover:bg-sunken`}>
        {card}
        <ChevronsUpDown aria-hidden className="size-4 shrink-0 text-subtle max-lg:hidden" />
        <span className="sr-only">Switch lab</span>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal container={portal}>
        <DropdownMenu.Content align="start" sideOffset={6} className={MENU}>
          <DropdownMenu.Label className="text-small px-3 py-2 text-subtle">
            Switch lab
          </DropdownMenu.Label>
          {ordered.map((l) => (
            <DropdownMenu.Item
              key={l.id}
              onSelect={() => void open(l)}
              className={`${ITEM} ${l.id === lab.id ? 'bg-primary-subtle' : ''}`}
            >
              <span className="min-w-0 truncate font-medium">{l.name}</span>
              {l.status === 'suspended' ? (
                <Badge tone="red">Suspended</Badge>
              ) : (
                <span className="text-small text-right text-muted">
                  {roleNames(l.roles, l.roleNames)}
                </span>
              )}
            </DropdownMenu.Item>
          ))}
          <DropdownMenu.Separator className="my-2 h-px bg-line" />
          <DropdownMenu.Item className={ITEM} onSelect={() => void toPicker()}>
            All my labs
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export function AccountMenu({
  fullName,
  mfaEnabled,
  severalLabs,
}: {
  readonly fullName: string;
  readonly mfaEnabled: boolean;
  readonly severalLabs: boolean;
}) {
  const { roles, roleNames: names } = useLab();
  const portal = usePortal();
  const navigate = useNavigate();
  const toPicker = useToPicker();
  const leave = useSignOut();
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger
        aria-label={`Your account, ${fullName}`}
        className="flex w-full shrink-0 items-center gap-3 rounded-md p-2 text-left hover:bg-sunken"
      >
        <InitialsTile name={fullName} round />
        <span className="min-w-0 flex-1 max-lg:hidden">
          <span className="block truncate font-medium">{fullName}</span>
          <span className="text-small block truncate text-muted">{roleNames(roles, names)}</span>
        </span>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal container={portal}>
        <DropdownMenu.Content align="start" side="top" sideOffset={6} className={MENU}>
          <DropdownMenu.Item
            className={ITEM}
            onSelect={() => void navigate({ to: '/account/profile' })}
          >
            Your account
          </DropdownMenu.Item>
          {!mfaEnabled && (
            <DropdownMenu.Item
              className={ITEM}
              onSelect={() => void navigate({ to: '/account/security/mfa' })}
            >
              Turn on two-step sign in
            </DropdownMenu.Item>
          )}
          {severalLabs && (
            <DropdownMenu.Item className={ITEM} onSelect={() => void toPicker()}>
              Switch lab
            </DropdownMenu.Item>
          )}
          <DropdownMenu.Item className={ITEM} onSelect={leave}>
            Sign out
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
