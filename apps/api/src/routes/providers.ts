// Providers (P1-07). REQ-PRV-01, REQ-PRV-02, REQ-ACC-23.
import type { FastifyInstance } from 'fastify';
import {
  createProvider,
  getProvider,
  listProviders,
  listUsualProviders,
  PROVIDERS_MOST,
  updateProvider,
  type ProviderKind,
  type ResponseOf,
} from '@labflow/contracts';
import { providers, type TenantDb } from '@labflow/db';
import { AppError } from '../http/errors.js';
import type { addRoute, RouteDeps } from '../http/routes.js';
import type { EmailQueue } from '../identity/email.js';
import { tellAdmins } from './tell-admins.js';

async function saving<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (providers.isNameTaken(error)) throw new AppError('PROVIDER_NAME_TAKEN');
    throw error;
  }
}

export function registerProviderRoutes(
  app: FastifyInstance,
  deps: RouteDeps,
  email: EmailQueue,
  add: typeof addRoute,
): void {
  const found = async (db: TenantDb, id: string): Promise<providers.Provider> => {
    const provider = await providers.getProvider(db, id);
    if (!provider) throw new AppError('NOT_FOUND');
    return provider;
  };
  const view = async (db: TenantDb, id: string): Promise<ResponseOf<typeof getProvider>> => {
    const p = await found(db, id);
    return {
      ...p,
      kind: p.kind as ProviderKind,
      inactive: p.inactive && {
        since: p.inactive.since.toISOString(),
        reason: p.inactive.reason,
      },
    };
  };

  add(app, deps, listProviders, async ({ db }) => ({
    data: (await providers.listProviders(db)).map((p) => ({ ...p, kind: p.kind as ProviderKind })),
  }));

  add(app, deps, listUsualProviders, async ({ db }) => ({
    data: (await providers.listProviders(db))
      .filter((p) => p.active)
      .map(({ id, name, kind }) => ({ id, name, kind: kind as ProviderKind })),
  }));

  add(app, deps, createProvider, async ({ db, body }) => {
    if ((await providers.countProviders(db)) >= PROVIDERS_MOST) {
      throw new AppError('PROVIDERS_FULL');
    }
    return view(db, await saving(() => providers.createProvider(db, body)));
  });

  add(app, deps, getProvider, ({ db, params }) => view(db, params.providerId));

  add(app, deps, updateProvider, async ({ db, params, body, lab }) => {
    const { version, ...changes } = body;
    const before = await found(db, params.providerId);
    if (!(await saving(() => providers.updateProvider(db, before.id, changes, version)))) {
      throw new AppError('VERSION_CONFLICT');
    }
    // Patient names and amounts go to this address, so a change is never quiet
    // (security/17 section 4). The email doesn't hold the addresses.
    if (changes.billingEmail !== undefined && changes.billingEmail !== before.billingEmail) {
      const providerName = changes.name ?? before.name;
      await tellAdmins(
        db,
        email,
        lab,
        ({ by, ...rest }) => ({
          kind: 'provider_email_changed',
          ...rest,
          providerName,
          changedBy: by,
        }),
        ['finance_officer'],
      );
    }
    return view(db, before.id);
  });
}
