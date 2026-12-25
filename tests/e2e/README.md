# End to end tests

Playwright, in the Chrome already on the machine, against the production build (P0-13, D-76).

```bash
pnpm prod:build && pnpm prod:up
pnpm test:prod
pnpm e2e
```

`people.ts` makes two new synthetic labs and three synthetic people for each run. The tests never tick "I'm not a robot".
