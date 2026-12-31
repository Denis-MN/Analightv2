# Laki Health

Its name in the code is LabFlow v2.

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

| Command                                                      | What it does                                                                                                                                                    | Arrives in   |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| `pnpm install`                                               | Install everything                                                                                                                                              | P0-01        |
| `pnpm lint`                                                  | ESLint (with the tenancy rules) and Prettier check                                                                                                              | P0-01        |
| `pnpm format`                                                | Prettier write                                                                                                                                                  | P0-01        |
| `pnpm typecheck`                                             | TypeScript strict, every package                                                                                                                                | P0-01        |
| `pnpm test`                                                  | Unit tests (no database needed)                                                                                                                                 | P0-01        |
| `pnpm build`                                                 | Build every package                                                                                                                                             | P0-01        |
| `pnpm stack:up`                                              | Postgres only                                                                                                                                                   | P0-02        |
| `pnpm stack:up:all`, `stack:down`, `stack:mem`, `stack:wipe` | All local services, stop, memory, delete local data                                                                                                             | P0-02        |
| `pnpm dev`                                                   | Docker services, API on :3000, picture service on :3100, worker, and web on http://localhost:5173                                                               | P0-02, P0-12 |
| `pnpm dev:built`                                             | API and the built web app with its real security headers. Start `pnpm stack:up:all` first                                                                       | P0-12        |
| `pnpm seed:people`                                           | Test people for the synthetic labs (`admin@`, `technician@`, `nolab@example.test`). Run after `pnpm db:seed`. The password is `SEED_PASSWORD` in `.env.example` | P0-12        |
| `pnpm tokens:sync`                                           | Copies the Designer's tokens from `docs/design/tokens`                                                                                                          | P0-12        |
| `pnpm db:seed`                                               | Two synthetic labs. Refuses any database without the `local` marker                                                                                             | P0-03        |
| `pnpm db:migrate`, `db:reset`                                | Apply migrations. Reset empties every schema but `auth`, adds missing roles and migrates again (`--test` for labflow_test)                                      | P0-03        |
| `pnpm --filter @labflow/api platform:owners`                 | The first two platform owners, once ever. See below                                                                                                             | P1-01        |
| `pnpm test:db`                                               | Resets labflow_test, then migration, schema guard, RLS, `withTenant()` and API database tests. Needs `pnpm stack:up`                                            | P0-03        |
| `pnpm test:isolation`                                        | Tenant isolation suite: every `app` and `audit` table, two labs, blocks merge. Needs `pnpm stack:up`                                                            | P0-04        |
| `pnpm --filter @labflow/api dev`                             | API on http://127.0.0.1:3000. Every non-public route answers 401 until sign in lands (P0-07)                                                                    | P0-06        |
| `pnpm prod:build`                                            | Builds the two production images                                                                                                                                | P0-13        |
| `pnpm prod:up`                                               | Runs them with production settings: web on http://localhost:8080, emails on http://localhost:8026. Makes its own random settings in `.prod/`                    | P0-13        |
| `pnpm prod:down`, `prod:wipe`                                | Stops it. Wipe also deletes its data and settings                                                                                                               | P0-13        |
| `pnpm test:prod`                                             | Checks the images and the running production stack                                                                                                              | P0-13        |
| `pnpm e2e`                                                   | Browser tests against the production stack, with the Chrome on this machine                                                                                     | P0-13        |

## Layout

```
apps/web        React SPA
apps/api        Fastify API
packages/storage Signed calls to S3 storage (P0-10b)
apps/worker     pg-boss jobs. `pnpm --filter @labflow/worker dev` (P0-10a)
packages/       contracts, db, domain, pdf, tokens, config
tests/          isolation suite, e2e
tools/migration legacy ETL (rehearsal environment only)
```

## Tenancy lint rules

`packages/config/eslint.shared.js` blocks raw database drivers outside `packages/db/src/client`, `packages/db/src/tenant` and the db package's tests (use `withTenant()`), including `import()` and `require()`. It blocks `dangerouslySetInnerHTML`, `srcdoc` and other raw HTML sinks, and `eval` in every form. Inline `eslint-disable` comments are switched off. `packages/config/test/tenancy-lint-rules.test.ts` proves they fire. Changing either needs a Security handoff.

No real patient data in this repo, ever (D-45).

## Database rules (P0-03)

- Every tenant table: `tenant_id uuid NOT NULL REFERENCES app.tenants (id)`, `UNIQUE (tenant_id, id)`, composite FKs to other tenant tables, then `SELECT platform.apply_tenant_rls('app.<table>')` in the same migration.
- Migrations are plain SQL in `packages/db/migrations`, forward only. Never edit an applied file; the runner checks its SHA-256.
- The schema guard (`packages/db/src/guard`) checks every rule in CI. If it fails, fix the table, not the guard.

## The first two platform owners (REQ-ACC-20)

One command, run once per environment, as the database owner. Set `OWNER_1_NAME`, `OWNER_1_EMAIL`, `OWNER_2_NAME`, `OWNER_2_EMAIL` and `RUN_BY` (the person at the keyboard). The addresses must be new: never one that has an account.

1. Run it as it is. It checks everything, shows the two people, and changes nothing.
2. Read both addresses out loud. A wrong letter would make a stranger an owner.
3. Run it again with `--confirm`. It works once and can't be undone.

Each owner gets an email that points to the forgotten password page. On the production build, the service is `platform-owners` in `docker-compose.prod.yml`:

```bash
node scripts/prod.mjs compose run --rm platform-owners
```

It is never part of a deploy, and the API and worker don't have the login it needs.
