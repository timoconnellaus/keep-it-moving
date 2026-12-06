# The factory engine

A software factory: agents build a project's work one PR at a time, the owner says what they want
and answers its gates in kim, and each failure makes the factory better, not just the PR it
happened on. Reliability comes before throughput.

This folder is the engine. It knows nothing about any one project: each project names its
commands, stages, role briefs, models and paths in its own config, `.factory/config.mjs` in its
repository ("A project's config"). Several projects can run on one machine. The engine runs
locally, in Orca, on the owner's Claude subscription, and kim is where the owner sees it
([`docs/factory.md`](../docs/factory.md) is kim's side of the contract).

It is plain Node (22.18 or later: the first Node that runs a project's `.factory/factories.ts` by
stripping its types, with no flag; see "Factories"), with no dependencies, and is not part of the published `kim`
package. Its tests: `npm run test:factory`, which loads [`test-env.mjs`](test-env.mjs) first
(`node --import`): every git the tests spawn reads [`test.gitconfig`](test.gitconfig), CI's git
settings (default branch `master`, no user, `user.useConfigOnly`, no system config, the identity
variables cleared), so a test that leans on this machine's git config fails here as it would on
CI (#236, #276). A `git init` that needs `main` says `-b main`; a commit names its own user, in
the repository's config or with `-c user.name=… -c user.email=…`. One file alone:
`node --import ./factory/test-env.mjs --test factory/<file>.test.mjs`. The engine itself never
loads it: a `factory` command runs git under the machine's own config. A test that needs an item at a station, as a real
item is there (its project, workspace, branch, PR, origin, verdict and hidden scenarios), starts
from `itemAt(station)` in [`test-helpers.mjs`](test-helpers.mjs) and drives it through the real
`factory` command.

The tests run under CI's git settings on every machine (issues #236, #276): `npm run test:factory`
loads [`test-env.mjs`](test-env.mjs) (`node --import ./factory/test-env.mjs`), which points
`GIT_CONFIG_GLOBAL` at [`test.gitconfig`](test.gitconfig) beside it (`init.defaultBranch = master`,
`user.useConfigOnly = true`, and no user), sets `GIT_CONFIG_NOSYSTEM=1`, and removes
`GIT_AUTHOR_NAME`, `GIT_AUTHOR_EMAIL`, `GIT_COMMITTER_NAME`, `GIT_COMMITTER_EMAIL` and `EMAIL`. So,
whatever this machine's `~/.gitconfig` or shell say, a test commit that names no user fails with
"Author identity unknown", as on CI's runner, and `git init` makes `master`. A test that commits
names its own user (`git -c user.name=… -c user.email=…`, or `git config user.*` in its
repository, as `test-helpers.mjs` does), and one that needs `main` says `-b main`. kim's scenario
runs give its engine items the same settings (`scenarios.env`, below). The engine itself never
loads `test-env.mjs` nor sets git's config: outside the tests, git runs with its caller's.

Every engine test shares one fake `gh` and `orca` (issue #238): `fakeTools(dir, answers)` in
[`test-fakes.mjs`](test-fakes.mjs) writes both programs into a new folder under `dir` and returns
`{ bin, calls }`. With `bin` first on the `PATH`, every call the engine makes (feed, start, launch,
event, reconcile, merge) gets a valid empty or default answer: no blocked-by links, each issue open,
labelled `factory` and with five examples, a new git workspace for `orca worktree create`, a PR
whose head and trailer are the workspace's (`FAKES_WORKSPACE`, which `itemAt` sets, or the folder it is asked from). A call they don't know exits 1 with
`fake gh: no answer for <args>` (or `fake orca`), so a new engine call is answered once, there.
`answers` overrides calls by their first words (`{ gh: { "issue view": {…} } }`, `--repo`
ignored, the longest key wins), and `calls()` is the log, `{ tool, args }`, oldest first.
`itemAt` runs its `factory` commands with them (`opts.answers`, `p.fakes.calls()`) and a stand-in
guard in its engine home, so `p.run(p.root, "launch", p.id)` launches a session with no setup.
[`test-fakes.test.mjs`](test-fakes.test.mjs) fails when a test in `factory/` writes its own `gh` or
`orca` program, unless it is an adopted scenario (`factory-<id>`) or on `STUB_ALLOW_LIST`, which
may only shrink; and `contract-ok` is refused while one of the item's scenario files bound for
`factory/….test.mjs` writes one (`engineStubProblem`, `scenarios.mjs`).

## Using it

1. **Install it** from a checkout of this repository, once a project has its config:
   `node factory/factory.mjs install --project <the project's checkout>`. That copies the engine
   to `~/.local/share/factory/bin/` (`$FACTORY_ENGINE_HOME` moves it), puts a `factory` command
   in `~/.local/bin/`, records the project in `projects.json` beside the engine, writes the
   project's launchd agent and the stand-in `claude` ("Sessions in kim"). Run it again for each
   project, and after changing the engine.
2. **Say what you want** to the coordinator, in a sentence or two (the project's
   `roles/coordinator.md`). It interviews you in kim until you agree 5 to 15 examples, then adds
   the item: a GitHub issue, a stage step, or a private brief.
3. **Watch the floor** in kim's Factories (`factory kim` prints its link). It puts what waits for
   you first. There you can drag the stages into the order you want them built, and stop or
   restart the line.
4. **Answer gates in kim** when the floor says so: pick a mockup (or ask for another round), or
   watch a walkthrough and approve it or pin comments to its moments. A held item with neither
   asks you what next (send it back to the builder, try again, drop it). Each decision becomes
   the item's next event.
5. **Keep the heartbeat running:** `factory watch --merge --feed` waits on kim for events: your
   decisions, ranking and line, and GitHub's CI results, merges and pushes to the main branch
   (kim's webhook on the repo). After each batch, and at the latest every 30 minutes, it
   reconciles (reads GitHub for the truth), merges what is ready and starts the next item when
   the line has room, launching each next session. If kim can't be reached it tries again a
   minute later; `factory watch --poll` reconciles every two minutes instead (`--every <s>`). On
   the owner's Mac each project's heartbeat runs as its own launchd agent (its config's
   `launchd.label`, logging to `launchd.log`), so it survives restarts. `factory install` writes
   the agent's plist to `~/Library/LaunchAgents/` and prints the `launchctl` commands that load
   it; it never loads one itself. To stop it, `launchctl bootout gui/$(id -u)/<label>`. To stop
   the line but keep the heartbeat, `factory line stop` (or stop it in kim).

A stage step whose spec now needs a step not yet built goes back to queued, with no hold, before
anything is built for it ("Items", issue #43). A queued item whose issue was closed on GitHub has nothing left to build: `reconcile`, `feed` and
`start` drop it before it starts (history: `#<n> is already closed`), with no workspace, and feed
starts the next queued item instead. When GitHub can't be read the item stays queued, with a line
saying why.

**Taking the `factory` label off an issue** stops its unfinished item before another session
starts (issue #193). `reconcile` reads every unfinished issue item's labels (`gh issue view <n>
--json labels`; private briefs and stage steps have none): one whose label is gone is held where
it is, branch, workspace and PR kept, by the event `off-feed` ("Taken off the feed: nothing runs
until it is put back or dropped.", a `spec` hold), recorded once, and every live session of it is
stopped. Every launch of a station's session reads the label first too (a move such as
`contract-ok` stands, but no session starts on an item taken off). Put the label back and the next
`reconcile` records `on-feed`: the hold ends (a hold the item had before comes back) and the
station's session is launched again in the same workspace; at `ci` it just waits for CI. A queued
item without the label stays queued: `feed` passes over it with a line and starts the next, and
`start` refuses it. An item at `retro` is past its merge, its issue closed then: its labels
aren't read and `off-feed` refuses it, so only its own "retro not recorded" hold can stop it. Drop
a held item as any other (`factory event <id> drop`). A gh call that
fails is "can't tell": nothing is recorded and no session starts on that pass; a launch it stopped
is made by the next `reconcile`. Neither `off-feed` nor `on-feed` is a trouble (no retro) or a
return.

An item that merges with trouble waits at Retro first ("Retros"), and its workspace stays until
the retro is recorded. When an item is done (or deployable) or dropped, the factory removes its Orca workspace and branch, and its
hidden scenarios (merged, they are regression tests in the repo). Its brief, walkthroughs and
session transcripts stay for the retro. In a project with a deploy (its config's `deploy`), a
merged item then waits at Deployable for the owner's Deploy ("Deploys").

**Issues close at the merge.** When an item that came from an issue merges, the heartbeat's
reconcile closes that issue with the comment `Built by #<pr> (factory item <id>).` (`gh issue
close --comment`), unless it is already closed (a `Closes #n` in the PR, say), when it adds no
comment. A PR whose body has a line `Part of #n` built only part of its issue: the issue stays
open and the item's history says `issue #n left open: part of it`. `built` and `fixed` on an issue
item are refused, nothing saved, while its PR's body has neither a line `Closes #<issue>` nor
`Part of #<issue>` (`closesProblem` in `pr-check.mjs`, #282): the refusal says to edit the body
with `gh pr edit <pr> --body-file <file>` and send the event again. Stage steps and briefs aren't
checked. A close that fails (no
network) never undoes the merge: it stays pending on the item (`issueClose`) and every later
reconcile retries it, done and deployable items too, until it is made. Stage steps and briefs
have no issue to close.

Everything else happens on its own: each station's session starts when the item reaches it, in
the item's Orca workspace. `factory merge <id>` merges once the verdict and green CI are for the
same commit.

### The engine stays on main's

`factory install` records what it installed in `engine.json` in the engine's home: the commit
of the checkout it ran from (`commit`) and that commit's `factory/` tree (`tree`, `git rev-parse
<commit>:factory`). Each `reconcile`, before it moves anything, fetches `origin/<mainBranch>`
and, for a project whose main has a `factory/` folder (`engine-fresh.mjs`, issues #98, #299):

- main's `factory/` tree is the installed one (main moved, but not its engine), or the installed
  commit has main's in its history (installed by hand at main's commit or past it): nothing runs,
  and a line the engine's failure stopped runs again;
- it differs: the beat starts **the engine check** in the background (`factory engine --check`, in
  its own process group, recorded in `engine-check.json` in the state folder) and goes on with its
  other steps. The check works in its own checkout of main (`engine-main/` in the state folder):
  - **main's CI passed at that commit** (`gh run list --commit <sha> --event push`, the config's
    `ci.workflow` when it names one; each workflow's latest attempt): the engine is installed from
    there without running the tests here (`factory/factory.mjs install --project <checkout>
--no-agent`: a changed launchd agent still needs the owner's `factory install`), printing
    `reinstalled the engine from origin/main (<sha>)`; a line the engine's failure had stopped
    runs again;
  - **CI still running** (or, with `ci.workflow`, no run yet on a commit under 15 minutes old):
    `waiting on CI for <sha>`; the installed engine stays, the line runs and sessions start on it.
    The next beat asks again;
  - **CI failed:** nothing is installed and the line stops (`stopped: the engine on main fails its
tests (<sha>): its CI failed: <jobs> (<run url>) …`, kim's line banner);
  - **CI can't say** (gh fails, no run, a cancelled run): the project's `commands.install`, then
    `npm run test:factory` with `CI=1`, there. A failing test file is run again alone, once, as a
    check before built is ("Checks before built"): passing alone, it is flaky and fails nothing.
    Passing, the engine is installed as above; failing, the line stops naming the tests. An
    engine installed after a file passed alone is noted in the change log as `flaky`.

  While a check runs, each beat says so and starts no other; sessions still start, but no item
  counts as having lost its session until the check ends (the no-session table's
  `engine-behind`). One running over 30 minutes is
  stopped, with its tests, and tried again at the next beat, once; a second that runs over stops
  the line. The same commit isn't checked again after it failed; the next commit on main is, and
  `factory engine --retest` checks this one again now (after a flaky failure, or CI run again),
  logged in the change log.

While main's engine has failed its check and the installed engine's tree isn't main's, no command
starts a session: `feed` (even with the line run again), `start`, `launch`, `event`'s launch of the
next station and reconcile's own launches each print `starts no session: the installed engine
(<sha>) is behind origin/main (<sha>): <why>`, and the item stays where it is (a queued item stays
queued, with no workspace), and no item is held for having no session. A later commit on main
keeps the sessions barred until its own check passes. An event still moves its item; its session,
and any other refused launch, starts at the beat that finds the engine up to date. `factory status`
(and `factory engine`) shows `engine: installed from <sha>, up to date with origin/main` (or
`behind origin/main (<sha>)`, with why, or `past origin/main` when installed by hand). A project
whose main has no `factory/` folder is none of this.

## Projects

A project is a repository with a `.factory/config.mjs`. The `factory` command works for one
project at a time:

- **`--project <dir>`** (or `$FACTORY_PROJECT`) names it: the checkout to read its config and
  role briefs from (its stages come from the main branch, "Stages").
- **Otherwise the working folder decides.** In any checkout or worktree of an installed project's
  repository, it is that project, read from the checkout it was installed from (so an item's
  workspace, branched from an older main, still gets today's rules). In another repository with
  a config, it is that one. Outside any, it is the one installed project, if there is only one.

Each project has its own state, hidden home, launchd agent and factory in kim. The engine, the
`factory` command, the stand-in `claude`, the slot pools and the sessions cap are the machine's,
shared by every project ("Slots and sessions").

Where things are:

| What                      | Where                                                                      |                                                                                                                                                                                       |
| ------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| the project's state       | `paths.state` (default `~/.local/share/<name>-factory`; `$FACTORY_SHARED`) | `state.json`, the walkthroughs, the gates' files, the last snapshot sent to kim (`kim/`), the worktree the stages are read from (`main/`). Open, so `factory` loads inside a sandbox. |
| the project's hidden home | `paths.home` (default `~/.<name>-factory`; `$FACTORY_HOME`)                | the hidden scenarios, private briefs and scenario runs. Closed to every session but the contract.                                                                                     |
| the engine                | `~/.local/share/factory` (`$FACTORY_ENGINE_HOME`)                          | `bin/` (the installed engine), `shim/claude`, `projects.json`, `settings.json`, each pool's slots (`browser-slots/`, `heavy-slots/`)                                                  |
| the command               | `~/.local/bin/factory` (`$FACTORY_COMMAND`)                                | runs the installed engine                                                                                                                                                             |
| the agents                | `~/Library/LaunchAgents/<label>.plist` (`$FACTORY_LAUNCH_AGENTS`)          | one per project                                                                                                                                                                       |

## A project's config

`.factory/config.mjs` exports the config as its default. It is a module, so it can import the
project's own code (Composable OS reads its stages with its `scripts/stage-status.mjs`).
`factory config` prints it as the engine reads it, with the defaults filled in. A config the
engine can't use is refused with every problem named by its setting (`project.mjs`, `validate`).

```js
export default {
  name: "my-app", // required: lower case, digits and -
  repo: "me/my-app", // required: the GitHub repository
  mainBranch: "main",

  paths: { state: "~/.local/share/my-app-factory", home: "~/.my-app-factory" },
  launchd: {
    label: "dev.factory.my-app",
    log: "~/Library/Logs/my-app-factory/watch.log",
  },
  kim: { factory: "<id>" }, // the factory in kim (`factory kim --init` prints it)

  docs: { readme: "docs/factory.md", roles: ".factory/roles" }, // the project's own rules
  models: { roles: { builder: "opus", design: "fable" } }, // and `ids`, the model ids

  commands: {
    install: "npm ci",
    test: "npm test",
    lint: "npm run lint",
    format: "npx prettier --write",
  },
  scenarios: { setup: "npm ci", listTests: null, env: null },
  run: {
    e2e: { run: ["npx", "playwright", "test"], slot: "browser" },
    test: { run: ["npm", "run", "test:integration"], slot: "heavy" },
    docs: { run: ["npm", "run", "docs"] },
  },
  ports: { env: "E2E_PORT", browser: 5200, scenarios: 5300 },

  stages: {
    read: (root) => readStages(root),
    where: "docs/stages/",
    next: "npm run stages -- --next",
  },
  screens: {
    widths: { desktop: 1280, phone: 390 },
    words: /\b(screen|page)\b/i,
    checks: null,
  },
  guard: { tests: null },
  ci: { workflow: "ci.yml" },
  deploy: { run: "npm ci && npm run deploy" },
  checks: {
    built: [
      { run: "npm run api -- --check", fix: "npm run api" },
      {
        run: "npm test",
        slot: "heavy",
        paths: /^(src|tests)\/|^package\.json$/,
      },
    ],
  },
};
```

| Setting                                        | What it is                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Default                                                                                        |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| `name`, `repo`                                 | the project's id (in default paths and labels) and its GitHub repository; every `gh` call names it                                                                                                                                                                                                                                                                                                                                                                                                                                         | required                                                                                       |
| `mainBranch`                                   | the branch items are cut from and merged to                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | `main`                                                                                         |
| `paths.state`, `paths.home`                    | the state folder and the hidden home: absolute or `~/`, outside the repository, and no other project's                                                                                                                                                                                                                                                                                                                                                                                                                                     | see "Projects"                                                                                 |
| `launchd.label`, `launchd.log`, `launchd.path` | the heartbeat's launchd agent, its log, and the PATH it runs with (else the PATH `install` ran with)                                                                                                                                                                                                                                                                                                                                                                                                                                       | `dev.factory.<name>`                                                                           |
| `kim.factory`                                  | the project's factory in kim. A state naming another is refused.                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | the state's                                                                                    |
| `docs.readme`                                  | the project's own factory rules, which every session reads first (the engine's own reach it as its role's digest, "Sessions")                                                                                                                                                                                                                                                                                                                                                                                                              | none                                                                                           |
| `docs.roles`                                   | the folder of role briefs ("Roles")                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | `.factory/roles`                                                                               |
| `models.ids`, `models.roles`                   | the model ids by name, and each role's model (`contract`, `designer`, `builder`, `design`, `ci-fixer`, `retro`). The builder's is a default: an item can name its own (`--builder`). The verifier is the other of `opus` and `fable` from the builder, unless `models.roles.verifier` names one. `judge` is the verifier's short session on a failed scenario run, and `reverify` its session on a CI fix after a reviewed build ("Verify").                                                                                               | opus, fable for design and the designer, sonnet for CI fixes and the re-verify; the judge opus |
| `commands`                                     | the project's commands by name, shown in every session's prompt. The engine runs two: `install` (to set up a scenario run's checkout, unless `scenarios.setup`) and `format` (with files after it, on the stored scenarios at `contract-ok` and on the scenarios' commit, where failing holds the item; it must leave them passing the project's `lint`, so a fixer such as `biome check --write`, not a formatter alone that leaves imports unsorted).                                                                                    | none                                                                                           |
| `scenarios.setup`                              | sets up the clean checkout a scenario run uses                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | `commands.install`                                                                             |
| `scenarios.listTests`                          | `{ script, pattern }`: scenario files matching `pattern` are added to the `node --test` list in package.json's `script`, for a project whose script tests run only when listed                                                                                                                                                                                                                                                                                                                                                             | none                                                                                           |
| `scenarios.env`                                | `{ NAME: value }`: the environment of every command of a scenario run (setup, the manifest's commands, the typecheck, the walkthrough), over the engine's own. A string sets the variable, `null` removes it, and `{ path }` sets it to that relative path in the run's checkout, made absolute. kim sets `GIT_CONFIG_GLOBAL: { path: "factory/test.gitconfig" }`, `GIT_CONFIG_NOSYSTEM: "1"` and the five identity variables to `null`, so a hidden engine scenario runs under the settings `npm run test:factory` gives                  | none                                                                                           |
| `run`                                          | what `factory run <name>` may run: `{ run: [command, ...args], slot }`. A command with a `slot` waits for one in that pool ("Slots and sessions"), in a session and in a scenario run, and the guard refuses running it directly in an item's workspace. `browser` is the old name: there `{ run, chromium }`, where `chromium` (true unless false) means `slot: "browser"`.                                                                                                                                                               | none                                                                                           |
| `ports`                                        | the variable the project's e2e reads its port from, and where the browser slots' ports (`browser` + slot) and scenario runs' ports (`scenarios` + 0 to 599) start                                                                                                                                                                                                                                                                                                                                                                          | none                                                                                           |
| `stages`                                       | the project's stages ("Stages"); none, and items are issues and briefs only                                                                                                                                                                                                                                                                                                                                                                                                                                                                | none                                                                                           |
| `screens.widths`                               | the widths a walkthrough is recorded at, each an e2e project's name (`--project=<name>`)                                                                                                                                                                                                                                                                                                                                                                                                                                                   | desktop 1280, phone 390                                                                        |
| `screens.words`                                | the words that make a stage step a screen step                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | screen, block, page, mockup...                                                                 |
| `screens.checks`                               | `{ files, note }`: the project's screen checks, which only a factory item may change                                                                                                                                                                                                                                                                                                                                                                                                                                                       | none                                                                                           |
| `guard.tests`                                  | which files are tests, which the CI fixer may not edit                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `.test.`, `.spec.`, `e2e/`, `test/`...                                                         |
| `ci.workflow`                                  | the workflow whose runs on the main branch are its health                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | every workflow                                                                                 |
| `deploy.run`                                   | the shell command that deploys the project, run from a clean checkout of the main branch when the owner presses Deploy ("Deploys"). Set, a merged item waits at Deployable until a deploy succeeds; with no `deploy`, merging is done.                                                                                                                                                                                                                                                                                                     | none                                                                                           |
| `checks.built`                                 | `[{ run, fix, slot, paths }]`: shell commands the engine runs in the item's workspace, in order, before it accepts `built` or `fixed` ("Checks before built"). `slot` names the machine pool a check takes a slot in while it runs; `paths`, a regular expression of the files it covers, makes it run only when the branch changes one. A check with neither runs every time, at once.                                                                                                                                                    | none                                                                                           |
| `models.byWork`, `models.bySize`               | the model for each station by the item's work, as the contract tags it at `contract-ok` (`--kind screens\|risky\|routine\|docs`, `--size small\|normal\|large`): `byWork` by kind, `{ routine: { builder: "opus", small: { builder: "sonnet", advisor: "opus" } } }` (a row per size inside a kind wins over the kind's own), then `bySize`, which may only raise a model (`{ large: { builder: "opus" } }`). Stations: `designer`, `design`, `builder`, `advisor` (the builder's), `verifier`, `judge`, `reverify`, `ci-fixer` ("Models") | none: every station on `models.roles`                                                          |
| `models.effort`                                | each role's reasoning effort (`low` to `max`), passed to `orca agent launch --effort`; `null` leaves a role at Orca's default                                                                                                                                                                                                                                                                                                                                                                                                              | `ci-fixer`, `retro` and `reverify` low, the rest Orca's default (medium)                       |
| `sessions.skills`                              | the project's own skills (its `.claude/skills`) a factory session may see; no other skill is ever listed ("Sessions")                                                                                                                                                                                                                                                                                                                                                                                                                      | all of the project's                                                                           |
| `sessions.codeMode`                            | Claude Code's experimental code mode for factory sessions: each tool its REPL calls reaches the guard and the permissions as that tool, so the guard holds (measured 2026-12-04)                                                                                                                                                                                                                                                                                                                                                           | false                                                                                          |
| `sessions.tools`                               | a role's own tool set, by role name (`verifier`, `builder`, `retro`, ...): its sessions are offered only those Claude Code tools (`--tools`, none of them disallowed), e.g. `{ verifier: ["Bash", "Read", "Grep", "Glob"] }`; a role without an entry gets Claude Code's default set ("Sessions", issue #166)                                                                                                                                                                                                                              | none: every role the default set                                                               |
| `sessions.resumeTrial`                         | the resume trial: an even-numbered item's first rebuild starts fresh even when it could resume, to compare the two in the measures ("Sessions")                                                                                                                                                                                                                                                                                                                                                                                            | true                                                                                           |
| `ci.fixRounds`                                 | how many CI fix rounds an item gets without CI passing before it is held for the coordinator as a factory problem ("Stations")                                                                                                                                                                                                                                                                                                                                                                                                             | 2                                                                                              |
| `budget.item`                                  | what one item's sessions may cost, in list dollars, before the item is held for the coordinator ("Budget")                                                                                                                                                                                                                                                                                                                                                                                                                                 | 30                                                                                             |
| `plan.factor`                                  | what the account pays per list dollar on its plan: the measures' token costs are list dollars × this ("Measures")                                                                                                                                                                                                                                                                                                                                                                                                                          | 0.045                                                                                          |

### Stages

A project with stages (agreed specs, built one step at a time) gives the engine a function,
`stages.read(root)`, that returns them from the checkout at `root`, in this shape:

```js
[
  {
    stage: 91,
    name: "Trades",
    file: "docs/stages/91-trades.md",
    built: 2,
    total: 5,
    inProgress: 1,
    next: [{ id: "3", text: "The job sheet…" }], // the steps ready to build
    steps: [
      {
        id: "3",
        text: "…",
        state: "not built", // built, in progress, not built, superseded…
        needs: [{ stage: 89, step: "2", raw: "89.2" }],
      },
    ],
    summary: "…", // optional: what the stage is for, in Markdown
  },
];
```

kim's page for a stage (`/f/<factory>/stages/<stage>`) shows its summary, its steps and its spec.
The summary is `summary` when `stages.read` gives one; otherwise it is the text under the spec's
first `## Goal` heading, up to the next `## ` heading; with neither there is none. Over 2,000
characters it is cut at the last paragraph break before that, with "…". The spec itself (the
`file`, read from the same worktree) goes to kim as a file when it is 1 MB or less, and the page
links to it on GitHub (`https://github.com/<repo>/blob/<mainBranch>/<file>`).

The engine reads them from the main branch as GitHub has it, never from the installed checkout's
working tree, which may be on any branch or behind (`stages.mjs`, issue #73). Each command that
reads them (`queue`, `add`, `next`, `feed`, `status`, the push to kim) first runs
`git fetch origin <mainBranch>` in the installed checkout, then moves a detached worktree the
engine owns, `main/` in the project's state folder, to `origin/<mainBranch>` (discarding anything
changed in it), and passes that worktree to `stages.read` as `root`. The owner's checkout is
never moved. If the fetch (or the read) fails, there are no stages for that command: no stage
step is listed, added or started, the error goes to stderr, and the next command tries again. A
stale read is never the fallback.

Without stages, items come from GitHub issues and private briefs only.

### Roles

The project's role briefs are Markdown files in `docs.roles`, one per role, and go into each
session's prompt after the engine's own lines (what the item is, where to read the rules, the
project's commands, why it was called, and the role's digest of this README, "Sessions"):
`contract.md`, `designer.md`, `builder.md`,
`verifier.md`, `design.md`, `ci-fixer.md`, `retro.md`, `repair.md` (the repair of a factory
hold, "Holds"), and `coordinator.md` for the bot. Each
tells its role how to do its station in this project, and ends with the event the station sends
(the table under "Stations"). A missing brief leaves only the engine's lines.

## Two loops

1. **Production:** request → intake → item contract → build → verify → merge.
2. **Improvement:** every rework event → root cause → the strongest fix that works → replayed
   against the failure.

## Items

An item is one PR. It is either:

- a ready stage step (one whose stage the owner has already agreed),
- a GitHub issue labelled `factory`: a bug (also labelled `bug`) or a small change. `screens`
  marks one that changes a screen (it gets the design check and a walkthrough), and
  `mockup-agreed` a small screen fix that needs no mockup round. A `factory-fix` issue is a fix
  to the factory itself.
- a private brief (`factory add brief <id>`), for work that shouldn't be described on GitHub
  before it ships, such as a security fix. The brief stays in the project's hidden home and goes
  into each session's prompt.

The item's kind (`bug`, `change` or `factory`) comes from those labels, and `add issue` says
which it chose (`added i280 as change`). A wrong one is corrected by the coordinator with
`factory kind <id> bug|change|factory [--detail <why>]` (refused from an item's workspace): the
item keeps its station, workspace and holds, the change goes in its history (`kind change →
factory (coordinator)`) and in the change log, and its next session's prompt names the new kind.
A held item carries on as usual on `event <id> resolve`.

Nothing becomes an item until the owner has agreed its examples. Every item gets its own Orca
workspace, and each role runs as a session tab in it, taking turns.

**Order** (`factory next`, `factory queue`): bugs first, then factory fixes from a retro, then
items the owner marks urgent, then stages in the owner's ranking (dragged into order in kim, or
`factory rank 91 29 …`), then step number. Items that tie on all that and came from issues go
oldest issue (lowest number) first, whatever order GitHub lists them in, so a filed factory fix
is never passed over by newer ones, unless one frees more issues waiting on it (below, "An issue
waits on the issues blocking it"); a tied private brief keeps its place among them. The factory works `parallel` items at once
(`factory parallel 10`, or the owner's "At a time" on kim's floor, which reaches the engine as
`parallel.changed` and is applied the same way: the latest in a batch, then the same wake's feed
fills the line up to it; lowered, nothing running is stopped and nothing new starts until fewer
run than the number), and every project on the machine together at most `sessions` (`factory
sessions 20`): see "Slots and sessions". Two rules shape the ranking (`plan.mjs`, agreed
2026-12-03):

- **A started stage is finished first.** A ranked stage with built steps or items goes before
  every ranked stage not yet started.
- **What a stage waits on is pulled forward.** When a not-built step of a ranked stage needs a
  step of a lower-ranked stage (directly, or through steps in between), that step takes the
  waiting stage's rank and goes before its steps. Nothing is pulled through a step that waits on
  something outside the specs (the owner's agreement, a client): it can't be built anyway.

**Feeding the line** (`factory feed`, or `watch --feed`): when there is room (under the project's
`parallel` and the machine's `sessions`), the factory starts
the next queued item, or else adds and starts the next of the open `factory` issues and the ready
steps of ranked stages (and the steps pulled for them). Screen steps wait until screens are
proved on small fixes: `factory screens proved` lets them in. An engine issue whose title overlaps
an unfinished item's is held, with a line saying so (below, beside `factory add issue`'s check).

**An issue can wait on a stage step** (`plan.mjs`, `parseNeeds`). A `factory` issue split from a
step, or built on one, says what it needs with a line in its body in the specs' grammar:
`Needs: stage 89 step 5` (several comma-separated: `Needs: stage 89 step 5, stage 78 step 2`,
or `89.5, 78.2`; `step 5 of stage 89`; a whole stage, `stage 89`, is every step of it not yet
built or superseded). A line starting `Depends on stage 89 step 5` counts too, and a `Needs:`
with nothing after it reads the list on the lines below it; the grammar quoted mid-sentence
doesn't. A `Needs:` line that names a stage or step but can't be read (`Needs: step 5`) holds the
issue rather than letting it through. Until every step it names is `built` in `stages.read` (on
the main branch, fetched), the issue waits:

- `feed`, `next` and `start` skip it, queued or not; feed says what each waits on whatever it
  starts, and next and start when they have nothing else;
- `factory status`, `factory queue` and kim show it as "waits on 89.5" instead of queued (status
  lists the open issues not yet added too);
- the steps it waits on are pulled forward for it ("pulled forward for issue #720"), before
  every ranked stage, as issues go before stage steps, in feed, next, status, queue and kim's
  stage order alike;
- once they are built, the next feed takes it, with nobody dropping and re-adding it.

`factory add issue` refuses an issue whose `Needs:` line names a step no spec has, or can't be
read. When the stages weren't read (the fetch of the main branch failed, "Stages"), a need is
never called one no spec has: the issue "waits on 89.5, not checked: the stages weren't read",
isn't fed or started, and `add issue` refuses it, saying the stages couldn't be read and to try
again. The needs are read from the issue's body when it is added, and again at each feed, queue
and start, so an edited line counts. Feed and queue keep the open issues' needs in the state
(`issueNeeds`), so next, status and kim's floor plan from them without asking GitHub; `feed
--no-gh` asks GitHub nothing. They keep every open factory issue too (`openIssues`): the
snapshot's `backlog` is the ones not yet items (at any station), in feed's order (bugs, factory
fixes, then the rest, each in GitHub's order), with what each waits on, for kim's Backlog page.

**An issue has 5 to 15 examples** (`plan.mjs`, `parseExamples` and `examplesProblem`; issue
#47). An example is a list item (`- `, `* `, `+ `, `1. `, `1) `) or a heading (`#` to `######`)
whose text, after its bullet or number and any `**`, begins with "Given"; its text runs on over
continuation lines to the next list item, heading or blank line, and it is well formed when it
has the words "when" and "then" after its "Given": `1. Given a party of 3, when they open the
invoice, then it shows 3 lines.` Other list items and headings (a fix's numbered steps, a "Done
when") aren't counted, nor is anything in a fenced code block. An example's number is its place
among the body's examples. `factory add issue` refuses any issue (any labels, any `--kind`),
adding nothing, with fewer than 5 examples ("issue 34 has 0 examples; 5 to 15 are needed, …:
agree them with the owner at intake"), more than 15 ("too many for one item: split it into items
of 5 to 15"), or one that isn't well formed ("issue 34's example 3 has no "when""). `start` reads
the issue again and refuses a queued issue item the same way, so it stays queued with no
workspace, and isn't started when the issue can't be read; an issue edited to pass starts. (`start
--no-gh`, from `feed --no-gh`, doesn't read it.) A private brief is never checked.

**A stage step waits on what its spec needs now** (issue #43). A step's spec can gain a need
after it became an item (the stage's page is edited on main). A queued stage-step item whose
step needs a step not yet `built` waits as an issue with a `Needs:` line does: status, next and
`factory queue` show "waits on 39.4", feed and start skip it, saying so, and once the step is
built the next feed starts it. `reconcile` sends one at the contract with no PR (held or not)
back to queued, with no hold (event `spec-waits`, its history saying "waits on 39.4"), so it
asks the owner nothing and takes no place on the line, and closes its decision gate if one is
open. A step past the contract, or with a PR, is left where it is, and when the stages weren't
read reconcile moves none.

An item added from a stage step (by `add` or `feed`) keeps the step's spec as it was then
(`spec`: its words and needs). A dropped step comes back: `factory add 39.6` adds it afresh when
it is ready (refused, as any step, when it isn't), and `feed` takes it as a candidate again once
its spec has changed since it was added and it is ready in a ranked stage; one whose spec is the
same (or was never recorded) stays dropped. Either way the new item keeps the old one's whole
record under `previous`. Any other item already there is refused (`s39-6 is already an item`).

`factory add issue` also refuses an engine item (`--kind factory`, or the `factory-fix` label
with no `--kind`) whose title shares a word with the title of an unfinished item that came from an
issue (`queued` through `merge`; not `deployable`, `done` or `dropped`), unless its body names that
item's issue as `#N`: work another item is already doing. Words of four letters or more count,
lower-cased and split on anything not a letter, a plural matching its singular, leaving out
factory, item, session, issue, main, station, when, only, with, that, from and into. It says, on
one line: `overlaps i49 (#49, at verify): shares "slot". Check each example against that item and
origin/main, drop what it covers, then name #49 in the body.` It catches only overlaps that show
in titles.

`feed` applies the same rule before it adds an engine issue (the `factory-fix` label, without
`bug`) that isn't an item yet (issue #187): an overlapping one isn't added, dropped or closed,
`feed` (and `--dry-run`) says one line for it, `i71 overlaps i70 (#70, at build): shares "need".
Name #70 in the body, or close #71`, and goes on to the next candidate. It is fed once its body
names that issue or the other item is finished (a dropped item counts as finished, so close an
issue that is being built by hand). `factory queue` gives such an issue's line the same reason,
`(i71 overlaps i70 (#70, at build): shares "need")`. Items already queued (through `add`) are
started unchecked.

**A screens issue says where its data is** (`plan.mjs`, `parseData` and `dataProblem`; issue
#136). An issue labelled `screens` has a `## Data` section (to the next `## ` heading): one list
item per piece of data its page shows, each ending either `on main: <repo path>` (bare or in
backticks) or `Needs: #<n>`, the issue that will record it:
`- station time — on main: factory/measures.mjs`, `- tokens by kind: Needs: #133`. Check main
before writing `on main:`. `factory add issue` refuses it, adding nothing, when the section is
missing or has no list items, a line ends in neither, an `on main:` path isn't a file on
`origin/<mainBranch>` (fetched, as the stages are read: never the installed checkout's working
tree), or a `Needs: #<n>` names no issue or the issue itself; it names every bad line and says to
file the work that records the data as its own item first. `start` reads the issue again and
refuses a queued screens item the same way, so it stays queued. A Data line's `Needs: #<n>` is
only checked, not waited on, and is never read as a stage `Needs:` line (those start the line):
what makes an issue wait on another is GitHub's blocked-by link (below).
The check proves every piece of data was accounted for and the named file exists, not that the
file records that value: the contract still catches a wrong claim.

**An issue waits on the issues blocking it** (`blockers.mjs`; issue #70). Which issue is built
before which is GitHub's own issue dependencies ("blocked by", set on the issue's page or by the
contract), never words in a body. An open `factory` issue with an open blocker waits:

- `feed` reads every open `factory` issue's blockers in one query each beat and feeds none that
  waits, queued or not; once its blockers close, the next feed takes it, with nobody re-adding it.
  A blocker counts as closed once an item built from it is merged (`deployable` or `done`), so the
  line never waits on an issue that closes late.
- `factory add issue` reads its blockers and refuses it while one is open, naming them ("issue 23
  waits on #16, #22 (blocked by on GitHub): feed adds it once they close"); `--force` adds it to
  wait queued. `start` refuses a queued issue item that waits the same way; `--force` starts it.
- `factory queue` lists the issues that can go first, then a `waiting:` section ("#23 … (waits on
  #16, #22)"); `status` and kim show the same ("waits on #16"), and the kim snapshot carries
  `waiting`: each waiting issue, its item if it has one, and its blockers.
- **Order among the issues that can go:** after the order's own keys (bugs, factory fixes,
  urgent, the owner's stage ranking), the issue that frees the most waiting issues goes first,
  counted through chains (#10 blocking #11, which blocks #12, frees 2); queue says "(frees 2
  waiting)". Then oldest issue first, as before. Stage steps are ordered as they were.
- **A cycle** (#5 blocked by #6, #6 by #5) is reported by `queue` and `feed`, and neither side is
  fed until a link is removed.
- When the links can't be read, feed feeds no issue that beat, saying why (stage steps and
  briefs still go), and `add issue` refuses, saying the links couldn't be read (`--force` adds it
  unchecked). Feed keeps the last read in the state (`issueBlocks`), so next, start, status and
  kim plan from it without asking GitHub.

**The contract can send an item back to wait on an issue** (`needs-issue`). When the contract
finds the item can't be specified until other work is built, it files that work if it isn't an
issue yet (`gh issue create`) and sends `factory event <id> needs-issue <n> [--detail <why>]`.
The engine links the item's issue as blocked by #n on GitHub (refusing the event, changing
nothing, when the link can't be made or #n is closed) and moves the item back to `queued`, with
no hold and no retro: its workspace is cleaned up as a drop's is, it keeps its label and isn't
dropped, and feed starts it afresh once #n closes. Only at the contract with no PR, and only for
an item from an issue.

**A dropped issue comes back by hand.** Feed never re-adds a dropped issue. `factory add issue
<n>` on an issue whose only item is dropped makes a fresh item, the old one's record kept under
`previous`, as for a dropped step.

## Stations

`machine.mjs` is the state machine. A script owns the state, not a model.

| Station     | Who                                                                                                                                                                                                                      | Ends with                                                                                                |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| intake      | the coordinator (Opus), with the owner                                                                                                                                                                                   | 5 to 15 examples the owner agrees, plus a mockup for screens; then an issue or a stage                   |
| contract    | `roles/contract.md`: writes the hidden scenarios, `interface.md` (the interface they assume) and `map.md`                                                                                                                | `contract-ok`, or `contract-drift`, which holds the item for the owner                                   |
| mockup      | screens without a mockup agreed at intake: the designer (`roles/designer.md`) writes a brief from the job, draws 2 or 3 real options, has a critic on another model score them against the project's rubric, and revises | `mockup-ready`, which holds the item for the owner: `mockup-approve`, or `mockup-change` (design rework) |
| build       | the builder (`roles/builder.md`)                                                                                                                                                                                         | `built --pr N --sha S`                                                                                   |
| verify      | the scenario runner (the engine runs it first) plus the verifier (the other model; `roles/verifier.md`), or a short judge on a fail                                                                                      | `verify-pass --sha S` (needs a passing scenario run at S), `verify-fail`, or `scenarios-wrong`           |
| design      | the design check (`roles/design.md`), screens only                                                                                                                                                                       | `design-pass` or `design-fail`                                                                           |
| walkthrough | the owner watches the recorded walkthrough                                                                                                                                                                               | `walkthrough-approve`, or `walkthrough-comment` (counts as rework)                                       |
| ci          | the merge queue: GitHub Actions on the front only, brought up to main; `factory reconcile` reads it ("The merge queue")                                                                                                  | `ci-passed` on the verified commit, or `ci-failed` (`failed against main at <sha>`)                      |
| ci-fix      | `roles/ci-fixer.md`                                                                                                                                                                                                      | `fixed --sha S`, which goes back to verify, `scenarios-wrong`, or `main-red` (waits, no hold)            |
| merge       | `factory merge`                                                                                                                                                                                                          | merged through the merge queue: to retro with trouble, else done (or deployable)                         |
| retro       | the retro (`roles/retro.md`), only for an item merged with trouble ("Retros")                                                                                                                                            | `factory retro <id> --cause <class> ...` (`retro-recorded`): done, or deployable                         |
| deployable  | the owner's Deploy, with a `deploy` in the config only (else a merge is done)                                                                                                                                            | `deployed`, when a deploy with it in succeeds                                                            |

**Limits:** ten returns from the verifier and ten from the design check (each its own count), and
two CI fix rounds without CI passing (`ci.fixRounds`; the owner, 2026-12-04): a third failure
holds the item for the coordinator as a factory problem ("stuck: CI failed after 2 fix rounds"),
with no third fixer. CI passing starts the count again, and resolving the hold allows another
set of rounds. What can't be fixed stops sooner: a check marks a finding still there from its
last return (`--repeat`), and one back unfixed twice in a row holds the item; a builder that
can't fix a finding in the item says so (`blocked`). Every return or block carries a
`--summary`, one plain sentence that kim shows the owner, with the agents' Markdown detail folded
under it. Past any of these the item is held, and every hold is classed ("Holds"). A product hold
waits for the owner, who decides in kim (a decision gate): send it back to the builder (counted
apart, so it doesn't use up a check's returns), pass the design check over its finding, try the
station again (or, for a hold that repeats, hand it to the coordinator), or drop it.

### The merge queue

The ci and merge stations are a merge queue (issue #204; batching is #205): one CI run per merge,
and a red main pauses it instead of holding items. `factory reconcile` runs it
(`merge-queue.mjs`) after reading the PRs and applying merges.

- **Who is in it, in what order:** every open item at ci with a verdict and no hold, plus the item
  at merge, first in, first out by when each arrived at ci (`queuedAt`, from `verify-pass`,
  `walkthrough-approve` or a `fixed` re-run). The item at merge is the front until it merges.
- **Only the front is brought up to main:** if its branch doesn't contain `origin/<main>`, the
  engine merges it in, in the item's workspace, and pushes (`brought-up`): that push is its one CI
  run. The verdict carries to the pushed commit (`verdict.from` is the one before), so the queue's
  own merge of main isn't sent back to verify. A conflict takes the `conflict` path. While its run
  goes and main doesn't move, it isn't pushed again.
- **The front's CI:** green, `ci-passed` to merge; once it merges, the next is the front. Red,
  `ci-failed` to ci-fix with `failed against main at <sha>`, and the next comes forward. Red on
  checks that all fail on main's latest run too (GitHub's check runs on `origin/<main>`'s head):
  main is red, and the queue pauses (`mergeQueue.paused` in the state) with the front at ci, no
  hold and no fix round. Each beat reads main's latest run; once it is green, the front is brought
  up to main again and the pause is cleared.
- **Items behind the front** are never pushed to, brought up, read or moved to merge, and no
  re-run is asked for them, however often main moves.
- **`main-red`:** a CI fixer whose failures are on main's latest run too sends
  `factory event <id> main-red --detail "<why>"`: the item waits at ci-fix with no hold
  (`mainRed`), no session runs for it, and the first beat that finds main's latest run green
  clears it (`main-green`) and relaunches its fixer, once. A hold while it waits on main is classed
  `factory`, for the coordinator.
- **In kim:** a queued item's card says its place (`2nd to merge`), and `paused: main is red`
  while paused; its page has the fact "Merge queue". An item after `main-red` says
  `Waiting for main's CI: main is red`. None of these is a hold.

### Factories

A project has one or more **factories**: each a named line with its own ordered list of the
stations above, shared building blocks, and its own number at a time. A project with no
`.factory/factories.ts` has one, `main`, with today's stations (`contract, mockup, build, verify,
design, walkthrough, ci, ci-fix, merge`, then `deployable` when the config has a deploy), and its
number is the state's `parallel`. A project defines its own in TypeScript, committed:

```ts
// .factory/factories.ts
import { defineFactories, type Factory } from "<the engine's bin>/factories.ts";

const fast: Factory = {
  id: "fast",
  name: "Fast track",
  stations: ["contract", "build", "verify", "ci", "ci-fix", "merge"],
  parallel: 2,
};
export default defineFactories([
  {
    id: "main",
    name: "Main",
    stations: [
      "contract",
      "mockup",
      "build",
      "verify",
      "design",
      "walkthrough",
      "ci",
      "ci-fix",
      "merge",
    ],
    parallel: 3,
  },
  fast,
]);
```

The engine ships the types ([`factories.ts`](factories.ts), copied beside the engine by `factory
install`): `StationId`, `Factory` and `defineFactories()`, which returns its list as given, so a
project's typecheck catches a misspelled station on its line. The definition is plain data, so a
station or a factory may later come from another repository. The engine loads the file with
Node's type stripping (`factories.mjs`) and checks it again: a bad definition stops every command
that loads the project (`factory status`, `factory config`, `factory feed`, the heartbeat), which
exits non-zero naming the factory and the problem: `factory fast: unknown station buidl`,
`factory fast: station build is listed twice`, `factory fast: no stations`, `factory id fast is
used twice`. The guard loads the project without it, so a bad definition never opens a session's
sandbox.

- **An item belongs to one factory** (`item.factory`); one from before factories is `main`'s and
  keeps its station. Every forward move (`start`, `contract-ok`, `mockup-approve`, `built`,
  `verify-pass`, `design-pass`, `walkthrough-approve`, `ci-passed`) goes to the next station in
  its factory's list (`nextStation` in `machine.mjs`; the event carries the list as `stations`).
  The screens-only stations still apply only to screens items (the mockup only without an agreed
  one), and a factory that doesn't list one skips it even for a screens item: in a factory of
  `contract, build, verify, ci, ci-fix, merge`, a screens item goes from verify to ci. Without the
  walkthrough, a design pass goes straight on. `ci-fix` is reached only by a CI failure, and past
  the end of the list the item is done.
- **Each factory has its own number at a time**: the owner's (state's `parallels.<id>`; main's is
  also the state's `parallel`) wins over the definition's `parallel`. The feed starts the first
  queued item in order whose factory has room (its items neither queued nor finished fewer than
  its number), under the machine's sessions as before; when none can, it says the first one's:
  `At capacity (2/1) in fast: i1, i2`. `factory parallel <n> [<factory>]`, or kim's
  `parallel.changed` `{ to, factory? }`, sets one factory's number (main's by default); lowered,
  it drains as the line does.
- **A new item is routed** (issue #173): a factory may say what it takes, `takes: { label?,
kind?, screens?, source? }` (`label`: the item's issue has it; `kind`: `bug`, `change`,
  `factory` or `step`, as the engine stores it; `screens`: true or false; `source`: `issue`,
  `brief` or `step`), every part given holding. When an item is created (`factory add issue`,
  `add brief`, `add <stage>.<step>`, and the issues and steps `factory feed` adds) it goes to the
  first factory in the file's order whose `takes` matches, from what is known then (the issue's
  labels, none for a brief or a step; its kind, screens and source); else to the project's
  default, named by `export const defaultFactory = "<id>";` in factories.ts (`main` without it).
  A factory with no `takes` takes nothing by routing. Its first history entry says why, shown by
  `factory status <id>`: `to fast: label small`, `to design: kind change, screens, source issue`,
  `to main: default`. The engine checks the rules at load, as the stations: `factory design:
takes kind feature, not one of bug, change, factory, step`, and a `defaultFactory` that isn't
  one of the factories. The feed starts a routed item in its own factory, when that has room.
- **`factory add … --factory <id>`** puts the item in that factory whatever the rules say (`to
design: --factory`); an id the project doesn't have is refused, nothing added (`no factory
nope: this project's are main, fast, design`). **`factory move <id> <factory>`** moves a queued
  item (history `move`, `from fast to main`); an item past queued is refused (`i300 is at build;
only a queued item moves`), as is an unknown factory.
- **The contract sends an item back to be routed** (`factory event <id> reroute --detail
"<why>"`, from its workspace: `ROLE_EVENTS.contract` in `machine.mjs`): only at the contract with
  no PR, the item goes back to `queued` in the project's default factory, with no hold, its
  history saying `back from fast: <why>`; its workspace is cleaned up as after `needs-issue`, and
  the feed starts it again at its new factory's first station. Without `--detail`, or from
  another station or with a PR, it is refused and nothing changes.
- **`factory status`** heads each factory, in the file's order, with `factory <id> (<name>): <n> at
a time, <w> working` and its open items under it; `factory status <id>` says `factory: <id>`.
  The snapshot kim receives carries `factories: [{ id, name, stations, parallel, working }]` and
  each item's `factory` ([`docs/factory.md`](../docs/factory.md)).

## Holds

The owner should only ever be asked a product choice. So every hold is classed when it is raised
(`waiting.class`; agreed on issue #17, 2026-12-04):

- **`factory`: the factory's own tools, limits or CI broke** (a walkthrough's caption tripping its
  own test). Raised by `blocked --class factory` (or the old `--factory`), a check's send-back
  limits, the CI fix and conflict limits, and `ci-silent`. The item waits on its fix: the issues
  `--issue <n>` names (repeatable), or else a new `factory-fix` issue, as before. When every linked
  issue is closed, `reconcile` runs the item's station again by itself and says so in its history.
  It brings the branch up to main first (issue #269, `up-to-main.mjs`), so the fix that landed on
  main reaches the item: `origin/<main>` merged in and pushed (`up-to-main` in its history, naming
  main's commit), or nothing when the branch already holds it. The merge is a new head like any
  other: an item past verify goes back to verify on the next reconcile (`head-moved`). A merge
  that conflicts is aborted, leaving the branch and its workspace as they were, and the item is
  held again (`up-to-main-conflict`, a `factory` hold naming the conflicting files, with no fix
  issue): nothing launches. A `spec` or `product` hold's `resolve` leaves the branch alone.
  The hold is the coordinator's, never the owner's (issue #303): kim shows "With the coordinator
  (a factory fix): …" on its card and "With the coordinator: a factory fix" on its badge. A fix
  issue no item builds (none in the state comes from it, or only a dropped one) is one the
  coordinator must feed: the card's line says "the coordinator must feed #<n>" before the reason.
- **`spec`: the spec contradicts the code or itself.** Raised by `blocked --class spec` and
  `contract-drift`. The item waits on the coordinator (kim shows "Waiting on the coordinator", a
  note, not a decision), who amends the spec and sends `resolve --detail`, which runs the station
  again with the detail. A `resolve` sent from outside every item's workspace is the
  coordinator's: its history entry carries `by: "coordinator"`, and kim titles it "Dealt with by
  the coordinator" (actor `engine`), not the owner's "Dealt with".
- **`product`: a real choice for the owner.** Raised by `blocked --class product`, and the mockup
  and walkthrough gates. The owner decides in kim, through the decision gate (`decisionOptions`).

**A repair session takes each factory hold the engine can't clear** (issue #270, `repairHolds`
in `cmd-heartbeat.mjs`). At each `reconcile`, after the engine's own repair (the resolve of a hold
whose fix issues all closed, whose history entry carries `by: "engine"`), every open item still
held with class `factory` gets a repair session, unless one is open for it or two repairs of its
hold failed. Product and spec holds never get one.

- **Its launch** (`launchRepair` in `launch.mjs`) is a station session's: the item's live
  sessions stop, the guard is written for the role `repair`, the launch is recorded (role `repair`,
  the item's station), and `orca agent launch` starts it in the item's workspace on
  `models.roles.repair` (default `sonnet`). Its prompt (`repairPrompt` in `prompts.mjs`) starts
  "You are the repair for factory item <id>: <title>.", then the hold's report (reason, detail,
  prevent, fix issues), the reports of the repairs that failed on the hold before, the digest
  (`digests/repair.md`) and the project's `repair.md`. The item's history gets
  `{ event: "repair", try: <n> }` (n counts the item's repairs) before the session starts, so the
  stand-in starts it as the repair's.
- **While it is open** (from its launch to its report; `repairState` in `machine.mjs`),
  `role(item)` is `repair`, whatever the station: the guard closes the factory's home to it (even
  at the contract station), it may run only `factory event`, `status` and `where`, and send only
  `resolve`, `repair-failed` and `escalate` (`ROLE_EVENTS.repair`). No second repair launches, and
  the sweep keeps its session.
- **`resolve --detail "<what it did>"`** clears the hold, as any resolve, with `by: "repair"` on
  its history entry, and the station's session runs again (unless `--no-launch`).
- **`repair-failed --detail "<report>"`** leaves the hold; the next beat launches the second
  repair. A repair whose session is no longer live, more than 10 minutes after its launch, and
  that never reported, fails with "the repair session ended without a report"; one whose launch
  throws fails with the error.
- **`escalate --detail "<the question>"`** reclasses the hold `product`, with the question in its
  history entry: the owner's decision gate opens and `factory status` shows it. No repair launches
  for it again.
- **After two failed repairs** of the same hold, the engine escalates it itself (`by: "engine"`),
  its detail carrying every failed repair's report. A new hold starts its tries afresh.

Around the classes:

- **Only product holds reach the owner.** A factory or spec hold opens no decision gate (one
  already open closes) and isn't in kim's "waiting for you"; the item's card says what it waits
  on. The coordinator can class a hold again: `factory event <id> reclass --class <class>`.
- **Root cause.** `blocked` and `contract-drift` need `--prevent "<what would have prevented
this>"`, kept on the hold (`waiting.prevent`) and its history entry.
- **Loop guard.** A hold repeats the one before it ("the same way") when it is at the same
  station, of the same class, at the same commit (the item's `head`, from the last event with a
  sha), and nothing new came since: no linked fix merged, no `resolve` with a detail (from a gate,
  only the owner's own note counts), no owner's words (a mockup round asked, walkthrough changes, a
  send-back). It is marked `waiting.repeat`: a `resolve` with no detail is refused, and its decision
  gate offers no retry. In its place a product hold's gate offers "Hand it to the coordinator"
  (`to-coordinator`: the hold is reclassed `spec`), so it still opens, even at a station with
  nothing built to send back. The returns' own `--repeat` guard is unchanged.
- **Blast radius.** A hold shows what waits behind it (`waitingBehind`): other items held on one
  of the same fix issues, and unbuilt stage steps whose Needs name the held step (or its whole
  stage). `factory status` and kim's snapshot (`waiting.behind`) list them; the rest of the line
  keeps moving.
- **Measures** count holds per station and class, how they ended (`holds.repaired`), and returns
  per station ("Measures").
- **Open PRs on the item's files** (issue #36, `open-prs.mjs`). When `built` or `fixed` brings an
  item to verify, after the project's checks pass, the factory reads the item's changed files
  (`git diff --name-only origin/<main>...HEAD` in its workspace, no fetch), the other open PRs
  against main (`gh pr list`, leaving out the item's own) and each one's files with their change
  type (`gh api repos/<repo>/pulls/<n>/files`; `gh pr list --json files` has none, and lists a
  rename only by its new path). A PR that deletes or moves one of the item's files holds it at
  verify as a product hold (`open-pr-overlap`), before any verifier starts: "PR #<n> deletes
  <file>, which this item changes: wait for it, rebase onto its branch, or drop" ("moves <old>
  (to <new>)" for a move; several PRs' parts joined). Carry on (`resolve`) launches the verifier.
  A PR that only edits them (an edit removing lines included) is kept on the item
  (`openOverlaps`) and named in the verifier's prompt ("Verify"). gh failing doesn't refuse the
  event: it says "couldn't check the open PRs" and the item goes on unheld.

**Wrong scenarios go back to the contract.** When the verifier or the CI fixer finds the hidden
scenarios themselves wrong (they assert what the agreed examples never said, or don't typecheck),
it sends `scenarios-wrong --detail "<the finding>"`, not a bounce. The item goes back to the
contract station with the finding in the contract's prompt, keeps its build (its PR and branch)
but not its verdict or scenario run, and doesn't use up the verifier's returns. The contract fixes
the scenarios and sends `contract-ok`, which takes the item straight back to verify, not to build
or mockup. If the finding is wrong, or needs examples nobody agreed, it sends `contract-drift`.
The third `scenarios-wrong` on an item (`LIMITS.scenariosWrong`, 2 returns) doesn't go back: it
holds the item where it is, class `spec`, for the coordinator to look at the spec and the
scenarios before the contract tries again (#301).

**Verdicts are tied to a commit.** CI passing on a commit the verifier didn't see, or any new commit
on the PR after the verdict, sends the item back to verify. The one exception is the commit that
adds the verified scenarios as regression tests: the factory makes it itself, and it may change
only those files (and the package.json list, `scenarios.listTests`). After a `scenarios-wrong`,
the scenarios are already in the PR, so the next verdict's commit changes only what the contract
fixed, and takes out a scenario file the factory added before that the manifest no longer names
(renamed or removed). The commit is checked before it is pushed.

**An adopted scenario file changes only through the contract** (`scenarios-wrong`, issue #186): while the branch has changed one (it differs from the latest adoption commit's copy and from the stored scenario), `resolve`, `built` and `fixed` are refused, naming the file and the way out (revert it and fix the cause elsewhere, or have the contract change the scenario), and the adoption at `verify-pass` holds the item at verify rather than copy over it.

**The scenarios are formatted as the repo formats** (`commands.format`, issue #123): when the
contract stores them, `contract-ok` formats each stored file at its place in the item's workspace
(put back as it was afterwards) and stores the result, so the adopted copy is already tidy; the
commit that adopts them formats them again. A format that exits non-zero or can't run (no
node_modules, say) refuses `contract-ok` with its output, and at the adoption holds the item at
verify as a factory problem, "the format step failed: <its output>", with the workspace put back
and nothing committed.

**Conflicts count only while unresolved** (issue #112). A PR that conflicts with main goes to the
CI fixer, who merges main. The hold, "stuck: the PR conflicted with main 3 times", counts the
conflicts in a row that no merge of main resolved: a `fixed` whose commits since the conflict's
head (`conflictSha`) include a merge with a parent from `origin/<main>` starts the count again, so a
busy main doesn't hold an item whose every conflict was resolved.

### The doctor

`factory doctor` checks the state's invariants (`doctor.mjs`, issue #300) and prints each finding
with its repair, or `state is consistent`; it exits 1 when there are findings, 0 when there are none.
`--json` prints the findings as an array of `{ invariant, item, detail, repair }` and exits 0.
Neither form changes anything. The checks are `checkState(state, { github, now })`, a pure
function, so a simulation can call it after every `machine.apply`:

- `history out of order: <id> at entry <n>`: an entry earlier than the one before it (open items).
- `<event> entry <n> of <id> has no hold/class`: a `blocked`, `mockup-ready` or `walkthrough-ready`
  entry without `hold` or `class` (open items).
- `retro for <id> launched <n>m ago and never finished`: a retro launched over an hour ago with no
  `cause`.
- `orphan hold issue #<n> for <id>`: an open `factory-fix` issue whose body names the item, while
  nothing in the item's history, hold or retro names the issue.
- `hold on #<n> will never be fed`: a hold waiting on an open issue without the `factory` label.
- `feed refused <id> on <n> beats: <refusal>`: a queued item, not held, that feed refused at intake
  on three beats (refusals within a minute of each other count as one beat; `feedRefused`).

The GitHub checks read the open `factory-fix` issues and each held-on issue; when `gh` fails they
are skipped with a line saying why. **Every `reconcile` ends with the doctor**, which prints each
finding (`doctor: …`) and makes only the safe repairs, each in the item's history:

- a stalled retro is relaunched once (a `doctor` entry; `retro.relaunches`); stalled again, one
  `factory-fix` issue is filed (`retro.stalledIssue`, the entry naming it). Not while
  `FACTORY_NO_RETRO` is set.
- a queued item feed keeps refusing is held for the coordinator (event `feed-refused`, a `spec`
  hold: "feed refuses it: <refusal>"). Feed passes over a held queued item; `resolve` puts it back.

While the project's line is stopped (by the owner, or by the engine's check), the doctor still
prints its findings but makes no repair: nothing is relaunched, filed or held.

Every other finding is the coordinator's. Two causes are closed at the source: a `blocked --class
factory` files its new fix issue only after the machine accepts the block (a block on a finished
item is refused, with nothing filed), and history entries appended under the state's lock
(`update`, `appendHistory`, a `save`'s merge) are stamped no earlier than the entry before them.
`factory status` (and `doctor`, `where`, `config`) change no state: the cleanup of finished items,
the retro's launch and the push to kim happen after the commands that move items and on the
heartbeat.

## Models

Each station's model is picked by the work (the owner, 2026-12-04; `models.mjs`). The contract
tags each item when it sends `contract-ok`: its **kind** (`screens`: it has screens; `risky`:
migrations, auth, audiences or permissions, money, the factory's guard or crypto; `docs`: words
only; `routine`: everything else) and its **size** (`small`, `normal`, `large`). The tag is
required from the contract's session the first time; the coordinator may send `contract-ok`
without one, and the item then runs on the defaults.

- **The project's table** names a model per station by kind (`models.byWork`; a kind may hold a
  row per size, `routine: { builder: "opus", small: { builder: "sonnet" } }`), then by size
  (`models.bySize`), which may only raise a model: `{ large: { builder: "opus" } }` makes large
  routine work an Opus build and leaves large screens work on whatever its row says. A station the
  table doesn't name runs on `models.roles` (the verifier on `models.roles.verifier`, else the other
  model from the builder's).
- **The builder's advisor** (`advisor` in a row) is Claude Code's advisor tool: the builder runs on
  its own model and consults the stronger one, which reads the whole conversation, at decision
  points and before `built` (its digest and prompt say when). The session gets `claude --advisor
<id>` through the lean launch (`session.mjs`); the owner's own `advisorModel` setting never
  reaches a factory session. An advisor that doesn't rank above the builder (haiku < sonnet <
  opus < fable) is dropped, so a size that raises the builder to Opus drops Opus advice. The
  advisor's tokens are in each message's `usage.iterations`, priced on its own model in the budget.
- **An item's own `--builder`** (at `factory add`) wins over the table.
- **Shown** in `factory status` and on kim's card as a plain line: "routine, normal: builder Sonnet
  with Opus advice".

## Budget

Each item has a budget: what its sessions may cost, in list dollars (`budget.item`, default $30,
about three times the median merged item on 2026-12-04: $7.56 for kim, $9.64 for Composable OS).
The cost is read from the transcripts of every session in the item's workspace, subagents included
(`tokens.mjs`, `workspaceCost`), each message (by its id) once across them, so a resumed session's
copy of the earlier messages costs nothing again; priced at the published API rates in `PRICES`,
cache reads included; it is what the work would cost at list price, not what the account pays. The
measures ("Measures") price the same tokens at plan rates instead: list dollars × `plan.factor`.

- **Checked on every station change** to a station with a session (`budget.mjs`; `event`, and
  `launchMoved` after the heartbeat's events and reconcile), before the session is launched.
- **Over it, the item is held** for the coordinator as a factory problem ("over budget: $X of
  $Y"), its retro is launched once, and it is never relaunched by itself.
- **The coordinator** looks at why, then drops it, splits it, or sends `resolve --detail`, which
  lets it carry on to the next multiple of the budget: held once, it may reach twice the budget
  before it is held again (`budgetHolds`).

## Checks before built

Some checks are easy for a builder to miss, such as a test of generated files that only a wider
run covers, and a miss costs a verify bounce. A project names them in `checks.built`, and the
engine runs them itself before it accepts `built` or `fixed` (`checks.mjs`):

- **In the item's workspace, in order, stopping at the first failure.** Each `run` is a shell
  command, run under the same macOS sandbox as `factory browser`, so the factory's home stays
  hidden from the builder's code.
- **With CI's time limits, and one of its own** (issue #298): each check runs with `CI=1` (a
  test's timeout is CI's, not the shorter local one) and is stopped, with every process it
  started, after 30 minutes (`FACTORY_CHECK_TIMEOUT_MS`); the refusal then says which check didn't
  finish, after how long, and which test files were still running.
- **A failing test file is run again alone, once,** before the check counts (issue #298). The
  failing tests are read from the runner's output (node:test's spec or TAP reporter, vitest), and
  each file is run with the check's own runner (`npm run <script>` read from `package.json`:
  node:test's files swapped for that one, vitest given it as a filter). A test that passes alone
  is **flaky**: it fails nothing, and the event's history entry lists it under `flaky:` with its
  file and name (`factory status <id>`). A check whose failures can't be run by file (no test
  named, more than five files, a command the engine can't narrow) isn't run again.
- **A failure refuses the event:** it exits non-zero, the item stays at its station, and nothing is
  saved or launched. The refusal names the failing `run`, its `fix` (what to run to mend it), each
  test that failed again alone as `<file>: <name>` (or `exit <code>, no failing test named`), the
  flaky ones, the file holding the full output (`full output: <path>`) and the end of the output.
  Fix it, commit, and send the event again.
- **A failing check runs on main too** (issue #237). The engine fetches `origin/<mainBranch>` in
  the item's workspace and runs that same check on a clean checkout of it: a detached worktree in
  a fresh folder under the system's temporary folder (the checks' sandbox hides the factory's
  home), set up with `scenarios.setup` (by default `commands.install`) as a scenario run is, then
  the check, whatever its `paths`, under the same sandbox, Node and slot. The folder is removed
  afterwards. Failures are compared by the failed tests' names (the failing lines, their marker,
  number and duration taken off); a check whose output names no test (typecheck, lint) by main's
  exit alone. Its result is kept in the factory's state (`mainChecks`, by main's commit and the
  check's `run`), so while main stays at that commit no item runs it there again.
  - **Every failing test also fails on main:** the event is accepted (issue #298): not this
    item's failure. Its history entry lists them under `also failing on main at <sha7>`, with the
    check and **one shared factory-fix issue per check** (`mainCheckIssues`, by `run`: the one
    filed before while it is open, else a new one), and the checks after it run as usual.
  - **A failure naming no test, also on main** (typecheck, lint): the event isn't refused; the
    item is held at its station as a factory problem, its reason naming the check and main's
    commit, waiting on that check's shared issue. When it closes, the item retries itself, and its
    next `built` or `fixed` is compared with main as it is then. A session given this hold stops.
  - **Some failures only the branch's:** refused as above, `failing:` naming only the branch's own,
    then `also failing on main at <sha7>:` with those main has too (leave those alone).
  - **Main couldn't be checked** (the fetch, the checkout, the setup or the check's start failed):
    refused as above, with a line `main couldn't be checked: <why>`.
- **A check may take a slot** (`slot: "heavy"`, issue #215): it waits for a free slot in that
  machine pool ("Slots and sessions") before it runs, saying so once (`waiting for a heavy slot`),
  and frees it when it ends, passed, failed or not started. The floor shows it waiting, and the wait
  is the item's time at its station. With twenty items at once, the whole suite then runs only as
  many at a time as the pool has slots. A pool the machine doesn't have (nor the config's `run`
  names) is refused, naming the pools.
- **A check may name the paths it covers** (`paths: /^(src|tests)\//`, issue #218): a regular
  expression, as `guard.tests` and `screens.checks.files`, tested against each file the branch
  changes, as git names them from the repository's root. Those are the files changed since the
  branch's merge-base with `origin/<mainBranch>` (the local branch when there is no remote one),
  committed or not, and untracked files. When none matches, the check is skipped, with one line
  saying so (`skipped check npm test: the branch changes no file it covers (…)`). A check with no
  `paths` always runs; when git can't say what changed, every check runs. CI still runs
  everything.
- **`--skip-checks`** lets an event through without them. Only the coordinator or the owner may
  use it, from outside every item's workspace, and the item's history keeps it (kim shows "checks
  skipped").

A project with no `checks.built` is unchanged, and a check with no `slot` or `paths` runs as it
always did.

**What runs under the checks' sandbox.** Its profile allows everything but the factory's home, so a
project's whole test suite can run there (kim's `npm test`, whose CLI tests can't run in a session's
own sandbox: tsx can't make its IPC pipe there). Two things can't, because macOS can't apply a
sandbox inside another one ("sandbox_apply: Operation not permitted"):

- **`sandbox-exec` itself.** A test that starts the real sandbox (the engine's own, such as
  `factory-checks.test.mjs`) skips when `canSandbox()` (`checks.mjs`) says it can't start: inside
  the checks, in a session, and off macOS.
- **A browser's own sandbox.** Chrome started directly (not by Playwright, which already passes
  `--no-sandbox`) can't start its GPU and renderer processes; kim's renderer passes `--no-sandbox`
  when it finds itself inside a macOS sandbox, and the outer sandbox stands in.

A check runs with the caller's environment, with CI's Node's `bin` first on the PATH.

**The PR, too** (`pr-check.mjs`, issues #101 and #110). Before the project's checks, `built` and
`fixed` read the item's PR once (`gh pr view <n> --json body,headRefOid`) and are refused, with
nothing saved or launched, unless:

- **its body's last non-empty line is exactly `Factory-Item: <id>`.** The refusal quotes the
  trailer it found ("PR #87's body ends `Factory-Item: s39-8`, not `Factory-Item: i68`") or says
  there is none, and says to write the body to a file of the session's own, `gh pr edit <n>
--body-file <file>` and read it back. (i68 posted another project's body from the shared temp
  folder.)
- **its head is the event's commit** (the workspace's HEAD, or `--sha`). The refusal names both
  commits and says to push, with github.com in the command's allowed domains. A head behind is read
  again a few times, 2 s apart (`FACTORY_PR_RETRY_MS`), so GitHub can catch up after a push.

gh failing doesn't refuse the event: it says "couldn't read PR #<n>" and the event goes on.
`--skip-checks` doesn't skip this.

**Up to main** (`pr-check.mjs`, issue #75). A build is of the main branch as it is now:

- **The builder's launch merges main in.** Every launch of an item's builder (contract-ok, a
  send-back, a resolved hold at build, `factory launch <id>`; not `--dry-run`) first runs, in its
  workspace, `git fetch origin <main>` and `git merge --no-edit origin/<main>`. Up to date, nothing
  changes; a clean merge leaves a merge commit. A conflict is aborted (`git merge --abort`, the
  workspace as before) and the item is not held: the builder is launched with a prompt naming the
  conflicting files and telling it to `git merge origin/<main>`, resolve them and commit first. A
  fetch or merge that fails otherwise doesn't stop the launch.
- **`built` is refused on a branch behind main.** With the checks above, `built` fetches
  origin/<main> in the item's workspace and is refused, with nothing saved or launched, unless
  origin/<main>'s head is an ancestor of the built commit. The refusal says how many commits main
  is ahead (`<n> commits`) and the fix: `git merge origin/<main>`, resolve, test, commit, send
  `built` again. `--skip-checks` doesn't skip it.

## CI's Node

A project names the Node major its CI uses in an `.nvmrc` at the root of its checkout (`22`, or
`v22`), and its CI reads it (`actions/setup-node`'s `node-version-file: .nvmrc`), so one file says
it for both (`node.mjs`). The engine finds the newest install of that major under
`$NVM_DIR/versions/node/` (`~/.nvm` when `NVM_DIR` is unset), compared numerically, and uses it:

- **A scenario run** reads the `.nvmrc` at the commit it checks out, and runs the setup, every
  command and the walkthrough with that install's `bin` first on the PATH. The run's log's first
  line names the version.
- **The checks before built** run with it first on the PATH, in place of the engine's own Node.
- **The builder's, verifier's and CI fixer's prompts** name it and its `bin` folder, with how to
  run the tests on it (`PATH=<bin>:$PATH npm test`).

When that major isn't installed, nothing runs on another Node: the run fails, or the checks refuse
the event, saying `Node 22 isn't installed` and to run `nvm install 22`. A project with no
`.nvmrc` is unchanged.

## Verify

The contract session writes the item's scenarios to `<home>/scenarios/<item>/` with a
`manifest.json` (`scenarios.mjs`): the files, where each goes in the checkout (`to`), the commands
that run them and, for a screen item, the walkthrough (`{ command, videos }`, recording every
width in `screens.widths`; its videos are made small, H.264, by `shrinkVideos`, and each
starts on its first scene, not on the sign-in and loading before it: every `.webm` is cut at the
earliest `start` (seconds from the page's recording, written by `e2e/factory-scene.ts`) among the
`scene-*.json` files in its folder, when that is half a second or more). Each `to` carries the item's id in its file name
(`factory-<id>`, as `tests/factory-i42.test.ts`), or `contract-ok` is refused. So is one bound for
the engine's own tests (`factory/….test.mjs`) that writes its own `gh` or `orca` program: engine
scenarios use `fakeTools` (`factory/test-fakes.mjs`) or `itemAt`. A scenario never
overwrites a file of the builder's: the run refuses, and the adoption after the verdict holds
the item at verify for the factory (class `factory`, #301), before changing anything, a `to` the
build already has at its commit that isn't one of the item's own scenario files (adopted before). `built` and `fixed` refuse such a file first, at the sent commit,
so the builder renames it in its own session: nothing is saved or launched, the refusal names only
the build's files, and `--skip-checks` doesn't skip it. The runner checks out the commit in a fresh worktree under the home,
sets it up (`scenarios.setup`, on the Node its `.nvmrc` names: "CI's Node"), copies the scenarios in and runs the commands (each with the project's `scenarios.env` applied), then, once they have all passed, the project's
typecheck (`commands.typecheck`, when the config names one) over the checkout with the scenarios in
place, once per run. A typecheck that fails on an error in a scenario file (a path that is a `to`,
or the end of one, as a workspace's typecheck prints it relative to its package) is the contract's
fault, not the build's: the run fails with `fault: "scenarios"` and every such error line, and its
report starts "The scenarios don't typecheck" and lists them, one per line. One that fails only on
the build's files is reported as any failed step. A pass means "this
commit does what the owner's examples say", not "it worked in the builder's worktree". After the
verdict the scenarios join the PR as regression tests.

**The contract proves its scenarios first** (`prove.mjs`, issue #301). `contract-ok` runs the
stored scenarios on a fresh checkout of origin/main in the home (they stay hidden there), set up
as a scenario run is (`scenarios.setup`, CI's Node, `scenarios.env`, `CI=1`), each step in the
slot pool its command names (`run`), else the heavy pool. It takes minutes, and is refused, with
every problem listed, when:

- the project's lint (`commands.lint`) fails on a line naming a scenario file, or its typecheck
  (`commands.typecheck`) on an error in one (a failure only in main's own files isn't the
  contract's). An error saying only that a name the build adds doesn't exist yet passes when
  `interface.md` names it;
- a scenario passes on main: it proves nothing about the build ("passes on main already"). One
  that guards behaviour main already has is marked `"guards-existing": true` on its file in the
  manifest, and may;
- a scenario fails before reaching its tests (a hook, a fixture, an import): "fails in set-up,
  not on the behaviour: <test>". An import of a module or export `interface.md` names is the
  build's to make, and passes;
- no test ran in a scenario file: "0 tests ran in <file>".

A command naming several scenario files runs once per file, so each is judged on its own. The
entry of a proved `contract-ok` carries `proved` (main's commit). The coordinator may skip the
proof with `--skip-proof`, never from an item's workspace (kept in the history as `skipProof`);
the factory's own tests set `FACTORY_NO_PROOF`. The proof runs on every `contract-ok`, a return
after `scenarios-wrong` included.

**The interface the examples assume.** Beside the manifest the contract writes `interface.md`: the
operations, routes, components or commands the scenarios call, with their inputs and outputs (so
the builder doesn't guess a name the scenarios use, as Composable OS s89-5's `party.add` and
`party.list`). `contract-ok` is refused while it is missing or empty, naming the file and what it
holds. Its text goes into the builder's and the verifier's prompts under "The interface the
examples assume"; the scenarios themselves stay hidden. The project's role briefs say how each
role uses it.

**The map of the work.** Beside it the contract writes `map.md`: the files to change, the existing
pattern to copy (file:line), the tests to run and how, and the commands, from the code it read
while writing the scenarios. Its text goes into the builder's prompt only, labelled a hint, not a
rule, so the builder needn't explore the same code again, and followed by: "Everything in the
interface and the item is required, whether or not a hidden scenario checks it; nothing in the map
makes any of it optional." `contract-ok` goes without a map, but is refused while a line of it calls
work optional (`optionally`, `is optional`, `if time` or `nice to have`, case ignored; the bare word
`optional`, as in an optional flag, passes), quoting the line: drop the word, or drop the behaviour
from `interface.md` if the agreed examples don't ask for it.

**Open PRs on the same files.** The verifier's prompt has a line for each other open PR that also
edits the item's files when `built` or `fixed` brought it here ("Holds", open PRs): "PR #21 (open)
also changes engine/shared.mjs: check this item's change still fits it." One that deletes or
moves them held the item for the owner instead.

**The engine runs the scenarios first.** No verifier session starts before the scenarios have run:
whenever the item comes to verify (`built`, `fixed`, `contract-ok` back from a scenarios-wrong, a
new head), launching its session starts the engine's own run instead (`factory verify-run`, in the
background, taking its slots in the browser and heavy pools as any run does). It runs them at the
PR's head, records the run on the item (`scenarioRun`, `by: "engine"`), and then
(`machine.mjs`, `verifyMode`):

| The run                                                                                                    | Then                                                                                                                                                                                                                                                                                            |
| ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| passed, on a new build                                                                                     | the verifier (`models.roles.verifier`, or the other model from the builder), told the scenarios passed at the commit: its job narrows to the review, the diff against the spec and examples, test gaps and quality                                                                              |
| failed on the scenarios' own type errors (`fault: "scenarios"`)                                            | the engine sends `scenarios-wrong` itself (`by: "engine"`), its detail the report with every error in a scenario file, and launches the contract; no judge, no verdict, nothing adopted. Its `contract-ok` sends the item straight back to verify, where the run (the typecheck too) goes again |
| failed (anything else)                                                                                     | a short **judge** (`models.roles.judge`, Opus), handed the failure report and `interface.md`: `verify-fail` (the build is wrong, with the failing examples for the builder) or `scenarios-wrong`                                                                                                |
| passed, back from the contract, at the commit a verifier already reviewed (`verified`, the last verdict's) | `verify-pass` with no session                                                                                                                                                                                                                                                                   |
| passed, after a CI fix (or another new head) on a reviewed build                                           | a **re-verify** (`models.roles.reverify`, Sonnet) that reads only the diff since the reviewed commit; the CI fixer still may not edit tests                                                                                                                                                     |
| couldn't start (the checkout, its setup, or the web server didn't start)                                   | tried once more, then held as a factory problem with the log's tail, never a session                                                                                                                                                                                                            |

The session's prompt says which of these it is, and that the verifier doesn't run `factory
scenarios` itself unless it has a reason to run them again. `factory launch <id> --dry-run` shows
the review's prompt; `--mode judge|reverify` the others. The run's own output goes to
`runs/<item>.verify-run.log` in the home. A verifier launched for an item that has left verify
(the run ended after it moved on) is refused, naming the item's station; so is any session whose
chat starts, within 10 minutes of its launch, after its item left the station it was launched
for: the stand-in exits with that line before Claude starts (issue #302).

**The verdict's workspace** (issue #302). `verify-pass` is refused, before anything else runs,
while the workspace's HEAD is another commit than `--sha` (naming both), or while a tracked file
is changed and not committed (naming it: "commit or restore it"). Untracked files never refuse it:
the factory writes some itself (the designer's brief, a download folder such as `.pnpm-store/`),
and the adoption stages only the scenario files. The `verify-pass` history entry lists them
(`untracked`, a new folder once, at most 20). A verdict sent from another station's session (a
`design-pass` while the item is at verify) is refused naming the item's station, the events it
expects and the station the verdict belongs to.

A failing run's report (`failureReport`) is the step that failed (the setup, a command or the
walkthrough) and its output, less Node's own stack frames, so the verifier sees every failing
test's name and message however many failed. A browser step puts the test runner's failures first,
each with its title, error and location, and leaves out the web server's lines (`[WebServer]`),
saying how many (issue #94); when the web server itself didn't start, its last 40 lines are shown.
The run's full log, every step, stays in the home (`runs/`), closed to the verifier.

## Guards

- **Hidden scenarios.** Scenarios live in the project's hidden home, outside every checkout,
  until merge. Three layers close it to every session in an item's workspace but the contract,
  which writes the scenarios: the OS sandbox denies it to every Bash process, permission rules
  cover the Read, Grep and Glob tools, and the guard hook (`guard.mjs`, installed with
  `factory install` and written into each item workspace's `.claude/settings.local.json`
  before each session, run as `node guard.mjs --project <root>`) refuses any reference to it,
  by path, by its folder's name, or by a wildcard that would reach it. The scenario runner is a
  script, so no LLM verifier needs to see them.
- **Roles send only their own events, and run only their own commands.** A builder can't mark
  its own work verified (`factory event` checks the caller's workspace).
- **Only a factory item changes the screen checks** (the project's `screens.checks`), so a
  builder can't make a finding pass by listing it as known.
- **The CI fixer can't edit tests** (`guard.tests`). If a test is wrong, the item goes back to
  the owner; if it is one of the item's own scenarios, back to the contract (`scenarios-wrong`).
- **No session changes its own Claude settings.**
- **`factory` and `gh` run as plain commands**, which run outside the sandbox: a compound call
  would run inside it and fail, so the guard refuses it with the reason, adding that nothing in the
  command ran, not even a file it would have written. A backtick anywhere in the call, even
  quoted or escaped, makes it compound too, so the guard refuses it, saying nothing was sent:
  `factory event <id> <type> --detail-file <path>` takes the detail from a file, exactly as
  written, for Markdown with backticks (which the guard refuses in a command line), and gh's
  `--body-file <path>` does the same for a PR or comment body. A path in the hidden home is
  refused, and so are `--detail` and `--detail-file` together.
- **A red main stops the line** (`factory line stop`).
- **Browser and heavy work runs through the factory.** Chromium can't start in a session's
  sandbox (it registers a macOS service at launch), and many sessions running heavy tests at
  once swamp the machine. So a session asks `factory run <name>` (`factory browser <name>` is its
  old name), and the factory runs only the commands the project's config names (`run`) in the
  item's workspace, under its own macOS sandbox (`browser.mjs`), after waiting for a slot in the
  command's pool ("Slots and sessions"). That sandbox hides the project's home as the session's
  does, but doesn't limit the network (the owner's choice, 2026-12-04). The guard refuses a
  slotted command's own command line run directly in an item's workspace (`pnpm test`, `npx
playwright test`, with any arguments, after `cd`, `&&` or variables) and names the `factory
run` form instead.

## Slots and sessions

Several projects run on one machine (agreed 2026-12-04), so what loads it is the machine's to
limit, not each project's. Both live in the engine's `settings.json`, for every project:

- **Slot pools** (`slots.mjs`): `factory slots <pool> <n>` sets how many runs of a pool go at
  once on the machine: `browser 2` (Chromium: e2e, pictures, walkthroughs) and `heavy 3`
  (integration tests, workerd) to start; a pool a config names that isn't set has one.
  `factory slots` alone shows each pool, who runs and who waits (a pool with no number is refused); `factory browsers <n>` is `factory
slots browser <n>`. A run with no free slot waits, saying so once (`waiting for a heavy slot`),
  and runs when one is freed. A slot is a file in `<pool>-slots/` holding its owner's pid, so one
  held by a process that died is free again. Each browser slot has its own e2e port (`ports`).
- **What takes a slot:** a project's config names its slotted commands (`run`, with `slot`). A
  session runs them with `factory run <name> [args]`; a scenario run gives each step the slot of
  the command it runs (a walkthrough takes a browser slot), for as long as that step runs. A
  project that names no slotted command keeps the old rule: its whole scenario run holds a
  browser slot. A check before built with a `slot` takes one for as long as it runs ("Checks
  before built").
- **Sessions:** `factory sessions <n>` (20 to start) caps the items every installed project works
  at once, together (an item counts from its start until it is finished: merged and waiting at
  Deployable, done or dropped, as for `parallel`). Feed, `next`
  and the heartbeat count every project's busy items (`projects.json`'s states) against it, and
  each project's own `parallel` still applies under it: with 20 and Composable OS at 12, kim
  starts at most 8, even with its `parallel` at 10.
- **kim shows it:** every push carries the machine (`kim.mjs`, `machine`), and the floor's line
  bar reads "Sessions 18 of 20 on this machine · heavy: 3 running, 1 waiting". `factory status`
  prints the same.

### The change log

Each change to how the factory runs is logged, numbered, with when it took effect, so the owner
can see what changed before a measure moved (`changes.mjs`; the machine's one log,
`changes.json` in the engine's home, beside `settings.json`). Exactly one change is logged for:

- `factory parallel <n>` that changes the project's `parallel` (`parallel 3 → 5`), or the
  owner's number from kim's floor (`parallel.changed`, logged with `by: "owner"`, which
  `factory changes --json` shows); either sets `parallelSince`, which the snapshot's line carries;
- `factory slots <pool> <n>` or `factory browsers <n>` that changes a pool's size
  (`slots browser 2 → 3`; from the pool's default when never set), and `factory sessions <n>`
  that changes the cap (`sessions 20 → 24`);
- `factory install` from an engine whose folder's last commit (`git log -1 -- .` in the folder
  installed from) differs from the one the last install recorded (`engine 1a2b3c4 → 5d6e7f8`;
  the first install logs it from `(none)`). A reinstall of the same commit, or a commit that
  touches only files outside the engine's folder, logs nothing;
- a project's config `models` table that differs from the one last seen for that project, seen
  at every read of the config (install, the heartbeat's commands, any other). The first sighting
  is only recorded;
- the engine check's install of main's engine after its local tests passed only because failing
  files passed run alone (kind `engine`: `flaky on origin/main at 1a2b3c4 (passed run alone; its
engine installed): checks/x.test.mjs: slow under load`, the tested commit and each test as
  `<file>: <name>`). None when nothing was rerun or the engine was refused;
- the owner's apply of a retro's slots fix from kim (below), as `factory slots`;
- `factory kind <id> <kind>` that changes an item's kind (`kind i280 change → factory`, with
  `by: "coordinator"` and the project's name), or the owner's confirm of a kind proposal from
  kim's chat (the same, `by: "owner"`);
- the owner's confirm of a title proposal from kim's chat (`title i280 "Old" → "New"`, kind
  `item`, `by: "owner"`, with the project's name);
- each `factory engine --retest`, naming main's commit and, when it had failed, why.

The same value, a refused one, or a command that only shows (`factory slots`, `factory
sessions`) logs nothing. `parallel`, `models` and `kind` changes carry the project's name; the
rest are the machine's. `factory changes [--json]` lists the machine's and this project's, oldest
first; the coordinator writes each change's one-line verdict with `factory change verdict <n>
"<text>"` (again to replace it). A change has no verdict until then: nothing invents one. Every
push carries the log to kim (the snapshot's `changes`).

## Design

Screens should be well designed, not just free of broken rules. That work happens before the
build, in the mockup station:

- **The brief** starts from the job: who uses the screen, in what moment, and the one thing it must
  make easy.
- **Options:** two or three that really differ, with real content.
- **A critic on another model** scores them against the project's rubric and the owner's
  exemplars. The designer leaves each round's options and their `mockup.json` in the item's
  workspace, under `.factory/mockup/round-<n>/` (git ignores it); `gates.mjs`, `mockupRound`,
  says what `mockup.json` holds.

After the build, the walkthrough runs the project's screen checks on every scene, and the design
check scores the screenshots against the mockup and the rubric.

The design check's launch brings the branch up to main first (issue #269) when a file the screen
checks name (`screens.checks.files`) differs between the branch's head and `origin/<main>`, so
the checks main has since fixed are the ones the item is judged by: main merged in and pushed
(`up-to-main`), which, like any new head, sends the item back to verify on the next reconcile. A
merge that conflicts is aborted and holds the item (`up-to-main-conflict`, a `factory` hold
naming the files); no design session starts.

## Rework and the improvement loop

**Rework** is any corrective change to a merged item within 30 days:

- a PR or issue whose body has `Reworks: #N`, naming the PR it repairs
- a revert
- a change the owner asks for in review or in a walkthrough

A bug item must name its source once it has been traced. Record rework with
`factory rework <item> --by <#> --cause <class>`.

For each rework event, find the root cause and fix it at the strongest level that works:

1. a deterministic check (a lint script, a test, the guard, a CI job)
2. a template or a skill
3. prose in a role prompt, as a last resort

Replay the fix against the commit that failed, to show it would have caught it. Record it with
`factory action <class> --fix "<what changed>"`. The owner approves each fix.

**Retros** happen at two levels (`roles/retro.md`):

- **Retro is a station after Merge** (#282). An item that merges with trouble (`troubles` in
  `machine.mjs`: a bounce, a CI fix, changes the owner asked for, a design check failure, a
  blocked session, contract drift) goes Merge → Retro, not to Done; a clean item goes straight to
  Done (or Deployable). Its issue still closes at the merge. The move launches one retro session
  on it (`launchRetroStation` in `launch.mjs`), in the standing `factory-retro` workspace on main,
  its session record the item's (role and station `retro`, from the launch's `item`:
  `session.mjs`), so kim lists it among the item's sessions. The retro finds the root cause, opens
  the fix as an issue labelled `factory` and `factory-fix`, and records
  `factory retro <id> --cause <class> --issue <n> --fix "<the fix in words>" --action issue`
  (`--action issue` is `{"kind":"issue","number":<--issue>}`). The item isn't done until then:
  - with an issue action, the issue is added to the line as `factory add issue <n>` does (already
    an item, it isn't added twice), and the item moves to Done (`retro-recorded`). An add that is
    refused holds the item at Retro for the coordinator (`spec`), `fix #<n> wasn't added to the
line: <the refusal>`, the retro kept: mend the issue and record the retro again.
  - with no action, the item moves to Done and nothing is added.
    The heartbeat never relaunches a retro: a beat that finds no live retro session notes it, and
    the next holds the item at Retro (`spec`, `retro not recorded`). `reconcile` doesn't merge an
    item at Retro again, and an item never leaves Retro by itself.
- **Other quick retros:** an item dropped with trouble, or held over its budget, gets the old
  quick retro in the background (`launchRetro`), recorded with `factory retro` the same way; its
  item doesn't wait on it.
- **A fix the owner can apply:** `--action` is a structured fix, JSON: `{"kind":"slots",
"pool":"browser","to":3}` when more slots would have helped, or `{"kind":"issue","number":140}`
  naming the factory-fix issue it filed. Anything else is refused and the retro isn't recorded;
  without `--action` the retro has none (nothing infers one from `--issue`). kim shows each
  item's retro (`items[].retro`: troubles, cause, issue, fix, action, applied, the issue's `url`,
  and `followed`: the issue's own item on the line at its station, merged, or off the line and
  why) on the item page's Retro tab; an issue fix links to its issue, and a slots fix has a button that queues `fix.requested`. The heartbeat applies it as
  `factory slots <pool> <to>` (which logs the change) and records the retro's
  `applied: { at, change }`, once: a second press, an issue action or no action changes nothing.
- **At the end of a stage**, a fuller retro across its items, looking for patterns one item can't
  show, walked through with the owner in kim.

## Deploys

Merging doesn't deploy. In a project whose config has `deploy: { run }`, a merged item waits at
the Deployable station. It is off the line: it takes no place in `parallel`, and its workspace is
cleaned up as for a done item (after its Retro, when it had trouble). kim's floor shows a banner while
items wait: how many, which, and one **Deploy** button (`deploy.requested`; `factory deploy` does
the same from the command line). Then the heartbeat (`deploy` in `deploy.mjs`):

- **Deploys main as it is:** it fetches the main branch to origin's head and checks it out afresh
  in its own worktree in the hidden home (`deploy/checkout`), so nothing from a session or an
  earlier deploy is in it, and runs `deploy.run` there with `FACTORY_DEPLOY_SHA` set. It ships
  every commit on main, items or not.
- **Takes every waiting item at once:** when the command succeeds, each item that waited when it
  started goes to done (`deployed`).
- **Does nothing** when no item waits, when a deploy is running already (the button says
  Deploying, and a second press is left), or for a press made before the last deploy finished (while it ran).
- **A failure holds nothing:** the items stay at Deployable, the line runs on, and the floor shows
  when it failed, with Retry (another `deploy.requested`). The output is kept in the hidden home
  only (`deploy/logs/<when>.log`), never on GitHub or in kim, since it may hold secrets; the
  status command names the last one. No issue is filed.

The state keeps `deploy: { running, pid, startedAt, last: { at, ok, sha, startedAt, log, items } }`;
the snapshot sends kim `deploy: { waiting, running, last: { at, ok, sha } }`.

## Measures

`factory measures`, over the last 20 merged items:

An item counts as merged when it merges, deployed yet or not: the wait for the owner's Deploy is
no part of how long it took (its `finishedAt` in kim is its merge, too).

- **Escape rate (the headline):** the share of merged items with any rework within 30 days.
- **Repeat-cause rate:** the share of rework whose cause a retro had already acted on. This is the
  direct measure of "more reliable over time".
- **First-pass yield:** the share of items merged with no bounce, no CI fix, no change asked by the
  owner and no drift stop.
- **Main health:** the share of recent CI runs on the main branch that are green (`ci.workflow`).
- **Holds and returns:** every item's holds, per station and class, and its returns, per station
  (over every item in the state, since a held item isn't merged), so changes to the factory can be
  judged by them. How holds ended (`holds.repaired` in `--json`, `{ engine, repair, owner }`, and
  the line `repaired <n> by the engine · <n> by a repair · <n> by the owner`): a `resolve` by the
  engine (a fix issue closed), a `resolve` by a repair session, and a product hold the owner
  answered (its ending entry has `answerMs`).
- **Scenarios wrong:** each built item's `scenarios-wrong` events, a hold past the limit included,
  and who raised each (`verifier`, `ci-fixer`, `engine` for the engine's own scenario run, or
  `unknown`), most first (`scenariosWrong` in `--json`), so a contract that writes scenarios wrong
  shows (#301).
- **Time at each station:** every item's time at each station (from the entry that brought it
  there to the next, or to now), split four ways, per item and summed per station (`time` in
  `factory measures --json`; one line per station in the text, in minutes):
  - **waiting for the owner:** while a `product` hold (a gate included) is open there, as last
    reclassed, to the next entry that isn't a `reclass`;
  - **waiting for a slot:** the item's `slot` spans there: a scenario run or `factory run` waiting
    in a slot pool, and the item that would start next (`queued`) while the line or the machine
    has no room (`noRoom`; `feed`, `next` and the heartbeat keep `times/no-room.json`, which
    item and since when, and record the wait when there is room again or another item is next);
  - **working:** its `working` spans there (a scenario run, `factory run`, from when it had its
    slot) and its sessions of that station, from `startedAt` to the earliest of `endedAt` (set by
    the relay when its Claude exits), the item leaving the station, and now;
  - **idle:** the rest, never below 0 (a `factory` or `spec` hold's time is idle).

  Time at a finished station isn't counted. The spans are in the state folder,
  `times/<item>.jsonl` (`times.mjs`), one line each, appended. A finished item's cleanup removes
  its session records, so it keeps their station, `startedAt` and `endedAt` in
  `times/<item>.sessions.json` first, and its sessions still count as working. The entry of the event that answers
  a `product` hold (anything but `reclass`) carries `answerMs`, how long the owner took, and
  `holdsOf` gives it on each answered hold.

- **Tokens:** every recorded session's tokens (`sessions/<item>/*.json`, and a finished item's records
  kept at its clean-up in `times/<item>.sessions.json`, over every item in the
  state, merged or not; each transcript found as `transcriptOf` finds it, and counted once; each
  message, by its id, once per item, the sessions taken in start order, so what a resumed session
  copied counts under the first session, its model, role and rework), by
  kind (input, cache write, cache read, output), by item, model (`opus`, `fable`, `sonnet`,
  `haiku`; an advisor's turns on its own model), role, and rework or first-time work
  (`measures.mjs`, `isRework`: a builder after a verify or design failure, a walkthrough comment
  or the owner's send-back; every CI fix round; a contract after a drift stop). Each is costed at
  plan rates (`tokens.mjs`, `planCost`): the list rates in `PRICES` × `plan.factor` (default
  0.045, `PLAN_FACTOR`: what a subscription pays per list dollar), not the budget's list dollars.
  In `factory measures --json` as `tokens` (`total`, `byItem`, `byModel`, `byRole`, `byRework`,
  each `{ input, cacheWrite, cacheRead, output, cost }`, and `sessions`: one
  `{ item, role, station, sessionId, startedAt, resumed, cost }` per session found, `resumed` the
  session it resumed or null; a resumed session's `cost` is of its own new messages only); the
  plain print has a tokens line.
- **Rebuilds, resumed against fresh** (`measures.mjs`, `rebuildTotals`, for the resume trial in
  "Sessions"): over every item, a rebuild session is a builder session that started after an
  earlier one of its item, `resumed` when its record names the session it resumed, else `fresh`.
  Each row: `count`, `meanCost` (plan-rate dollars, a resumed session's without the copied messages), `meanToMerge` (for rebuilds whose item
  merged: every session of it from the rebuild on), and `bouncedAgain` (the share whose item went
  back to its builder after the rebuild started). In `--json` as
  `rebuilds: { resumed, fresh }`; the plain print:

  ```
  rebuilds (resumed vs fresh, at plan rates)
    resumed  6 · mean $1.50 a rebuild · mean $1.75 to merge · bounced again 33%
    fresh    5 · mean $3.00 a rebuild · mean $3.50 to merge · bounced again 20%
  ```

  or `rebuilds (resumed vs fresh): no rebuilds yet`.

- **First-turn context:** each role's mean context on its sessions' first turn (`floor.mjs`,
  `firstTurns`; `sessions.mjs`, `firstContext`: the first assistant message's input, cache reads
  and cache writes, output not counted), over the role's last 20 sessions by start, from every
  item's records (merged ones too) and the retro's (`sessions/retro/`); a session without a
  transcript is left out. What a session pays before it does anything: the tool set
  (`sessions.tools`), the digest and the role brief. The plain print has a
  `first turn: <role> <x.x>k` line per role with a readable session (none without); in `--json`
  as `firstTurn` (`{ <role>: { sessions, mean } }`).

## Commands

`factory` with no arguments lists the commands. The ones used most:

```sh
factory queue            # what could become an item
factory add 91.2         # a ready stage step becomes an item (or: add issue 702 --kind bug)
factory next             # what to start
factory start s91-2      # its Orca workspace and contract session
factory status           # the items on the line, and the machine's sessions and slots (changes nothing)
factory doctor           # the state's invariants: each finding and its repair (--json), exit 1/0
factory run e2e <spec>   # from an item's workspace: a command the config names, in its slot
factory slots heavy 3    # the machine's pools: how many heavy runs at once, every project
factory sessions 20      # how many items every project on the machine works at once
factory changes          # the log of factory changes, with their verdicts (--json)
factory change verdict 7 "more merged per day"   # the coordinator's verdict on change 7
factory kim              # the floor's link in kim
factory kim --init       # make the factory in kim and its GitHub webhook (once)
factory kim push --dry-run     # the snapshot a push would send, sending nothing
factory watch --merge --feed   # the heartbeat (the launchd agent runs this)
factory reconcile        # catch up with GitHub and main's engine (the heartbeat runs it)
factory engine --retest  # check main's engine again now (a flaky failure, CI run again)
factory merge s91-2      # only when the verdict and green CI are for the latest commit
factory event s91-2 main-red --detail "..."   # the CI fixer: its failures are main's
factory event s91-2 verify-fail --summary "..." --detail-file notes.md   # Markdown with backticks, from a file
factory deploy           # deploy main for the merged items waiting (kim's Deploy button)
factory measures
factory config           # the project's config, as the engine reads it
factory draft new --title "..." --examples-file ex.md   # the coordinator's draft, for kim's chat
factory propose i7 --kind bug --detail "..."   # a change the owner confirms in kim's chat
factory update "Moved i7 on" [--needs-owner]   # the coordinator's update in kim's chat
```

## Sessions

Every factory session (a station's chat in an item's workspace, or a retro in the standing retro
workspace) goes through the stand-in `claude` ("Sessions in kim"), which shapes it before Claude
starts (`session.mjs`, `leanArgs`; measured on 2026-12-04, a session started at 33k to 54k tokens,
half of it the owner's own setup):

- **Lean.** Only the project's settings sources (`--setting-sources project,local`); the owner's
  user settings a session needs (permissions, hooks, env) go in by `--settings`, without plugins,
  marketplaces or the status line. No MCP server or claude.ai connector (`--strict-mcp-config`,
  `ENABLE_CLAUDEAI_MCP_SERVERS=false`), no auto-memory, no bundled skills, no Artifact or Workflow
  tool, none of the owner's CLAUDE.md files (`claudeMdExcludes`), no Orca chat visuals, and none of
  the tools no role uses. The project's CLAUDE.md, AGENTS.md and skills stay (`sessions.skills`
  narrows them). A role the config's `sessions.tools` names is offered only those tools
  (`--tools`, recorded in the launch the stand-in reads; none of them disallowed): this
  repository's verifier has Bash, Read, Grep and Glob, no Edit, Write or Agent (issue #166). Orca's chat environment loses what only its own sessions want
  (`CLAUDE_CODE_ARTIFACT`, the LSP tool, a parent session's messaging). In Composable OS's checkout
  that is 13k tokens before the first word, from 33k.
- **A digest, not the README.** A session's prompt carries its role's digest of this README
  (`digests/common.md` and `digests/<role>.md`, about 1k to 1.5k tokens) and points here for
  anything else, then the project's own rules (`docs.readme`) and its role brief. A change to a
  rule a role needs changes its digest in the same PR.
- **Compacted at about 150k tokens** (`--autocompact 185k`, less Claude Code's 33k buffer), not
  the model's 1M window. The builder keeps `notes.md` in its workspace (the plan, the files
  touched, what's left, how to run the checks), which git ignores in every workspace.
- **Short stations cache for five minutes.** The verifier, the design check, the CI fixer, the
  repair and the
  retro write the prompt cache with a 5-minute TTL (`CLAUDE_CODE_PROMPT_CACHE_TTL=5m`), not the
  subscription's hour, which costs more to write.
- **Effort per role** (`models.effort`): the CI fixer, the retro and the re-verify run low.
- **One session per item and station** (issue #93). The relay records each session in the state
  folder (`sessions/<item>/`, `sessions.mjs`: its role, station, pid, Claude's session id and
  transcript). `launch` (from `factory launch`, `start`, an event that moves the item, and the
  heartbeat) first stops every live session of the item; one that sent the very event that
  launches the next is stopped 90 seconds later, so its command finishes. The heartbeat's
  reconcile stops a live session whose item has finished or left the station it was started for,
  and any but the newest of the current role. `factory status <id>` shows the live session.
- **An item never waits on a session it hasn't got** (i185). An open item at a station whose role
  has a session (contract, mockup, build, verify, design, ci-fix), not held, with no live session
  of that role in `sessions/<item>/`, is noted at the first beat of the heartbeat's reconcile that
  finds it so (`noSession: { station, at }` on the item) and held at the next beat that still
  does: a `factory` hold, "factory problem: no session at <station>", with its fix issue filed
  (best effort: a failure to file it doesn't fail the reconcile). A live session in between, a
  move or a hold clears the note; an item already held keeps its hold as it was. At verify, the
  engine's own scenario run is the station's work while it runs. An item waiting on a red main
  (`mainRed`, after `main-red`) has no session by design. While the installed engine is
  behind main's and starts no session (i98), nothing is noted or held and earlier notes clear: a
  refused launch is in `engine-held.json`, and the reconcile that installs the engine launches it.
  These by-design reasons are one table, `NO_SESSION_BY_DESIGN` in `no-session-reasons.mjs`
  (`engine-behind`, `verify-run`, `main-red`; issue #251), and the check takes its exemptions
  only from it: an item an entry applies to is neither noted nor held. A new by-design reason is
  added to that table, with its fixture (the reason on, and off) in `no-session-reasons.test.mjs`,
  which fails an entry that has none. Each path in `launch.mjs` that starts no session on purpose
  names its entry (`noSessionByDesign("<name>")` on its line or the three before), and the same
  test fails a path that doesn't.
  Items the beat itself moved or launched wait for the next beat. Where `ps` can't run (a sandbox), a recorded session whose
  process is there counts as live.
- **A bounced builder resumes when it can.** When a builder is launched again for the same item
  (a verify or design return, CI comments, a send-back), its last session is resumed (`--resume`
  with `--fork-session`, under Orca's new session id) if its context was under 120k tokens and it
  spoke within 55 minutes (the prompt cache's life; past it a resume rewrites the whole context at
  the hour's price). Its prompt is then only why it was called. Otherwise it starts fresh, told to
  read `notes.md` first. **The resume trial** (`sessions.mjs`, `rebuildPath`; on unless
  `sessions.resumeTrial: false`): on an item's first rebuild, an item whose id number is even
  (`i152`) starts fresh even when its last session is resumable, so the measures can compare the
  two ("Measures", rebuilds). Each rebuild adds a `rebuild` entry to the item's history, saying
  the path and why (`builder resumes its last session`, `rebuild starts fresh: resume trial`, or
  `rebuild starts fresh: ` and why it couldn't resume), with `resumed`, `resume` (the session, or
  null) and `trial`; an item with one already is past its first rebuild.

## The chat and the coordinator

The owner talks to the factory's coordinator in kim's chat (kim issue #312; docs/factory.md, "The
chat"). kim keeps what was said; the engine keeps what the coordinator prepares (`chat.mjs`, the
state's `chat`, pushed as the snapshot's `chat`) and does what the owner confirms
(`chat-events.mjs`).

- **The session.** The coordinator runs in its standing workspace (`factory-coordinator`, on
  `factory/coordinator`, the state's `coordinatorWorktree`), through kim's relay, so its last
  words at each stop are its reply in the chat and the owner's next message is its next turn.
  When none runs, kim hands the messages to the engine as `chat.message`, and the engine launches
  it (`launchCoordinator`, on the `coordinator` role's model): it resumes its last session when
  that ended under `RESUME_UNDER` tokens, else starts fresh with its role, its memory file and the
  chat's recent history. The memory file (`.factory/coordinator/memory.md` in its workspace, never
  committed) is kept in the shared folder too, so a new workspace starts with it.
- **Drafts.** A new item starts as `factory draft new` (title, kind, size, screens, the issues it
  waits behind, its examples, its data lines, its mockups: agreed and not chosen), changed with
  `draft set <id>`, dropped with `draft drop <id>`. On the owner's Add to the line
  (`draft.confirmed`) the engine files one issue from it (labels `factory`, `bug` or
  `factory-fix` by kind, `screens`, and `mockup-agreed` when a mockup is agreed), links the issues
  it waits behind as its blockers, adds it to the line (with `--force` when it waits) and marks the
  draft filed. A draft whose examples don't pass `add`'s check isn't filed, and the coordinator is
  told why.
- **Proposals.** A change to an item on the line, its kind or its title, is `factory propose <id>
--kind <k> | --title <t>`. Nothing changes until the owner confirms it (`proposal.confirmed`);
  then the engine applies it, in the item's history and the change log, `by: "owner"`.
- **Updates.** `factory update "<text>"` notes what the coordinator did on its own; with
  `--needs-owner` it is in the owner's Your turn until `factory update --settle <id>`.
- **Wakes.** At the end of each reconcile, the heartbeat wakes the coordinator through the chat
  (`kim factory chat --type wake`), with no owner's message, for: a hold that is its (class
  `spec`, not off the feed), a retro's fix issue, a queued item that can't start (its spec waits
  on a step), `factory doctor`'s findings it doesn't repair itself, and an engine change installed since the last beat. Each reason wakes it once (the
  chat's `wakes`); a factory not on kim has no chat, so nothing is woken.
- **What it may not do.** The coordinator prepares; the owner decides. In its workspace
  `factory` refuses what is the owner's (`chat.mjs`, `coordinatorRefusal`): a gate's answer (only
  a hold's `resolve` or `reclass` is its), `merge` (the heartbeat merges), `add` (a draft),
  `kind` (a proposal), running the line again, and every command outside its list. The guard
  refuses the same through `gh` (merging, approving, writing the API, GitHub's settings, secrets
  and identity, filing an issue), any `kim` call, the factory's home and its own Claude settings.

## Sessions in kim

The owner can open any factory session in kim, watch it live, approve what it asks to do and
reply when it stops, while Orca still runs it as a chat. Orca starts each chat as
`claude --input-format stream-json …`. `factory install` writes a stand-in `claude`
(`session.mjs`) to `~/.local/share/factory/shim`; with that folder first on the PATH Orca reads
(`export PATH="$HOME/.local/share/factory/shim:$PATH"` last in `~/.zshrc`, then restart Orca),
every `claude` Orca starts goes through it. It knows every installed project's state, so one
stand-in serves them all.

- **Anything that isn't a factory chat** (a terminal, `claude -p`, a chat outside an item's
  workspace) is handed straight to the real `claude`, the next one on the PATH, by the shell
  script, without starting Node.
- **A factory chat** runs through `kim factory relay` ([`docs/factory.md`](../docs/factory.md)),
  to the factory in kim of the project the item belongs to. It passes the stream through
  untouched both ways and connects the session to kim:
  - **Always, as small events:** the session started or resumed, an approval needed (and who
    settled it), a turn stopped, the session ended.
  - **At every stop:** a snapshot of the conversation, to kim's file storage.
  - **Only while the owner has the session open:** the live stream.
  - **From kim:** the owner's approvals, denials and replies go into Claude's input.
- **Secrets stay out.** The contract's and the verifier's sessions read the hidden scenarios, and
  a private item's brief is in all of its sessions' prompts. Those sessions send events with no
  content (a tool's name and description, not its input), and no snapshot or live stream.
- **A restart is the same session** (Orca resumes it with the same id): kim marks it resumed, and
  an approval still pending from before is expired. A relaunched station is a new session under
  the same item.
- **kim never holds a session up.** If kim is slow or down, the stream between Orca and Claude
  goes on. If the relay can't start, the stand-in runs the real `claude`.

## Where the owner sees it

Orca runs the sessions; kim is where the owner sees the floor and answers its gates, in kim's
Factories. Requests and retros are still kim interviews. The engine stays the single source of
truth:

- **After every change** it pushes its whole state to the project's factory in kim
  (`kim factory push`, from `kim.mjs`): the stations, the line, the measures, every item with its
  history, every unfinished stage with its steps (built, building, pulled forward or not built)
  in the working order, then the finished stages (200 stages at most), each step with its item,
  and the gates. A push that fails never stops the line; it is logged.
- **Each item's time and tokens** go with it: when it started (its first event), when it reached
  done or dropped, and the tokens its sessions used (`tokens.mjs`: the transcripts of every
  session run in its workspace, each message once across them; input, cache writes, cache reads
  and output), as the total `tokens` and by kind, `kinds` (`workspaceKinds`, summed over models,
  advisor turns included), so kim shows in, out and the cache hit %.
- **Gates** are the factory's own: a walkthrough gate (the recording in parts, at each width,
  with its scenes and their checks) and a mockup gate (the designer's options in rounds, with
  the critic's scores and pick), and a decision gate for any other item held for the owner (why
  it is held, what held it, and its choices, from `machine.mjs`'s `decisionOptions`). A push
  replaces everything in kim, so the engine keeps its gates in its state.
- **The change log and the retros** go with it: the snapshot's `changes` (the machine's and the
  project's, with their verdicts) and each item's `retro` (null when it has had none).
- **The owner's inputs come back as events** (`kim factory wait`, in `factory watch`): a decision
  on a gate becomes the item's event, the stage order becomes the ranking, a stop or run becomes
  the line's state, and an applied retro fix (`fix.requested`) sets the pool its action names.

Hidden scenarios and private briefs never go to kim.

## The files

| File                         | What                                                                                                                                                                                      |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `factory.mjs`                | the `factory` command: its usage, the checks on who may run what, and the dispatch                                                                                                        |
| `context.mjs`                | the project the command runs for (its config and checkout), `sh` and `gh`, and the commands by name                                                                                       |
| `cmd-*.mjs`                  | the commands, by job: `queue`, `slots`, `items`, `verify`, `heartbeat`, `records`, `setup`                                                                                                |
| `queue.mjs`                  | the stages read from main, their ready steps, the factory issues and their needs, and the stage plan                                                                                      |
| `line.mjs`                   | the open items, room on the line, the budget check, launching the items that moved, the status lines                                                                                      |
| `launch.mjs`, `prompts.mjs`  | launching a station's session (model, effort, one per item, resuming), and the sessions' prompts                                                                                          |
| `verify.mjs`                 | the engine's scenario run at verify, and adopting the scenarios into the PR                                                                                                               |
| `floor.mjs`                  | kim's floor: the snapshot, the gates opened and decided, kim's events                                                                                                                     |
| `workspace.mjs`              | an item's workspace: guarding it, the retro's, cleaning up                                                                                                                                |
| `deploy.mjs`, `bot.mjs`      | the owner's Deploy, and the Factory bot's issues and automations                                                                                                                          |
| `project.mjs`                | a project's config and its checks, the installed projects, which project a command is for, the launchd agent                                                                              |
| `store.mjs`                  | where things are, and the state file                                                                                                                                                      |
| `changes.mjs`                | the machine's change log (`changes.json`), the verdicts, and the retro fixes the owner applies from kim                                                                                   |
| `machine.mjs`                | the state machine: stations, events, limits, order                                                                                                                                        |
| `pr-check.mjs`               | the item's PR read at `built` and `fixed` (its trailer and head), a merge of main since a conflict, and the build brought up to main (merged at the builder's launch, checked at `built`) |
| `plan.mjs`                   | the stage ranking's rules                                                                                                                                                                 |
| `stages.mjs`                 | the stages read from the main branch, fetched, in the engine's own worktree                                                                                                               |
| `scenarios.mjs`              | the scenario runner                                                                                                                                                                       |
| `gates.mjs`, `kim.mjs`       | the owner's gates, and the snapshot kim shows                                                                                                                                             |
| `guard.mjs`                  | the guard hook                                                                                                                                                                            |
| `browser.mjs`, `slots.mjs`   | `factory run`'s commands and sandbox, and the machine's slot pools                                                                                                                        |
| `session.mjs`, `relay.mjs`   | the stand-in `claude`, and the lean launch                                                                                                                                                |
| `sessions.mjs`               | the live sessions' records: one per item and station, stopping them, resuming a builder                                                                                                   |
| `digests/`                   | each role's digest of this README, in its prompt                                                                                                                                          |
| `measures.mjs`, `tokens.mjs` | the measures, and an item's tokens                                                                                                                                                        |
| `times.mjs`                  | an item's time spans (working, waiting for a slot) and each station's time split                                                                                                          |
| `models.mjs`                 | each station's model by the item's work, and the builder's advisor                                                                                                                        |
| `args.mjs`                   | the command line's flags                                                                                                                                                                  |

`factory install` copies every `.mjs` here but the tests, so a new module ships with the engine.

**The state file** (`state.json`) is written by many processes at once: every session's
`factory event`, the heartbeat, the feed, kim's events. Every write takes the lock
(`state.json.lock`, a folder made atomically, `withLock`) and reads the file again under it, so
none is lost (i185):

- **`save(state)` merges per field.** For each top-level key, and within each item for each of its
  fields, what this process changed since its `load()` is written; every other field (an item's
  `station`, `waiting`, `history`...) is taken from the file as it is under the lock. An item's
  history only grows: the entries this process added go after those the file has, so two writers
  that each added one keep both. A stale copy that changed one field of an item never moves the
  item back or drops an event.
- **`update(fn)` applies a change to the state as it is in the file.** `factory event` does its
  slow steps first (the checks, GitHub, the format, the gates), then, under the lock, applies the
  event to the item as it is in the file then: if another process changed the item since this one
  loaded it, the event is applied again to the item as that left it (a transition it no longer
  allows is refused, with nothing written). So two events on one item sent at once both land. The
  heartbeat's no-session check ("Sessions") writes the same way.
