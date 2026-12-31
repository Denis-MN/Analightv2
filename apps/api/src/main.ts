// Starts the API (P0-06, P0-07, P0-08). `pnpm --filter @labflow/api dev` locally.
import { createCheckCodes, createDatabase, createEmailSealer } from '@labflow/db';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { s3Storage } from './files/storage.js';
import { bundledList, pwnedRange } from './identity/breached.js';
import { altcha } from './identity/captcha.js';
import { emailQueue } from './identity/email.js';
import { goTrue } from './identity/idp.js';
import { createIdentityKeys } from './identity/secrets.js';
import { pictureService } from './pictures/client.js';
import { sessionManager } from './identity/sessions.js';

const config = loadConfig(process.env);
const database = createDatabase({
  connectionString: config.databaseUrl,
  applicationName: 'labflow-api',
});
// Before anything listens (SEC-C-46).
await database.verifyLogin();
const keys = createIdentityKeys(config.authSecret, config.mfaKeys);
// Emails go to the outbox. The worker sends them (P0-10a).
const email = emailQueue(createEmailSealer(config.outboxSecret));
const webUrl = config.webOrigins[0] ?? 'http://localhost:5173';
const app = buildApp({
  database,
  storage: s3Storage(config.storage),
  pictures: pictureService(config.picturesUrl),
  webOrigins: config.webOrigins,
  trustedProxies: config.trustedProxies,
  logLevel: config.logLevel,
  identity: {
    idp: goTrue({ url: config.goTrueUrl, adminToken: config.goTrueAdminToken }),
    keys,
    captcha: altcha({
      key: keys.key('captcha'),
      cost: config.captchaCost,
      maxCounter: config.captchaMaxCounter,
    }),
    breached: pwnedRange({ fallback: bundledList() }),
    email,
    sessions: sessionManager({ database, keys, email, webUrl }),
    webUrl,
    checkCodes: createCheckCodes(config.reportCheckKey, webUrl),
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
