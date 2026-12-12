// Prints a login service admin token for this laptop (P0-07, SEC-C-02).
// Local only: it signs with GOTRUE_JWT_SECRET from .env. The API never signs
// anything itself. Staging uses asymmetric keys and a token from the secrets
// manager instead.
import { createHmac } from 'node:crypto';

if (process.env.LABFLOW_ENV !== 'local') {
  process.stderr.write('Refused: LABFLOW_ENV must be local\n');
  process.exit(1);
}
const secret = process.env.GOTRUE_JWT_SECRET;
if (!secret) {
  process.stderr.write('GOTRUE_JWT_SECRET is not set. Copy .env.example to .env\n');
  process.exit(1);
}
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const now = Math.floor(Date.now() / 1000);
const head = b64({ alg: 'HS256', typ: 'JWT' });
const body = b64({ role: 'service_role', iat: now, exp: now + 90 * 24 * 3600 });
const sig = createHmac('sha256', secret).update(`${head}.${body}`).digest('base64url');
process.stdout.write(`${head}.${body}.${sig}\n`);
