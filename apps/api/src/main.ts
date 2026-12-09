// Starts the API (P0-06). `pnpm --filter @labflow/api dev` locally.
// Sessions arrive in P0-07 and memberships in P0-08. Until then every route
// that isn't public answers 401.
import { createDatabase } from '@labflow/db';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { noMemberships, noSessions } from './http/guards.js';

const config = loadConfig(process.env);
const database = createDatabase({
  connectionString: config.databaseUrl,
  applicationName: 'labflow-api',
});
const app = buildApp({
  database,
  authenticator: noSessions,
  memberships: noMemberships,
  webOrigins: config.webOrigins,
  logLevel: config.logLevel,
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
