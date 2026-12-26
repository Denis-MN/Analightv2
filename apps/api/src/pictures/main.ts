// Starts the picture service: `node dist/pictures/main.js`. It has two settings,
// and neither is a secret.
import { pictureServer } from './server.js';

const host = process.env['PICTURES_HOST'] ?? '127.0.0.1';
const port = Number(process.env['PICTURES_PORT'] ?? '3100');
const server = pictureServer();
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    server.close(() => process.exit(0));
    server.closeIdleConnections();
  });
}
server.listen(port, host, () => {
  process.stdout.write(`{"level":30,"msg":"pictures.listening","port":${String(port)}}\n`);
});
