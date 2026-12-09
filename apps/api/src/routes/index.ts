// Handlers for the route table in @labflow/contracts (api.ts). Every contract
// there needs a handler here, and nothing else can be registered.
import type { FastifyInstance } from 'fastify';
import { API_ROUTES, csrfToken, health, type RouteContract } from '@labflow/contracts';
import { addRoute, type RouteDeps } from '../http/routes.js';
import { issueCsrfToken } from '../http/security.js';

export function registerRoutes(app: FastifyInstance, deps: RouteDeps): void {
  const served: RouteContract[] = [];
  const add: typeof addRoute = (a, d, contract, handler) => {
    served.push(contract);
    addRoute(a, d, contract, handler);
  };

  add(app, deps, health, () => Promise.resolve({ status: 'ok' as const }));
  add(app, deps, csrfToken, ({ request, reply }) =>
    Promise.resolve({ token: issueCsrfToken(request, reply) }),
  );

  const missing = API_ROUTES.filter((r) => !served.includes(r)).map((r) => r.id);
  if (missing.length > 0) throw new Error(`Routes without a handler: ${missing.join(', ')}`);
}
