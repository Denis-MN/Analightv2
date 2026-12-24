// Worker logs (REQ-NFR-13, CTL-72): one JSON line each, through the same
// allow-list as the API. No email address, link, lab name or library message.
import { redact, safeMessage } from '@labflow/contracts';

export type Fields = Readonly<Record<string, unknown>>;

export interface Logger {
  info(event: string, fields?: Fields): void;
  warn(event: string, fields?: Fields): void;
  error(event: string, fields?: Fields): void;
}

export function createLogger(write: (line: string) => void): Logger {
  const at =
    (level: string) =>
    (event: string, fields: Fields = {}): void => {
      const record = redact({ level, time: Date.now(), ...fields });
      write(`${JSON.stringify({ ...record, msg: safeMessage(event) })}\n`);
    };
  return { info: at('info'), warn: at('warn'), error: at('error') };
}
