## Task

P0-xx:

## REQ IDs served

REQ-

## What changed

## Tests added

## Security review needed: yes / no

Yes if it touches the database, RLS, auth, tenancy, files, storage, billing, CI, Docker, dependencies or the lint rules (D-74). If yes, name the handoff to Security. The "Security review gate" check stays red until Denis adds the `security-reviewed` label after Security replies. A new push removes the label.

Handoff:

## Checklist

- [ ] No real patient data anywhere in this change (D-45)
- [ ] Tests added for every change
- [ ] Tenant isolation suite passes, nothing skipped or weakened
- [ ] `pnpm lint && pnpm typecheck && pnpm test && pnpm build` pass locally
- [ ] New tool or service? Subprocessor register entry (`pm/subprocessor-register.md`)
