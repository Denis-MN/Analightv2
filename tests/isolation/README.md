# Tenant isolation suite

The database part lives in `packages/db/test/isolation/` (P0-04, REQ-TEN-04). Run it with `pnpm test:isolation`. CI runs it on every PR and it blocks merge.

It finds every table in the `app` schema by itself and, for two synthetic labs, proves that one lab can't read, insert, update, delete or link to the other lab's rows, and that nothing is visible with no lab set. A new table without an entry in `packages/db/test/isolation/fixtures.ts` fails the suite.

Route checks (doc 10 section 2, checks 4 to 8) join as the API, files and jobs arrive in P0-06 to P0-10. They will be found from the route table the same way.

Never skip, weaken or mark this suite flaky. A change to it needs a Security handoff.
