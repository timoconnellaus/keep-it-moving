// Issue #34: a project's checks (`checks.built` in its config) run in the item's workspace, under
// `factory browser`'s sandbox, before the factory accepts `built` or `fixed`. A failing check
// refuses the event and names the run, its fix and its output. `--skip-checks` is the
// coordinator's, from outside an item's workspace, and is logged in the item's history.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { canSandbox } from "./checks.mjs";
import { newItem } from "./machine.mjs";
import { ConfigError, validate } from "./project.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
// The checks run under macOS's sandbox-exec, as `factory browser` does: the factory runs on the
// owner's Mac. Elsewhere (CI on Linux) only the config's checks run. Inside another sandbox (a
// session's, or the checks' own running `npm test`) sandbox-exec can't start, so these skip there.
const mac = {
  skip: !canSandbox() && "needs macOS sandbox-exec, outside any other sandbox",
};

const tmp = (name) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)));

// A project whose config names `checks`, its state with one item at `station`, the item's
// workspace, and a stand-in `orca` that records every call (a launched session).
function setup(station, checks, extra = {}) {
  const base = tmp("i34");
  const root = join(base, "repo");
  const home = join(base, ".home");
  mkdirSync(join(root, ".factory"), { recursive: true });
  mkdirSync(home, { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "thirtyfour",
  repo: "me/thirtyfour",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(home)} },
${checks === null ? "" : `  checks: ${JSON.stringify(checks)},\n`}};
`,
  );
  const git = (...a) => execFileSync("git", a, { cwd: root, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  git(
    "-c",
    "user.email=f@x",
    "-c",
    "user.name=f",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "start",
  );
  const worktree = join(base, "workspace");
  mkdirSync(worktree, { recursive: true });
  const item = {
    ...newItem({
      id: "i34",
      kind: "factory",
      title: "Checks before built",
      source: { issue: 34 },
    }),
    station,
    branch: "factory/i34",
    worktree,
    ...extra,
  };
  mkdirSync(join(base, "state"), { recursive: true });
  const stateFile = join(base, "state", "state.json");
  writeFileSync(
    stateFile,
    JSON.stringify(
      {
        version: 1,
        items: { i34: item },
        ranking: [],
        line: "running",
        parallel: 1,
      },
      null,
      2,
    ),
  );
  const bin = join(base, "bin");
  mkdirSync(bin);
  const orcaLog = join(base, "orca.log");
  writeFileSync(
    join(bin, "orca"),
    `#!/bin/sh\necho "$@" >> ${JSON.stringify(orcaLog)}\necho '{}'\n`,
  );
  chmodSync(join(bin, "orca"), 0o755);
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    FACTORY_ENGINE_HOME: join(base, "engine"),
    FACTORY_NO_RETRO: "1",
  };
  for (const k of [
    "FACTORY_HOME",
    "FACTORY_SHARED",
    "FACTORY_PROJECT",
    "FACTORY_REPO",
  ])
    delete env[k];
  const factory = (cwd, ...args) =>
    spawnSync(process.execPath, [FACTORY, ...args, "--project", root], {
      cwd,
      env,
      encoding: "utf8",
    });
  const state = () => JSON.parse(readFileSync(stateFile, "utf8")).items.i34;
  const raw = () => readFileSync(stateFile, "utf8");
  return { base, root, home, worktree, factory, state, raw, orcaLog };
}

const built = (p, cwd = p.worktree, ...more) =>
  p.factory(
    cwd,
    "event",
    "i34",
    "built",
    "--pr",
    "5",
    "--sha",
    "abc1234",
    ...more,
  );
const out = (r) => `${r.stdout}\n${r.stderr}`;

const STALE = {
  run: "echo 'the API contract is stale: 3 routes differ' >&2; exit 3",
  fix: "npm run api-contract",
};

