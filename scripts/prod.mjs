// The production build on this machine (P0-13, D-76). Synthetic data only (D-45).
//   node scripts/prod.mjs build    builds the two images
//   node scripts/prod.mjs up       makes the settings once, then starts everything
//   node scripts/prod.mjs down     stops it and keeps the data
//   node scripts/prod.mjs wipe     stops it and deletes its data and settings
//   node scripts/prod.mjs compose ...   any other docker compose command
//
// Settings and certificates are random, made on the spot in .prod/ (git ignores
// it), and good for nothing but this stack.
import { execFileSync } from 'node:child_process';
import { createPrivateKey, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const home = path.join(root, '.prod');
const settingsFile = path.join(home, 'settings.env');
const TLS_SERVERS = ['postgres', 'objectstore', 'mailpit'];
const DAYS = 30;

const run = (command, args, options = {}) =>
  execFileSync(command, args, { cwd: root, stdio: 'inherit', ...options });

/** Arguments that point docker compose at this stack. */
const COMPOSE = ['compose', '-f', 'docker-compose.prod.yml', '--env-file', '.prod/settings.env'];
const compose = (...args) => run('docker', [...COMPOSE, ...args]);

/** A small certificate authority and one certificate for each server that speaks TLS. */
function makeCertificates(dir) {
  const openssl = (...args) => run('openssl', args, { cwd: dir, stdio: 'pipe' });
  const key = (name) =>
    writeFileSync(
      path.join(dir, `${name}.key`),
      generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({
        type: 'pkcs8',
        format: 'pem',
      }),
    );
  writeFileSync(
    path.join(dir, 'openssl.cnf'),
    [
      '[req]',
      'distinguished_name = name',
      '[name]',
      '[ca]',
      'basicConstraints = critical, CA:TRUE, pathlen:0',
      'keyUsage = critical, keyCertSign, cRLSign',
      'subjectKeyIdentifier = hash',
      ...TLS_SERVERS.flatMap((name) => [
        `[${name}]`,
        'basicConstraints = critical, CA:FALSE',
        'keyUsage = critical, digitalSignature',
        'extendedKeyUsage = serverAuth',
        'authorityKeyIdentifier = keyid',
        `subjectAltName = DNS:${name}`,
      ]),
      '',
    ].join('\n'),
  );
  const config = ['-config', 'openssl.cnf'];
  key('ca');
  openssl('req', '-x509', '-new', '-key', 'ca.key', '-sha256', '-days', String(DAYS),
    '-subj', '/CN=LabFlow production-like CA', ...config, '-extensions', 'ca', '-out', 'ca.pem'); // prettier-ignore
  for (const [i, name] of TLS_SERVERS.entries()) {
    key(name);
    openssl('req', '-new', '-key', `${name}.key`, '-subj', `/CN=${name}`, ...config, '-out', `${name}.csr`); // prettier-ignore
    openssl('x509', '-req', '-in', `${name}.csr`, '-CA', 'ca.pem', '-CAkey', 'ca.key',
      '-set_serial', String(i + 2), '-sha256', '-days', String(DAYS),
      '-extfile', 'openssl.cnf', '-extensions', name, '-out', `${name}.pem`); // prettier-ignore
    rmSync(path.join(dir, `${name}.csr`));
  }
  // Nothing more can be signed with it.
  rmSync(path.join(dir, 'ca.key'));
  rmSync(path.join(dir, 'openssl.cnf'));
}

/**
 * The login service signs with its own private key. The API gets one ready made
 * admin token and never a key that could make another (SEC-C-02).
 */
export function makeLoginKeys(now = Math.floor(Date.now() / 1000)) {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = {
    ...privateKey.export({ format: 'jwk' }),
    kid: randomBytes(8).toString('hex'),
    alg: 'ES256',
    use: 'sig',
    key_ops: ['sign', 'verify'],
  };
  const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const text = `${part({ alg: 'ES256', typ: 'JWT', kid: jwk.kid })}.${part({
    role: 'service_role',
    aud: 'authenticated',
    iat: now,
    exp: now + DAYS * 24 * 3600,
  })}`;
  const signed = sign('sha256', Buffer.from(text), {
    key: createPrivateKey({ key: jwk, format: 'jwk' }),
    dsaEncoding: 'ieee-p1363',
  });
  return { keys: JSON.stringify([jwk]), adminToken: `${text}.${signed.toString('base64url')}` };
}

// P1-11b: the worker's key for report PDFs, and the key for the code in their QR.
const reportKeys = () => ({
  REPORTS_ACCESS_KEY: `reports-${randomBytes(4).toString('hex')}`,
  REPORTS_SECRET_KEY: randomBytes(24).toString('hex'),
  REPORT_CHECK_KEY: randomBytes(24).toString('hex'),
});
const eraseKey = () => ({
  ERASE_ACCESS_KEY: `erase-${randomBytes(4).toString('hex')}`,
  ERASE_SECRET_KEY: randomBytes(24).toString('hex'),
});
const asLines = (settings) =>
  Object.entries(settings)
    .map(([k, v]) => `${k}=${v}\n`)
    .join('');

/** False: there are no settings yet. */
function keepsSettings() {
  let file;
  try {
    file = openSync(settingsFile, 'r+');
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
  try {
    // An older folder gets the keys it lacks, and keeps the rest. Read first, so they
    // go at the end.
    const has = readFileSync(file, 'utf8');
    if (!/^ERASE_ACCESS_KEY=/m.test(has)) writeSync(file, asLines(eraseKey()));
    if (!/^REPORTS_ACCESS_KEY=/m.test(has)) writeSync(file, asLines(reportKeys()));
  } finally {
    closeSync(file);
  }
  return true;
}

function setup() {
  if (keepsSettings()) return;
  // Made aside and renamed, so a half made folder is never used.
  const dir = path.join(root, '.prod.new');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { mode: 0o700 });
  makeCertificates(dir);
  const secret = () => randomBytes(24).toString('hex');
  const login = makeLoginKeys();
  const settings = {
    POSTGRES_PASSWORD: secret(),
    LABFLOW_OWNER_PASSWORD: secret(),
    LABFLOW_APP_PASSWORD: secret(),
    LABFLOW_AUTH_PASSWORD: secret(),
    LABFLOW_JOBS_PASSWORD: secret(),
    GOTRUE_JWT_SECRET: secret(),
    GOTRUE_JWT_KEYS: `'${login.keys}'`,
    GOTRUE_ADMIN_TOKEN: login.adminToken,
    AUTH_SECRET: secret(),
    OUTBOX_SECRET: secret(),
    MFA_KEYS: `k1:${secret()}`,
    RUSTFS_ACCESS_KEY: `root-${randomBytes(4).toString('hex')}`,
    RUSTFS_SECRET_KEY: secret(),
    S3_ACCESS_KEY: `files-${randomBytes(4).toString('hex')}`,
    S3_SECRET_KEY: secret(),
    SWEEP_ACCESS_KEY: `sweep-${randomBytes(4).toString('hex')}`,
    SWEEP_SECRET_KEY: secret(),
    ...eraseKey(),
    ...reportKeys(),
    ANCHOR_ACCESS_KEY: `anchor-${randomBytes(4).toString('hex')}`,
    ANCHOR_SECRET_KEY: secret(),
    SMTP_USER: 'labflow-worker',
    SMTP_PASSWORD: secret(),
  };
  writeFileSync(path.join(dir, 'settings.env'), asLines(settings), { mode: 0o600 });
  rmSync(home, { recursive: true, force: true });
  renameSync(dir, home);
}

const actions = {
  build() {
    for (const target of ['app', 'web']) {
      run('docker', ['build', '-f', 'docker/Dockerfile', '--target', target, '-t', `labflow-${target}:local`, '.']); // prettier-ignore
    }
  },
  up() {
    setup();
    compose('up', '-d', '--wait', 'postgres', 'objectstore', 'mailpit');
    // One-off commands, before the app starts (architecture/20 checklist, step 3).
    run('docker', [...COMPOSE, 'run', '--rm', '-T', 'storage-setup'], {
      input: readFileSync(path.join(root, 'docker/prod/storage-setup.mjs')),
      stdio: ['pipe', 'inherit', 'inherit'],
    });
    compose('run', '--rm', '-T', 'migrate');
    compose('up', '-d', '--wait');
    process.stdout.write('Ready: http://localhost:8080  Emails: http://localhost:8026\n');
  },
  down() {
    if (existsSync(settingsFile)) compose('--profile', 'setup', 'down');
  },
  wipe() {
    if (existsSync(settingsFile)) compose('--profile', 'setup', 'down', '--volumes');
    rmSync(home, { recursive: true, force: true });
  },
  compose() {
    compose(...process.argv.slice(3));
  },
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const action = actions[process.argv[2] ?? ''];
  if (!action) {
    process.stderr.write('Use: build, up, down, wipe or compose\n');
    process.exit(1);
  }
  try {
    action();
  } catch (error) {
    // The command already said what went wrong. Its arguments stay out of the output.
    process.exitCode = typeof error?.status === 'number' ? error.status : 1;
    if (typeof error?.status !== 'number') process.stderr.write(`${error?.message ?? 'failed'}\n`);
  }
}
