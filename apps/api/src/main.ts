// Starts the API (P0-06, P0-07). `pnpm --filter @labflow/api dev` locally.
// Memberships arrive in P0-08: until then every lab route answers 404.
import { createDatabase } from '@labflow/db';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { noMemberships } from './http/guards.js';
import { bundledList } from './identity/breached.js';
import { altcha } from './identity/captcha.js';
import { notSending } from './identity/email.js';
import { goTrue } from './identity/idp.js';
import { createIdentityKeys } from './identity/secrets.js';
import { sessionManager } from './identity/sessions.js';

const config = loadConfig(process.env);
const database = createDatabase({
  connectionString: config.databaseUrl,
  applicationName: 'labflow-api',
});
const keys = createIdentityKeys(config.authSecret, config.mfaKeys);
// Emails are dropped until the SMTP adapter lands (P0-11).
const email = notSending;
const app = buildApp({
  database,
  memberships: noMemberships,
  webOrigins: config.webOrigins,
  logLevel: config.logLevel,
  identity: {
    idp: goTrue({ url: config.goTrueUrl, adminToken: config.goTrueAdminToken }),
    keys,
    captcha: altcha({
      key: keys.key('captcha'),
      cost: config.captchaCost,
      maxCounter: config.captchaMaxCounter,
    }),
    breached: bundledList(),
    email,
    sessions: sessionManager({ database, keys, email }),
    webUrl: config.webOrigins[0] ?? 'http://localhost:5173',
    minResponseMs: config.authMinResponseMs,
  },
});

async function shutdown(): Promise<void> {
  await app.close();
  await database.close();
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    shutdown().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  });
}

await app.listen({ host: config.host, port: config.port });
app.log.info({ port: config.port }, 'server.listening');
