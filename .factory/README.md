# Keep it moving's factory

The factory builds Keep it moving (kim) the way it builds any project: the owner says what they
want, agents build it one PR at a time, and each failure makes the factory better. How it works
(items, stations, guards, gates, rework, the commands) is in the engine's
[README](../factory/README.md). Read that first; this page has only what is kim's own.

## What kim is

One repository, three parts (the [README](../README.md) has the detail, its "Architecture" the
map):

- **The CLI** (`src/cli.ts`, published as `kim`): an agent's client for interviews, factories,
  reviews and the relay.
- **The Worker** (`src/worker`, `src/server`): a Cloudflare Worker with one SQLite Durable Object
  per user (`src/worker/hub.ts`), its HTTP API in Hono, Google sign-in and OAuth for the CLI.
- **The web app** (`src/web`): React, built by Vite and served by the Worker. The factory's own
  screens are in `src/web/factory/`; `docs/factory.md` is their contract with the engine.

The **factory engine** (`factory/`) is in this repository too. It is plain Node with no
dependencies, not part of the published package, and tested with `npm run test:factory`.

## This project's config

[`.factory/config.mjs`](config.mjs): no stages, so items are GitHub issues labelled `factory` and
private briefs. The state is in `~/.local/share/keep-it-moving-factory/`, the hidden home in
`~/.keep-it-moving-factory/`, and the heartbeat runs as the launchd agent
`dev.factory.keep-it-moving`. The role briefs are in [`roles/`](roles/).

