// The worker container's health check (P0-13): `node dist/healthcheck.js`.
import { isAlive } from './heartbeat.js';

const file = process.env['WORKER_HEARTBEAT_FILE'];
process.exitCode = file && isAlive(file) ? 0 : 1;
