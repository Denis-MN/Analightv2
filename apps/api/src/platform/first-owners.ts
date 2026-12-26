// Makes the first two platform owners, once (P1-01d, REQ-ACC-20, D-65).
//
// Without `--confirm` it checks everything and changes nothing. It never shows or
// sends a password or a link with a token: each owner gets an email that points
// to the forgotten password page, and sets their own password from there.
import { randomUUID } from 'node:crypto';
import { personName } from '@labflow/contracts';
import { createEmailSealer, IDENTITY_TOPIC, setUpFirstOwners } from '@labflow/db';
import { z } from 'zod';
import { EMAIL_TTL_SECONDS, resetPage } from '../identity/email.js';
import type { IdentityProvider } from '../identity/idp.js';
import { newToken, normaliseEmail } from '../identity/secrets.js';

const address = z
  .string()
  .trim()
  .pipe(z.email().max(254))
  .transform((v) => normaliseEmail(v));

const Settings = z.object({
  DATABASE_OWNER_URL: z.string().min(1),
  GOTRUE_URL: z.url(),
  GOTRUE_ADMIN_TOKEN: z.string().min(20),
  OUTBOX_SECRET: z.string().min(32),
  WEB_ORIGINS: z.string().min(1),
  OWNER_1_NAME: personName,
  OWNER_1_EMAIL: address,
  OWNER_2_NAME: personName,
  OWNER_2_EMAIL: address,
  RUN_BY: personName,
});
export type FirstOwnersSettings = z.output<typeof Settings>;

export class SettingsError extends Error {
  override readonly name = 'SettingsError';
}

export function readSettings(
  env: Readonly<Record<string, string | undefined>>,
): FirstOwnersSettings {
  const parsed = Settings.safeParse(env);
  if (parsed.success) return parsed.data;
  // Names only. A value could be a password.
  const names = [...new Set(parsed.error.issues.map((i) => i.path.join('.')))];
  throw new SettingsError(`settings missing or invalid: ${names.join(', ')}`);
}

export async function firstOwners(
  settings: FirstOwnersSettings,
  idp: Pick<IdentityProvider, 'createUser' | 'deleteUser'>,
  confirm: boolean,
): Promise<string> {
  const sealer = createEmailSealer(settings.OUTBOX_SECRET);
  const webUrl = new URL(settings.WEB_ORIGINS.split(',')[0]?.trim() ?? '').origin;
  const people = [
    { fullName: settings.OWNER_1_NAME, email: settings.OWNER_1_EMAIL },
    { fullName: settings.OWNER_2_NAME, email: settings.OWNER_2_EMAIL },
  ] as const;
  const result = await setUpFirstOwners(settings.DATABASE_OWNER_URL, {
    people,
    runBy: settings.RUN_BY,
    confirm,
    // A password nobody ever sees. The owner replaces it.
    createAccount: (person) => idp.createUser(person.email, newToken()),
    removeAccount: (id) => idp.deleteUser(id),
    letter: (person) => {
      const id = randomUUID();
      const kind = 'platform_owner_added' as const;
      return {
        id,
        sealed: sealer.seal(id, IDENTITY_TOPIC, {
          kind,
          to: person.email,
          resetLink: resetPage(webUrl),
        }),
        ttlSeconds: EMAIL_TTL_SECONDS[kind],
      };
    },
  });
  if (result === 'done') {
    return 'Done. Both owners were added, and each gets an email. This command will not work again.\n';
  }
  return [
    'Checked. Nothing has changed yet. These two people will be the platform owners:',
    ...people.map((p, i) => `  ${String(i + 1)}. ${p.fullName}, ${p.email}`),
    `Run by: ${settings.RUN_BY}`,
    'This works once and can not be undone. If every letter is right, run it again with --confirm',
    '',
  ].join('\n');
}
