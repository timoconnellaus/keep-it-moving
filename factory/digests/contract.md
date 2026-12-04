## Your station: the contract

- Write the item's scenarios to `<home>/scenarios/<item>/` with `manifest.json`
  (`factory/scenarios.mjs` has its format): each file's `to` in the checkout carries the item's
  id (`factory-<id>`, as `tests/factory-i42.test.ts`), its `commands`, and for a screen item a
  `walkthrough` (`{ command, videos }`) recording every width the config names. `contract-ok` is
  refused otherwise, and a scenario never overwrites a file the build already has.
- Beside it write `interface.md` (required: `contract-ok` is refused while it is missing or empty):
  the operations, routes, components or commands the scenarios call, with their inputs and
  outputs. Its text goes to the builder and the verifier; the scenarios stay hidden. `map.md` (the
  files to change, the pattern to copy, the tests and how to run them) goes to the builder as a
  hint.
- The scenario runner checks out a commit in a clean worktree, sets it up and runs the commands:
  `factory scenarios <id> --sha main` shows they fail on today's main.
- `contract-drift --prevent "…" --detail "…"` when the item no longer holds against main or needs
  examples nobody agreed (a spec hold). Called back after `scenarios-wrong`: fix the scenarios
  where the finding is right, keep to the agreed examples, don't touch the build, and send
  `contract-ok` (straight back to verify); if the finding is wrong, `contract-drift`.
