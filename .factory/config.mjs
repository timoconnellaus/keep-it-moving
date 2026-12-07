// Keep it moving's factory: what the engine (this repository's factory/ folder) needs to know
// about kim itself. The engine's README (factory/README.md) says what each setting does;
// .factory/README.md has this project's own rules.

export default {
  name: "keep-it-moving",
  repo: "timoconnellaus/keep-it-moving",

  paths: {
    state: "~/.local/share/keep-it-moving-factory",
    home: "~/.keep-it-moving-factory",
  },
  launchd: {
    label: "dev.factory.keep-it-moving",
    log: "~/Library/Logs/keep-it-moving-factory/watch.log",
  },
  kim: { factory: "63f3af0a-a0c7-4907-9274-bcfa4beb2876" }, // made by `factory kim --init`

  docs: { readme: ".factory/README.md", roles: ".factory/roles" },
  models: {
    roles: {
      contract: "opus",
      designer: "fable",
      builder: "opus",
      design: "fable",
      "ci-fixer": "sonnet",
      // The retro classifies from a record and its transcripts: Sonnet is enough (cost, 2026-12-04).
      retro: "sonnet",
      // The verifier runs on Opus too, for cost (owner, 2026-12-04), rather than the other model.
      verifier: "opus",
    },
    // Model by the work (owner, 2026-12-04; the engine's README, "Models"): the contract tags each
    // item at contract-ok. Builders are Opus except docs and small routine work, which build on
    // Sonnet (small routine with Opus advice) (owner, 2026-12-04, after trying Sonnet for all
    // routine work).
    byWork: {
      screens: { designer: "fable", design: "fable", builder: "opus" },
      risky: { builder: "opus" },
      routine: {
        builder: "opus",
        small: { builder: "sonnet", advisor: "opus" },
      },
      docs: { builder: "sonnet" },
    },
    bySize: { large: { builder: "opus" } },
  },
  // What one item's sessions may cost, in list dollars, before it is held (owner, 2026-12-04).
  budget: { item: 40 },
  // Claude Code's code mode in every factory session (owner, 2026-12-04).
  // The verifier only reads, runs and judges, so it is offered only those tools: no Edit, Write,
  // NotebookEdit or Agent, and a smaller first turn (issue #166).
  sessions: {
    codeMode: true,
    tools: { verifier: ["Bash", "Read", "Grep", "Glob"] },
  },

  commands: {
    install: "bun install --frozen-lockfile",
    test: "npm test",
    lint: "npm run lint",
    typecheck: "npm run typecheck",
    "format-check": "npm run format:check",
    build: "npm run build",
    e2e: "factory browser e2e <spec> --project=desktop --project=phone",
    format: "npx prettier --write",
  },

  // No stages: items are GitHub issues labelled `factory`, and private briefs. A scenario run's
  // clean checkout is set up with `bun install --frozen-lockfile` (commands.install; bun installs,
  // Node runs, issue #219); vitest finds tests/**/*.test.ts and `npm run test:factory` finds
  // factory/*.test.mjs by glob, so nothing needs listing.
  //
  // Every command of a scenario run gets the git settings `npm run test:factory` loads
  // (factory/test-env.mjs, issues #236 and #276): the run's checkout's factory/test.gitconfig as
  // the global config (no user, init.defaultBranch = master), no system config, and no identity
  // from the shell. So a hidden engine scenario that commits without naming a user fails here as
  // it would on CI, not after verify-pass.
  scenarios: {
    env: {
      GIT_CONFIG_GLOBAL: { path: "factory/test.gitconfig" },
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: null,
      GIT_AUTHOR_EMAIL: null,
      GIT_COMMITTER_NAME: null,
      GIT_COMMITTER_EMAIL: null,
      EMAIL: null,
    },
  },

  // The checks the engine runs in the item's workspace before it accepts `built` or `fixed`
  // (factory/README.md, "Checks before built"; issue #100), under the same sandbox as `factory
  // browser`, on CI's Node. CLI tests can't run in a session's own sandbox (tsx can't make its IPC
  // pipe there), so a real failure was lost among those; here the suite runs where it can pass,
  // and its refusal is the authority. Typecheck and lint first, every time: they're cheap. Then
  // `npm test` in its two halves, each in a heavy slot (#215) and only when the branch changes
  // what it covers (#218): the engine's tests for factory/ and .factory/ (and what they read:
  // .github/, .nvmrc, package.json), and vitest, which starts Chrome, for anything but those and
  // prose (Markdown outside skills/). A change to factory/ alone never starts Chrome; the vitest
  // tests that read the engine (tests/factory-*) are left to CI, which runs everything.
  checks: {
    built: [
      { run: "npm run typecheck" },
      { run: "npm run lint", fix: "npx eslint --fix <the files it names>" },
      {
        run: "npm run test:factory",
        slot: "heavy",
        paths: /^(\.?factory\/|\.github\/|\.nvmrc$|package\.json$|bun\.lock$)/,
      },
      {
        run: "npx vitest run",
        slot: "heavy",
        paths: /^(?!\.?factory\/)(?!(?!skills\/).*\.md$)/,
      },
    ],
  },

  // What `factory browser` runs for a session, under the factory's sandbox. The e2e server
  // (e2e/server.mjs) builds first, then runs the Worker under `wrangler dev --local`. This is the
  // old name of the `run` setting: the engine that knows slot pools reads it as `run` with
  // `slot: "browser"`, so e2e waits for one of the machine's browser slots, in a session and in a
  // scenario run alike, and the guard refuses `npx playwright test` run directly. It moves to
  // `run: { e2e: { run: [...], slot: "browser" } }` only after `factory install` has run with that
  // engine: the engine before it refuses a setting it doesn't know (.factory/README.md, Deploys).
  browser: {
    e2e: { run: ["npx", "playwright", "test"] },
  },
  // playwright.config.ts reads E2E_PORT. Browser slots are the machine's, shared by every
  // project, so a slot's index is never held twice at once; but each project's scenario runs pick
  // a port at random in base + 0..599. Composable OS uses 5200 + slot and 5300-5899, so kim's
  // ranges start above both: 5900 + slot, and 6000-6599.
  ports: { env: "E2E_PORT", browser: 5900, scenarios: 6000 },

  screens: {
    // playwright.config.ts: its desktop (1280x900) and phone (390x844) projects. With
    // FACTORY_VIDEO=1 both run every test and record it.
    widths: { desktop: 1280, phone: 390 },
    // The screen checks: a journey's agreed examples are scenes (e2e/factory-scene.ts), and in a
    // walkthrough or a `--checks` run (FACTORY_CHECKS=1) each is pictured and checked for machine
    // text (e2e/machinery-text.ts), accessibility and layout (e2e/factory-checks.ts), less the
    // problems already known on main (e2e/factory-known.json). Only a factory item changes them.
    checks: {
      files:
        /e2e\/(factory-checks\.ts|factory-scene\.ts|factory-known\.json|machinery-text\.ts)/,
      note: "e2e/factory-checks.ts, factory-scene.ts, machinery-text.ts, factory-known.json",
    },
  },

  // Which files are tests, which the CI fixer may not edit: the vitest suite (tests/), the
  // Playwright journeys (e2e/), the engine's node:test files and any other *.test.* or *.spec.*.
  guard: {
    tests: /(^|\/)(tests|e2e)\/|\.(test|spec)\.[cm]?[jt]sx?$/,
  },
  // Two CI fix rounds without CI passing, then the coordinator looks (owner, 2026-12-04).
  ci: { workflow: "ci.yml", fixRounds: 2 },
};
