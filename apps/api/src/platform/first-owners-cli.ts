// The command. README says how to run it. It needs the database owner's login,
// which the API and the worker never have.
import { FirstOwnersError } from '@labflow/db';
import { goTrue, IdentityProviderError } from '../identity/idp.js';
import { firstOwners, readSettings, SettingsError } from './first-owners.js';

const args = process.argv.slice(2);
try {
  if (args.some((a) => a !== '--confirm')) throw new SettingsError('the only option is --confirm');
  const settings = readSettings(process.env);
  const idp = goTrue({ url: settings.GOTRUE_URL, adminToken: settings.GOTRUE_ADMIN_TOKEN });
  process.stdout.write(await firstOwners(settings, idp, args.includes('--confirm')));
} catch (error) {
  // Only our own words. A driver's message could hold an address or a host.
  const known =
    error instanceof FirstOwnersError ||
    error instanceof SettingsError ||
    error instanceof IdentityProviderError;
  process.stderr.write(`Not done: ${known ? error.message : 'unexpected error'}\n`);
  process.exitCode = 1;
}
