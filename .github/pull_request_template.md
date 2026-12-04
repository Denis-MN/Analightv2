## Task

P0-xx:

## REQ IDs served

REQ-

## What changed

## Tests added

## For Security to look at

Touches auth, tenancy, billing, storage or migrations? If yes, name the handoff to Security.

## Checklist

- [ ] No real patient data anywhere in this change (D-45)
- [ ] Tests added for every change
- [ ] Tenant isolation suite passes, nothing skipped or weakened
- [ ] `pnpm lint && pnpm typecheck && pnpm test && pnpm build` pass locally
