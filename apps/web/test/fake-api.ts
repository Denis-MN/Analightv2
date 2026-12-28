// A fake API for component tests. It answers through the real contracts, so a
// test can't use an answer the API would never give. Synthetic data only (D-73).
import type { me } from '@labflow/contracts';
import {
  API_PREFIX,
  ERRORS,
  labContext,
  login,
  myAddons,
  myLabs,
  ProblemSchema,
  USUAL_NAMES,
  type AnswerOf,
  type ErrorCode,
  type RouteContract,
} from '@labflow/contracts';
import { vi } from 'vitest';

export interface Sent {
  readonly method: string;
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
}
interface Answer {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
}
type Handler = Answer | ((sent: Sent) => Answer);

/** An error exactly as the API writes it, status and words included. */
export function problem(code: ErrorCode, extra: object = {}): Answer {
  const { status, title, detail } = ERRORS[code];
  const body = { type: 'about:blank', title, status, code, detail, requestId: 'test', ...extra };
  return { status, body: ProblemSchema.parse(body) };
}

export class FakeApi {
  readonly sent: Sent[] = [];
  readonly #handlers = new Map<string, Handler>();

  constructor() {
    this.on('GET /csrf', { body: { token: 'csrf-signed-out' } });
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init: RequestInit) => {
        const sent: Sent = {
          method: init.method ?? 'GET',
          path: url.replace(API_PREFIX, ''),
          headers: init.headers as Record<string, string>,
          body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
        };
        this.sent.push(sent);
        const handler = this.#handlers.get(`${sent.method} ${sent.path}`);
        if (!handler) return Promise.reject(new Error(`No answer for ${sent.method} ${url}`));
        const answer = typeof handler === 'function' ? handler(sent) : handler;
        const status = answer.status ?? 200;
        return Promise.resolve(
          new Response(status === 204 ? null : JSON.stringify(answer.body), {
            status,
            ...(answer.headers ? { headers: answer.headers } : {}),
          }),
        );
      }),
    );
  }

  on(route: string, handler: Handler): this {
    this.#handlers.set(route, handler);
    return this;
  }

  answer<C extends RouteContract>(contract: C, body: AnswerOf<C>, path: string = contract.path) {
    contract.response.parse(body);
    return this.on(`${contract.method} ${path}`, { body });
  }

  calls(route: string): Sent[] {
    return this.sent.filter((s) => `${s.method} ${s.path}` === route);
  }
}

export const LAB_A = '00000000-0000-4000-8000-00000000000a';
export const LAB_B = '00000000-0000-4000-8000-00000000000b';
type Me = AnswerOf<typeof me>;
type Lab = AnswerOf<typeof myLabs>['data'][number];

export const meAs = (state: Me['session']['state'] = 'active', sharedComputer = false): Me => ({
  user: {
    id: '00000000-0000-4000-8000-0000000000f1',
    email: 'user1@example.test',
    fullName: 'Test User',
    phone: null,
    mfaEnabled: false,
    mfaEnabledAt: null,
    emailVerified: true,
    backupCodesLeft: 0,
  },
  session: {
    state,
    mfaFresh: false,
    sharedComputer,
    idleMinutes: 15,
    expiresAt: '2030-01-01T00:00:00.000Z',
  },
});

export const labA: Lab = {
  id: LAB_A,
  slug: 'test-lab-a',
  name: 'Test Lab A',
  status: 'active',
  roles: ['receptionist'],
  roleNames: USUAL_NAMES,
  joinedAt: '2026-01-01T00:00:00.000Z',
  onlyLabAdmin: false,
};
export const labB: Lab = {
  id: LAB_B,
  slug: 'test-lab-b',
  name: 'Test Lab B',
  status: 'active',
  roles: ['lab_technician'],
  roleNames: USUAL_NAMES,
  joinedAt: '2026-01-01T00:00:00.000Z',
  onlyLabAdmin: false,
};

export function withLabs(api: FakeApi, ...labs: Lab[]): FakeApi {
  api.answer(myLabs, { data: labs });
  for (const { id, slug, name, status, roles, roleNames } of labs) {
    const lab = { id, slug, name, status };
    api.answer(myAddons, { data: [] }, `/labs/${id}/me/addons`);
    api.answer(
      labContext,
      {
        lab,
        membershipId: '00000000-0000-4000-8000-0000000000e1',
        roles,
        roleNames,
        permissions: ['profile.self'],
        grantableRoles: [],
        idleMinutes: 15,
        approvalsOff: false,
        lostDoctor: null,
      },
      `/labs/${lab.id}/context`,
    );
  }
  return api;
}

export const loginPath = `${login.method} ${login.path}`;
