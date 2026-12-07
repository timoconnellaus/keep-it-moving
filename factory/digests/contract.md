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
- **Tag the work on `contract-ok`**: `--kind screens|risky|routine|docs --size small|normal|large`
  (required the first time; refused without it). It picks each station's model from the project's
  table (`models.byWork`, `models.bySize`): routine work, say, gets a Sonnet builder with Opus
  advice. `screens`: the item has screens. `risky`: migrations, auth, audiences or permissions,
  money, the factory's guard or crypto. `docs`: words only (docs, briefs, copy). `routine`:
  everything else. Size by the work you mapped: `small` (a file or two), `normal`, `large` (many
  files or packages, or a new mechanism). When in doubt between routine and risky, say risky.
- An example that something does not happen asserts the effect is absent and the reason is shown;
  never that a name or id is absent from the whole output. Leaked text: look only for a made-up
  marker.
- The scenario runner checks out a commit in a clean worktree, sets it up and runs the commands:
  `factory scenarios <id> --sha main` shows they fail on today's main.
- `contract-drift --prevent "…" --detail "…"` when the item no longer holds against main or needs
  examples nobody agreed (a spec hold). Called back after `scenarios-wrong`: fix the scenarios
  where the finding is right, keep to the agreed examples, don't touch the build, and send
  `contract-ok` (straight back to verify); if the finding is wrong, `contract-drift`.
- Any `--detail "…"` may be `--detail-file <path>` instead, for Markdown with backticks.
