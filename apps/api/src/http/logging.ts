// Logger settings (REQ-NFR-13, CTL-72, doc 01 "Logging"). Every record and
// every child logger's bindings pass through redact(), and every message must
// be an event name. Fastify's own request logging is off: it logs raw URLs.
// We log the route template instead, in the onResponse hook in app.ts.
import type { FastifyServerOptions } from 'fastify';
import { redact, safeMessage } from '@labflow/contracts';

type LoggerOptions = Exclude<FastifyServerOptions['logger'], boolean | undefined>;

export function loggerOptions(
  level: string,
  stream?: { write(line: string): void },
): LoggerOptions {
  return {
    level,
    ...(stream ? { stream } : {}),
    messageKey: 'msg',
    formatters: {
      level: (label: string) => ({ level: label }),
      bindings: (bindings: Record<string, unknown>) => redact(bindings),
      log: (record: Record<string, unknown>) => redact(record),
    },
    hooks: {
      logMethod(args: unknown[], method: (...a: unknown[]) => void) {
        const [first, second] = args;
        // pino uses an Error's message as the log message. Never let it.
        if (first instanceof Error) {
          method.call(this, { err: first }, safeMessage(second ?? 'error'));
          return;
        }
        if (typeof first === 'string') {
          method.call(this, safeMessage(first));
          return;
        }
        if (args.length > 1) method.call(this, first, safeMessage(second));
        else method.call(this, first);
      },
    },
  };
}
