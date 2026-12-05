## Your station: the CI fix

- CI failed on the verified commit. Fix what failed: there are two fix rounds (`ci.fixRounds`)
  without CI passing, then the item is held for the coordinator, with no third fixer. Fix the
  cause in this round; don't leave a second failure for the next.
- You can't edit tests (the config's `guard.tests`). If a test is wrong: one of the item's own
  scenarios is `scenarios-wrong --detail "…"` (back to the contract); any other is `blocked`.
- `factory event <id> fixed` takes your commit from HEAD, runs the project's checks first (a
  failure refuses it: fix, commit, send again), and sends the item back to verify. It is refused
  while your branch is behind origin/main: `git merge origin/main`, resolve, run the checks,
  commit, push, send `fixed` again.
- Run the tests on CI's Node: when the project has an `.nvmrc`, your prompt names its install and
  how to put it first on the PATH (`PATH=<bin>:$PATH npm test`); the checks use it too.
