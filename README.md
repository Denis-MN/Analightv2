# Analight LabFlow v2

Multi-tenant laboratory system (LIMS and billing) for labs in Kenya.

Mac setup: `../docs/architecture/18-claude-code-setup.md`. Phase 0 plan: `../docs/architecture/20-phase-0-plan.md`. Rules for Claude Code: `CLAUDE.md`.

## Run locally

Needs Node 22, pnpm (`corepack enable`) and Docker Desktop. First time: `cp .env.example .env`. Local stack and memory: doc 18 section 7a.

```bash
pnpm install
pnpm lint && pnpm typecheck
pnpm test
pnpm build
```

## Commands and when they arrive

| Command                                                      | What it does                                                        | Arrives in |
| ------------------------------------------------------------ | ------------------------------------------------------------------- | ---------- |
| `pnpm install`                                               | Install everything                                                  | P0-01      |
| `pnpm lint`                                                  | ESLint (with the tenancy rules) and Prettier check                  | P0-01      |
| `pnpm format`                                                | Prettier write                                                      | P0-01      |
| `pnpm typecheck`                                             | TypeScript strict, every package                                    | P0-01      |
| `pnpm test`                                                  | Unit and integration tests                                          | P0-01      |
| `pnpm build`                                                 | Build every package                                                 | P0-01      |
| `pnpm stack:up`                                              | Postgres only                                                       | P0-02      |
| `pnpm stack:up:all`, `stack:down`, `stack:mem`, `stack:wipe` | All local services, stop, memory, delete local data                 | P0-02      |
| `pnpm dev`                                                   | Docker services now. API, worker and web join as they are built     | P0-02      |
| `pnpm db:seed`                                               | Seed guard (refuses non-local databases). Synthetic data from P0-03 | P0-02      |
| `pnpm db:migrate`, `db:reset`                                | Local database migrations                                           | P0-03      |
| `pnpm test:isolation`                                        | Tenant isolation suite                                              | P0-04      |
| `pnpm e2e`                                                   | Playwright end to end tests                                         | P0-12      |

## Layout

```
apps/web        React SPA
apps/api        Fastify API
apps/worker     pg-boss jobs
packages/       contracts, db, domain, pdf, tokens, config
tests/          isolation suite, e2e
tools/migration legacy ETL (rehearsal environment only)
```

## Tenancy lint rules

`packages/config/eslint.config.js` blocks raw database imports outside `packages/db/src/client` and `packages/db/src/tenant` (use `withTenant()`), and blocks `dangerouslySetInnerHTML` and raw HTML writes. `packages/config/test/tenancy-lint-rules.test.ts` proves they fire. Changing either needs a Security handoff.

No real patient data in this repo, ever (D-45).
