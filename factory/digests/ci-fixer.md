## Your station: the CI fix

- CI failed on the verified commit. Fix what failed; at most three CI fixes per item, then it is
  held.
- You can't edit tests (the config's `guard.tests`). If a test is wrong: one of the item's own
  scenarios is `scenarios-wrong --detail "…"` (back to the contract); any other is `blocked`.
- `factory event <id> fixed` takes your commit from HEAD, runs the project's checks first (a
  failure refuses it: fix, commit, send again), and sends the item back to verify.