test("1. Given a config naming checks.built as runs with an optional fix, when the engine reads it, then it is accepted with each run and fix", () => {
  const cfg = validate(
    {
      name: "my-app",
      repo: "me/my-app",
      checks: {
        built: [
          { run: "npm run contract:check", fix: "npm run contract" },
          { run: "npm run lint" },
        ],
      },
    },
    { root: "/tmp/x" },
  );
  assert.equal(cfg.checks.built.length, 2);
  assert.equal(cfg.checks.built[0].run, "npm run contract:check");
  assert.equal(cfg.checks.built[0].fix, "npm run contract");
  assert.equal(cfg.checks.built[1].run, "npm run lint");
  assert.ok(!cfg.checks.built[1].fix);
});

test("2. Given a config whose checks.built is wrong (not a list, a check with no run, a fix that isn't a command), when the engine reads it, then it is refused naming checks.built", () => {
  for (const built of [
    "npm test",
    [{ fix: "npm run contract" }],
    [{ run: "" }],
    [{ run: "npm test", fix: 3 }],
  ]) {
    assert.throws(
      () =>
        validate(
          { name: "my-app", repo: "me/my-app", checks: { built } },
          { root: "/tmp/x" },
        ),
      (err) => err instanceof ConfigError && /checks\.built/.test(err.message),
      JSON.stringify(built),
    );
  }
});

test(
  "3. Given passing checks, when the builder sends built from its workspace, then they run there in order and the item moves to verify",
  mac,
  () => {
    const p = setup("build", {
      built: [
        { run: "pwd -P > where.txt; echo one >> order.txt" },
        { run: "echo two >> order.txt", fix: "true" },
      ],
    });
    const r = built(p, p.worktree, "--no-launch");
    assert.equal(r.status, 0, out(r));
    assert.equal(
      readFileSync(join(p.worktree, "order.txt"), "utf8"),
      "one\ntwo\n",
    );
    assert.equal(
      readFileSync(join(p.worktree, "where.txt"), "utf8").trim(),
      p.worktree,
    );
    const i = p.state();
    assert.equal(i.station, "verify");
    assert.equal(i.pr, 5);
  },
);

test(
  "4. Given a failing check, when the builder sends built, then it is refused with the run, its fix and its output, and nothing is saved or launched",
  mac,
  () => {
    const p = setup("build", { built: [STALE] });
    const before = p.raw();
    const r = built(p);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /refused/);
    assert.ok(out(r).includes(STALE.run), out(r));
    assert.ok(out(r).includes(STALE.fix), out(r));
    assert.ok(
      out(r).includes("the API contract is stale: 3 routes differ"),
      out(r),
    );
    assert.equal(p.raw(), before);
    assert.equal(p.state().station, "build");
    assert.ok(!existsSync(p.orcaLog), "no session was launched");
  },
);

test(
  "5. Given several checks, when one fails, then the ones after it don't run and the refusal names the one that failed",
  mac,
  () => {
    const p = setup("build", {
      built: [
        { run: "echo one >> ran.txt" },
        { run: "echo two >> ran.txt; echo 'second check broke'; exit 1" },
        { run: "echo three >> ran.txt" },
      ],
    });
    const r = built(p, p.worktree, "--no-launch");
    assert.notEqual(r.status, 0);
    assert.equal(
      readFileSync(join(p.worktree, "ran.txt"), "utf8"),
      "one\ntwo\n",
    );
    assert.ok(out(r).includes("second check broke"), out(r));
    assert.ok(!out(r).includes("echo three"), out(r));
    assert.equal(p.state().station, "build");
  },
);

test(
  "6. Given built was refused, when the builder fixes the problem and sends built a second time, then it is accepted",
  mac,
  () => {
    const p = setup("build", {
      built: [
        {
          run: "test -f regenerated || { echo 'not regenerated'; exit 1; }",
          fix: "touch regenerated",
        },
      ],
    });
    const first = built(p, p.worktree, "--no-launch");
    assert.notEqual(first.status, 0);
    assert.equal(p.state().station, "build");
    writeFileSync(join(p.worktree, "regenerated"), "");
    const second = built(p, p.worktree, "--no-launch");
    assert.equal(second.status, 0, out(second));
    assert.equal(p.state().station, "verify");
  },
);