bun installs the dependencies (`bun.lock`, issue #219) and Node runs everything. An item's
workspace is made with `orca worktree create --setup run`, which runs `orca.yaml`'s setup:
`bun install --frozen-lockfile`, cloned from bun's one global cache. A scenario run's clean
checkout installs the same way (`commands.install`). Add or change a dependency with `bun add`, and
commit `bun.lock`.

## What done means here

- **Before a builder or CI fixer finishes:** `npm run typecheck`, `npm run lint`,
  `npm run format:check`, `npm test` and `npm run build` pass. A session runs the test files it
  works on, in the foreground with a timeout, and leaves the rest to the check before `built`;
  it never polls a background run (issue #209). The engine's tests (`npm run test:factory`) run
  under CI's git settings on every machine (`factory/test-env.mjs`, issues #236 and #276): no git
  user and `master` from `git init`, whatever this machine's `~/.gitconfig` says. A test that
  commits names its own user, as `factory/test-helpers.mjs` does; one that needs `main` says
  `-b main`. A scenario run of an engine item gets the same settings (`scenarios.env` in the
  config), so a commit that would fail on CI fails before `built`, not after verify-pass. These are CI's checks
  (`.github/workflows/ci.yml`), on the Node major in `.nvmrc` (both CI jobs read it): run them on
  that Node, as your prompt says (`PATH=<its bin>:$PATH npm test`); the scenario runs and the
  checks before `built` use it too. Format what you change with `npx prettier --write <files>`.
- **The factory's check before `built`** (`checks.built` in the config, issue #100) runs
  `npm run typecheck` and `npm run lint` every time, then `npm test`'s two halves, each in a heavy
  slot and only when the branch changes what it covers (#215, #218): `npm run test:factory` for
  `factory/`, `.factory/`, `.github/`, `.nvmrc` and package.json, and `npx vitest run` (which
  starts Chrome) for anything else but Markdown outside `skills/`. A change to the engine alone
  never starts Chrome; the vitest tests that read the engine are left to CI. They run in the
  item's workspace, under the factory's checks sandbox, where the CLI tests can run. In a session's own sandbox they can't (tsx
  can't make its IPC pipe), so failures there are expected and settle nothing: the check is the
  authority, and its refusal is a real failure to fix. The engine's tests run under CI's git
  settings on every machine (#236, #276): `test:factory` loads `factory/test-env.mjs`, which points
  git at `factory/test.gitconfig` (default branch `master`, no user) and clears the identity
  variables. Run one file the same way:
  `node --import ./factory/test-env.mjs --test factory/<file>.test.mjs`. `factory/kim-built-checks.test.mjs` tests
  it; `KIM_CHECKS_SUITE=1` runs its slow part, the whole suite on a clean checkout.
- **A change a person sees in the web app** has an e2e journey (README, "End-to-end tests"): one
  `e2e/<journey>.spec.ts` per thing a person does, tagged `@phone` only where the phone layout
  differs. Run it with `factory browser e2e e2e/<journey>.spec.ts --project=desktop --project=phone`; Chromium can't start in a session's sandbox. Each run gets its own `E2E_PORT`.
- **Walkthroughs** are the e2e journeys run with `FACTORY_VIDEO=1`: every test at 1280 and 390
  wide, slowed, recorded to `test-results/<test>-<project>/video.webm`, and cut to start on the first scene
  (each scene's `.json` names its `start`, seconds from the page's recording). A screen item's
  walkthrough command runs both `--project=desktop` and `--project=phone`.
- **Screen checks** (`screens.checks` in the config): a journey's agreed examples are scenes
  (`scene(page, example, act)` from `e2e/factory-scene.ts`). A walkthrough, or
  `factory browser e2e <spec> --project=desktop --project=phone --checks` (`FACTORY_CHECKS=1`),
  pictures and checks each scene at both widths (`e2e/factory-checks.ts`: machine text from
  `e2e/machinery-text.ts`, accessibility, layout (sideways scroll, cut-off text, text over
  other text or spilling out of its box, a cut-off current breadcrumb, links in the browser's
  default colour, small targets), console errors), leaving
  `test-results/<test>-<project>/scene-<n>-<width>.png`, `.txt` and `.json` (`{ example, width,
start, findings, known }`; `start` only in a walkthrough), and fails on a
  finding. So a walkthrough has its videos, scenes, pictures and findings. Problems already on
  `main` are in `e2e/factory-known.json`. These files change only in a factory item: if a finding
  is wrong, stop and say so.
- **Keep the docs true** in the same PR: the README for what a user or contributor does,
  `docs/factory.md` for the factory's screens and data, `factory/README.md` for the engine.

## Changing the engine

An item may change the engine itself (`factory/`). Take care:

- **One engine serves every project on the machine**, Composable OS included. A change to
  `factory/` must keep every project's config working, and `factory/project.mjs` validates them.
- **The live factory runs from this repository.** The engine runs from the copy `factory install`
  made, and the heartbeat keeps it on `main`'s: a merged engine change is installed by the next
  reconcile once `npm run test:factory` passes on `main` (the engine's README, "The engine stays
  on main's"), but while an item's session is live it waits up to 3 hours from the last install
  (`factory install-now <sha>`, the coordinator's, installs it at the next beat). If they fail, nothing is installed, the line stops and no session starts until a
  fixed `main` passes. The config and role briefs are read from the installed checkout, so they
  apply as soon as it pulls `main`. Test an engine change (`npm run test:factory`), and say in the
  PR whether the owner must still run `factory install` (a change to the launchd agent, which the
  heartbeat's reinstall leaves alone).

## Deploys

Merging does not deploy. A merged item waits for a deploy the owner presses, and no session deploys
on its own. The engine can hold merged items at its Deployable station and run the deploy itself
when the owner presses Deploy on kim's floor (the engine's README, "Deploys"), once the config says
how: `deploy: { run: "bun install --frozen-lockfile && npm run deploy" }` (build, then `wrangler deploy`, from a clean
checkout of `main`). The config doesn't set it yet: an engine from before Deployable refuses a
config with `deploy`, so add it only after `factory install` has run with that engine. Until then,
once the owner says go, the coordinator runs `npm run deploy` from an up-to-date `main`.

## Slots

kim's e2e starts Chromium, so it waits for one of the machine's browser slots, shared with every
project (the engine's README, "Slots and sessions"). The config names it in its `browser` section,
the old name of `run`, which both the engine before slot pools and the one after read: the new one
takes it as `run: { e2e: { …, slot: "browser" } }`. Sessions call `factory browser e2e`, which is
`factory run e2e` in the new engine. After `factory install` has run with the engine that knows
`run`, the config moves to `run` and the briefs to `factory run e2e`; not before, since the engine
before it refuses a setting it doesn't know and has no `factory run`.

## The owner's settings

Models are the engine's defaults, as Composable OS's: Opus for intake, the contract and building;
Sonnet for retros (for cost, 2026-12-04); Fable for the designer and the design check (and for a screen build, `factory add … --builder fable`); Sonnet for CI fixes; the verifier always the other of Opus and Fable from the
builder.
