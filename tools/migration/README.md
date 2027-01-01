# Legacy migration tooling

Synthetic data only on developer machines (D-45). Real data runs only on the Kenyan rehearsal environment (`security/06-migration-security.md`).

`pnpm migration:synthetic` makes an invented lab, moves it, and prints the reconciliation.

| File               | What                                                                   |
| ------------------ | ---------------------------------------------------------------------- |
| `src/legacy.ts`    | The old rows the tool needs, as types                                  |
| `src/rules.ts`     | One small rule for each thing that changes                             |
| `src/transform.ts` | Old rows to new rows, and the lists for a person to look at (ids only) |
| `src/reconcile.ts` | Before against after: counts, and money for each day. No ids or names  |
| `src/synthetic.ts` | The invented lab, with each known oddity planted once                  |

Not here yet (P2-04): reading the old database, loading into v2, files and their hashes, passwords, bookings, the catalogue. There is no database code here on purpose.
