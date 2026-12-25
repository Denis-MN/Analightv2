// The API container's health check (P0-13): `node dist/healthcheck.js`.
const port = process.env['API_PORT'] ?? '3000';
try {
  const response = await fetch(`http://127.0.0.1:${port}/api/v1/ready`, {
    signal: AbortSignal.timeout(4000),
  });
  process.exitCode = response.ok ? 0 : 1;
} catch {
  process.exitCode = 1;
}
