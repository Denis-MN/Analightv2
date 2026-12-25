// Every database connection that leaves this machine is encrypted, and the
// server's certificate is checked against its name (P0-13, SEC-C-14, CTL-74).
//
// The connection string has to say so: sslmode=verify-full, plus sslrootcert when
// the provider signs with its own authority. Weaker modes encrypt but accept any
// server. Only a database on this machine may go without.

export class DatabaseTlsError extends Error {
  override readonly name = 'DatabaseTlsError';
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
/** Settings that could point the connection elsewhere or weaken the check. */
const REFUSED = ['host', 'hostaddr', 'port', 'ssl', 'uselibpqcompat', 'sslnegotiation'];

/** Throws unless the connection is on this machine or fully verified. Never names the URL. */
export function assertVerifiedTls(connectionString: string): void {
  if (!URL.canParse(connectionString)) {
    throw new DatabaseTlsError('the database URL is not valid');
  }
  const url = new URL(connectionString);
  const names = [...url.searchParams.keys()].map((k) => k.toLowerCase());
  const bad = REFUSED.find((name) => names.includes(name));
  if (bad) throw new DatabaseTlsError(`the database URL must not set "${bad}"`);
  if (LOOPBACK.has(url.hostname.toLowerCase())) return;
  const modes = url.searchParams.getAll('sslmode');
  if (names.filter((n) => n === 'sslmode').length !== 1 || modes[0] !== 'verify-full') {
    throw new DatabaseTlsError('a database on another machine needs sslmode=verify-full');
  }
}
