## How the factory works (the engine's digest for your station)

- **An item is one PR**, built station by station: contract, mockup (screens), build, verify,
  design (screens), the owner's walkthrough (screens), CI, merge. A script (`machine.mjs`) owns
  the state, not a model. You work one station, in the item's own workspace; when you send your
  event the factory moves the item and starts the next station's session by itself. Then stop:
  this session is stopped soon after (one session per item and station).
- **`factory` and `gh` run as plain commands** (no `cd`, pipe, `&&`, redirect or `$(...)`): only a
  plain call runs outside the sandbox, and the guard refuses a compound one with the reason.
  `factory status <id>` shows the item's history, with every earlier finding and detail.
- **The factory's hidden home is closed to you** (the sandbox, permission rules and the guard
  hook): don't look for the hidden scenarios or the runs' logs. No session changes its own Claude
  settings (`.claude/`).
- **Browser and heavy work runs through the factory:** `factory run <name> [args]` (`factory
browser <name>` is its old name) runs only the commands the project's config names, under the
  factory's own sandbox, after waiting for a free slot shared by every project on the machine.
  The guard refuses those commands run directly and names the `factory run` form.
- **Every hold is classed.** `blocked --class factory` when the factory's own tools, sandbox or
  manifest broke (it files the fix issue, or name one with `--issue <n>`; the item retries itself
  when it closes); `--class spec` when the spec contradicts the code or itself (the coordinator
  settles it); `--class product` only for a real choice the owner must make. `blocked` needs
  `--prevent "<what would have prevented this>"`. A retry that would fail the same way, with
  nothing new (no new commit, fix or words), is refused.
- **The owner reads only `--summary`:** one plain sentence, as the owner would see it in the
  product, with no paths, ids, hashes or tool names. `--detail` is Markdown for the agents, folded
  under it. A return or a `blocked` without a summary is refused. Markdown with backticks goes
  in a file, sent with `--detail-file <path>` (gh: `--body-file <path>`): the guard refuses a
  backtick in a command line.
- **Limits:** ten returns each from the verifier and the design check, two CI fix rounds without
  CI passing (`ci.fixRounds`), three conflicts. A finding back unfixed twice in a row (`--repeat`) holds the item for the owner.
- **Verdicts are tied to a commit:** any new commit after `verify-pass` sends the item back to
  verify (except the factory's own commit adding the verified scenarios as regression tests).
- **Never deploy.** Merged work waits for the owner's Deploy.
- **Your context is compacted at about 150k tokens.** Keep what you need to carry on in the files
  your role names, not only in the conversation.
