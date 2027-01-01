// Handlers for the route table in @labflow/contracts (api.ts). Every contract
// there needs a handler here, and nothing else can be registered.
import type { FastifyInstance } from 'fastify';
import { API_ROUTES, csrfToken, health, ready, type RouteContract } from '@labflow/contracts';
import { addRoute, type RouteDeps } from '../http/routes.js';
import { AppError } from '../http/errors.js';
import { issueCsrfToken } from '../http/security.js';
import { registerAuthRoutes, type IdentityDeps } from './auth.js';
import type { FileStorage } from '../files/storage.js';
import type { Pictures } from '../pictures/client.js';
import { registerApprovalPolicyRoutes } from './approval-policy.js';
import { registerApprovalRoutes } from './approvals.js';
import { registerBillingRoutes } from './billing.js';
import { registerProviderBillingRoutes } from './provider-billing.js';
import { registerProviderLinkRoutes } from './provider-link.js';
import { registerActivityRoutes } from './activity.js';
import { registerNotificationRoutes } from './notifications.js';
import { registerExportRoutes } from './exports.js';
import { registerBookingRoutes } from './bookings.js';
import { registerReportRoutes } from './reports.js';
import { registerRequestFormRoutes } from './request-forms.js';
import { registerResultRoutes } from './results.js';
import { registerTrendRoutes } from './trends.js';
import { registerVisitRoutes } from './visits.js';
import { registerCatalogRoutes } from './catalog.js';
import { registerDashboardRoutes } from './dashboard.js';
import { registerFinanceRoutes } from './finance.js';
import { registerFileRoutes } from './files.js';
import { registerLabSettingsRoutes } from './lab-settings.js';
import { registerPatientRoutes } from './patients.js';
import { registerProviderRoutes } from './providers.js';
import { registerTenancyRoutes } from './tenancy.js';

export function registerRoutes(
  app: FastifyInstance,
  deps: RouteDeps,
  identity: IdentityDeps,
  storage: FileStorage,
  pictures: Pictures,
  isReady: () => Promise<boolean>,
): void {
  const served: RouteContract[] = [];
  const add: typeof addRoute = (a, d, contract, handler) => {
    served.push(contract);
    addRoute(a, d, contract, handler);
  };

  add(app, deps, health, () => Promise.resolve({ status: 'ok' as const }));
  add(app, deps, ready, async () => {
    if (!(await isReady())) throw new AppError('SERVICE_UNAVAILABLE');
    return { status: 'ok' as const };
  });
  // Signed in, the token is bound to the session (P0-07). Signed out, it is
  // the double-submit cookie that protects sign in itself.
  add(app, deps, csrfToken, async ({ request, reply }) => {
    const session = await identity.sessions.resolve(request, reply);
    return {
      token: session
        ? identity.sessions.csrfFor(session.sessionId)
        : issueCsrfToken(request, reply),
    };
  });
  registerAuthRoutes(app, deps, identity, add);
  registerTenancyRoutes(app, deps, identity, add);
  registerLabSettingsRoutes(app, deps, storage, pictures, identity.email, add);
  registerApprovalPolicyRoutes(app, deps, identity, add);
  registerPatientRoutes(app, deps, identity.email, add);
  registerProviderRoutes(app, deps, identity.email, add);
  registerCatalogRoutes(app, deps, identity.email, add);
  registerBookingRoutes(app, deps, identity.email, add);
  registerVisitRoutes(app, deps, identity.checkCodes, add);
  registerBillingRoutes(app, deps, identity.email, storage, add);
  registerProviderBillingRoutes(app, deps, identity.email, storage, add);
  registerFinanceRoutes(app, deps, add);
  registerDashboardRoutes(app, deps, identity.email, add);
  registerActivityRoutes(app, deps, add);
  registerNotificationRoutes(app, deps, add);
  registerExportRoutes(app, deps, add);
  registerProviderLinkRoutes(app, deps, identity, storage, add);
  registerResultRoutes(app, deps, identity.email, add);
  registerTrendRoutes(app, deps, storage, add);
  registerApprovalRoutes(app, deps, identity.checkCodes, add);
  registerReportRoutes(app, deps, identity, storage, add);
  registerRequestFormRoutes(app, deps, storage, pictures, add);
  registerFileRoutes(app, deps, storage, pictures, identity.email, add);

  const missing = API_ROUTES.filter((r) => !served.includes(r)).map((r) => r.id);
  if (missing.length > 0) throw new Error(`Routes without a handler: ${missing.join(', ')}`);
}
