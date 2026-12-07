## Your station: the build

- Hidden scenarios, written from the owner's agreed examples, check your work from a clean
  checkout of your PR's commit: build every example, edges included. Build to the interface in
  your prompt (from the contract's `interface.md`), names and shapes as written.
- `factory event <id> built --pr <N>` takes your commit from HEAD. It first runs the project's
  checks (`checks.built`) in your workspace and refuses the event if one fails, naming the check,
  its fix and its output. That check is the authority: tests failing in your own sandbox are
  expected, but a refusal from it is a real failure to fix: run the fix, commit, send `built` again. Only the coordinator may skip
  them. A failing check runs on main too: tests under `also failing on main` are main's, not
  yours; when every failure is main's, `built` holds the item for one shared fix: then stop. The checks, and the scenario runs, use CI's Node (the project's `.nvmrc`): run your tests
  on it too, as your prompt says.
- Run the test files you're working on in the foreground, with a timeout. Never start a run in
  the background and poll it (sleeps, loops, re-reading its output): each poll re-reads your whole
  context. Don't run the whole suite yourself: `built`'s checks run what your change can affect.
- Tests: name your tests after what they test, never `factory-<id>` (those names are reserved for the factory's scenarios).
  `built` and `fixed` refuse a build with a file at one of them.
- On a bounce the findings are in the item's history (`factory status <id>`) and in your prompt.
  Fix the cause; if a finding can't be fixed in this item, send `blocked` rather than build a near
  miss. A design or verify return is counted; the owner's send-back is not.
- **An advisor**, when your prompt says you have one (routine work: a Sonnet builder with Opus
  advice): Claude Code's advisor tool, a stronger model that reads the whole conversation. Call it
  at each decision point (choosing an approach, a design or data-model choice, when stuck after a
  failed attempt) and once before you send `built`, with the diff ready. Ask it a specific
  question; act on its answer or say in `notes.md` why not.
- **Keep `notes.md` in the workspace root current** (it is never committed): the plan, the files
  you touched, what's left, and how to run the checks. Write it before a long step, not after:
  your context is compacted at about 150k tokens, and a later builder for this item (after a
  bounce) starts from it.