test(
  "7. Given an item at ci-fix, when the CI fixer sends fixed with a failing check, then it is refused and stays at ci-fix; once the check passes it goes to verify",
  mac,
  () => {
    const p = setup(
      "ci-fix",
      {
        built: [
          {
            run: "test -f ok || { echo 'fixture out of date' >&2; exit 2; }",
            fix: "touch ok",
          },
        ],
      },
      {
        pr: 5,
        verdict: { sha: "aaa1111", model: "fable", at: "x" },
        ciFixes: 1,
      },
    );
    const fixed = () =>
      p.factory(
        p.worktree,
        "event",
        "i34",
        "fixed",
        "--sha",
        "bbb2222",
        "--no-launch",
      );
    const r = fixed();
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /refused/);
    assert.ok(out(r).includes("fixture out of date"), out(r));
    assert.ok(out(r).includes("touch ok"), out(r));
    assert.equal(p.state().station, "ci-fix");
    writeFileSync(join(p.worktree, "ok"), "");
    const again = fixed();
    assert.equal(again.status, 0, out(again));
    assert.equal(p.state().station, "verify");
  },
);

test(
  "8. Given a check that reads the factory's hidden home, when the builder sends built, then the sandbox stops it and the event is refused",
  mac,
  () => {
    const p = setup("build", { built: [] });
    mkdirSync(join(p.home, "scenarios", "i34"), { recursive: true });
    writeFileSync(
      join(p.home, "scenarios", "i34", "secret.test.mjs"),
      "hidden",
    );
    const run = `cat ${JSON.stringify(join(p.home, "scenarios", "i34", "secret.test.mjs"))}`;
    const config = join(p.root, ".factory", "config.mjs");
    writeFileSync(
      config,
      readFileSync(config, "utf8").replace(
        '"built":[]',
        `"built":[${JSON.stringify({ run })}]`,
      ),
    );
    const r = built(p, p.worktree, "--no-launch");
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /refused/);
    assert.ok(out(r).includes(run), out(r));
    assert.ok(
      !/(^|\n)hidden(\n|$)/.test(r.stdout),
      "the check could read the home",
    );
    assert.equal(p.state().station, "build");
  },
);

test(
  "9. Given a failing check, when the builder sends built --skip-checks from its workspace, then it is refused and the item stays at build",
  mac,
  () => {
    const p = setup("build", { built: [STALE] });
    const r = built(p, p.worktree, "--skip-checks", "--no-launch");
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /refused/);
    assert.match(r.stderr, /skip-checks/);
    assert.equal(p.state().station, "build");
  },
);

test(
  "10. Given a failing check, when the coordinator sends built --skip-checks from outside any workspace, then it is accepted and the skip is in the item's history",
  mac,
  () => {
    const p = setup("build", { built: [STALE] });
    const r = built(p, p.base, "--skip-checks", "--no-launch");
    assert.equal(r.status, 0, out(r));
    const i = p.state();
    assert.equal(i.station, "verify");
    const last = i.history.at(-1);
    assert.equal(last.event, "built");
    assert.match(JSON.stringify(last), /skip/i);
  },
);

test(
  "11. Given a failing check, when the coordinator sends built from outside any workspace without --skip-checks, then the checks still run and it is refused",
  mac,
  () => {
    const p = setup("build", { built: [STALE] });
    const r = built(p, p.base, "--no-launch");
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /refused/);
    assert.ok(out(r).includes(STALE.fix), out(r));
    assert.equal(p.state().station, "build");
  },
);

test(
  "12. Given a project with an empty checks.built, when the builder sends built, then it is accepted as before",
  mac,
  () => {
    const p = setup("build", { built: [] });
    const r = built(p, p.worktree, "--no-launch");
    assert.equal(r.status, 0, out(r));
    assert.equal(p.state().station, "verify");
    // A config that names no checks at all is unchanged too.
    const q = setup("build", null);
    const s = built(q, q.worktree, "--no-launch");
    assert.equal(s.status, 0, out(s));
    assert.equal(q.state().station, "verify");
  },
);
