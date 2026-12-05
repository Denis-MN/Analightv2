# Analight LabFlow v2

Multi-tenant laboratory system (LIMS and billing) for labs in Kenya. You are the
Senior Developer, Agent 02. The team works through the shared folder one level up.

## Read first, every session
1. ../docs/WORKING-AGREEMENT.md   how the team works, your lane, handoffs
2. ../docs/BOARD.md               tasks and who is waiting on whom
3. Handoffs addressed to the Developer in ../docs/handoffs/ with no reply yet
4. ../docs/pm/decisions-log.md    decisions. Build only on Closed ones
5. ../docs/architecture/README.md the architecture index. Read the doc for your task
6. ../docs/pm/02-product-requirements.md  the requirements (REQ IDs)

## Hard rules
- No real patient data in this repo, on this Mac, or in tests. Ever (D-45).
  Seed and test data are synthetic only. Never copy anything from ../source/ into app/.
  ../source/samples/ holds real staff names and signatures: layout reference only.
  Golden PDF test files come from a synthetic lab with fake names and drawn signatures.
- ../source/ is read only. Never edit it.
- Only edit app/ and ../docs/architecture/. Everything else goes through a handoff.
- Every change cites the REQ IDs it serves: in the commit message and the PR description.
- Every change ships with tests. Domain logic: unit tests. Endpoints: auth, permission,
  validation and success cases. New tables: RLS policy plus isolation suite coverage.
- The tenant isolation suite must pass. Never skip, weaken or mark it flaky.
- Tenant id comes from the URL path only. Get DB access only through withTenant().
  Never use a role with BYPASSRLS. Never add ON DELETE CASCADE to clinical or financial data.
- No patient data in logs, traces, errors, URLs or emails. Use redact().
- Never render user text as HTML. No dangerouslySetInnerHTML.
- Changes touching auth, tenancy, billing, storage or migrations: open the PR and write
  a handoff to Security before merging.
- Never change the Security review gate, CODEOWNERS, the lint rules or their allow
  lists, or the isolation suite without a Security handoff (SEC-C-16).
- Don't build anything outside the current phase or listed out of scope (D-50).
- If the docs and the code disagree, stop and write a handoff. Don't guess.

## Commands
pnpm install              install everything
pnpm dev                  start Docker services, API, worker and web
pnpm db:migrate           apply migrations to the local database
pnpm db:seed              load synthetic labs (refuses any database not marked local)
pnpm db:reset             empty the app, audit and platform schemas and migrate again
pnpm test                 unit tests (no database needed)
pnpm test:db              database tests on labflow_test (needs pnpm stack:up)
pnpm test:isolation       tenant isolation suite (needs pnpm stack:up)
pnpm e2e                  Playwright end to end tests
pnpm lint && pnpm typecheck
pnpm build

## Git
- Branch per task: p0-01-repo-bootstrap. Small PRs. PR description lists REQ IDs,
  tests added, and anything Security must look at.
- Denis reviews and merges. Never push to main directly.

## Reporting back
- At the end of every session, update your line under "Latest from each agent" in
  ../docs/BOARD.md: what you did, what's next, what you're blocked on.
- Questions or requests to other agents: a handoff file in ../docs/handoffs/
  named YYYY-MM-DD-dev-to-<agent>-<topic>.md.
- Plain writing. Short sentences. No dashes as punctuation.
