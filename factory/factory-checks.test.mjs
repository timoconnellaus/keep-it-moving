// Issue #34, through the `factory` command: a project's checks (`checks.built`) run in the item's
// workspace before `built` and `fixed` are accepted. The checks run under sandbox-exec, which
// can't start inside another macOS sandbox (a session's): those examples skip there, and off
// macOS.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { newItem } from "./machine.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const sandboxed =
  process.platform === "darwin" &&
  spawnSync("sandbox-exec", [
    "-p",
    "(version 1)(allow default)",
    "/usr/bin/true",
  ]).status === 0;
const skip = sandboxed ? false : "sandbox-exec can't run here";

const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), "checks-")));

function setup({ station = "build", checks, source, extra = {} } = {}) {
  const base = tmp();
  const root = join(base, "repo");
  const hidden = join(base, "hidden");
  mkdirSync(join(root, ".factory"), { recursive: true });
  mkdirSync(hidden, { recursive: true });
  writeFileSync(join(hidden, "secret"), "the hidden scenario\n");
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "checked",
  repo: "me/checked",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(hidden)} },
  ${checks ? `checks: { built: ${JSON.stringify(checks)} },` : ""}
  ${source ? `checks: { built: ${source} },` : ""}
};
`,
  );
  const git = (cwd, ...a) =>
    execFileSync("git", ["-c", "user.email=f@x", "-c", "user.name=f", ...a], {
      cwd,
      stdio: "ignore",
    });
  git(root, "init", "-q", "-b", "main");
  git(root, "commit", "-q", "--allow-empty", "-m", "start");
  const worktree = join(base, "workspace");
  mkdirSync(worktree, { recursive: true });
  git(worktree, "init", "-q", "-b", "factory/c1");
  git(worktree, "commit", "-q", "--allow-empty", "-m", "work");
  const item = {
    ...newItem({
      id: "c1",
      kind: "factory",
      title: "Checks",
      source: { issue: 34 },
    }),
    station,
    branch: "factory/c1",
    worktree,
    ...extra,
  };
  mkdirSync(join(base, "state"), { recursive: true });
  const stateFile = join(base, "state", "state.json");
  writeFileSync(
    stateFile,
    JSON.stringify({
      version: 1,
      items: { c1: item },
      ranking: [],
      line: "running",
      parallel: 1,
    }),
  );
  // Only this project's config says where things are: no factory variable from the caller.
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("FACTORY_")) delete env[k];
  env.FACTORY_ENGINE_HOME = join(base, "engine");
  env.FACTORY_NO_RETRO = "1";
  const factory = (cwd, ...args) =>
    spawnSync(
      process.execPath,
      [FACTORY, ...args, "--no-launch", "--project", root],
      { cwd, env, encoding: "utf8" },
    );
  const state = () => JSON.parse(readFileSync(stateFile, "utf8")).items.c1;
  return { base, root, worktree, hidden, factory, state };
}

test("with no checks, built is accepted as before", () => {
  const p = setup();
  const r = p.factory(p.worktree, "event", "c1", "built", "--pr", "5");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(p.state().station, "verify");
  assert.equal(p.state().history.at(-1).skipChecks, undefined);
});

test("--skip-checks is refused from the item's workspace", () => {
  const p = setup({ checks: [{ run: "exit 1" }] });
  const r = p.factory(
    p.worktree,
    "event",
    "c1",
    "built",
    "--pr",
    "5",
    "--skip-checks",
  );
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /refused: --skip-checks/);
  assert.equal(p.state().station, "build");
});

test("--skip-checks from outside the workspace lets built through without running them, and is kept in the history", () => {
  const p = setup({ checks: [{ run: "touch ran; exit 1" }] });
  const r = p.factory(
    p.base,
    "event",
    "c1",
    "built",
    "--pr",
    "5",
    "--sha",
    "abc1234",
    "--skip-checks",
  );
  assert.equal(r.status, 0, r.stderr);
  const i = p.state();
  assert.equal(i.station, "verify");
  assert.equal(i.history.at(-1).skipChecks, true);
  assert.equal(existsSync(join(p.worktree, "ran")), false);
});

test(
  "a failing check refuses built with its run, fix and output; nothing is saved",
  { skip },
  () => {
    const p = setup({
      checks: [
        { run: "echo first >> order" },
        {
          run: "echo the contract is stale; exit 3",
          fix: "npm run api-contract",
        },
        { run: "echo third >> order" },
      ],
    });
    const before = p.state();
    const r = p.factory(p.worktree, "event", "c1", "built", "--pr", "5");
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /run: echo the contract is stale; exit 3/);
    assert.match(r.stderr, /fix: npm run api-contract/);
    assert.match(r.stderr, /the contract is stale/);
    assert.deepEqual(p.state(), before);
    assert.equal(readFileSync(join(p.worktree, "order"), "utf8"), "first\n");
  },
);

test("after the fix, a second built is accepted", { skip }, () => {
  const p = setup({ checks: [{ run: "test -f fixed", fix: "touch fixed" }] });
  assert.notEqual(
    p.factory(p.worktree, "event", "c1", "built", "--pr", "5").status,
    0,
  );
  writeFileSync(join(p.worktree, "fixed"), "");
  const r = p.factory(p.worktree, "event", "c1", "built", "--pr", "5");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(p.state().station, "verify");
});

test("the same checks run before fixed", { skip }, () => {
  const p = setup({
    station: "ci-fix",
    checks: [{ run: "exit 1" }],
    extra: { pr: 5, ciFixes: 1 },
  });
  const r = p.factory(p.worktree, "event", "c1", "fixed");
  assert.notEqual(r.status, 0);
  assert.equal(p.state().station, "ci-fix");
});

test("the factory's hidden folder is closed to the checks", { skip }, () => {
  const p = setup({ checks: [{ run: "cat ../hidden/secret" }] });
  const r = p.factory(p.worktree, "event", "c1", "built", "--pr", "5");
  assert.notEqual(r.status, 0);
  assert.doesNotMatch(r.stderr, /the hidden scenario/);
  assert.equal(p.state().station, "build");
});

test(
  "a check takes its slot, and one whose paths the branch doesn't change is skipped, before built and fixed alike",
  { skip },
  () => {
    for (const [station, event, extra] of [
      ["build", ["built", "--pr", "5"], {}],
      ["ci-fix", ["fixed"], { pr: 5, ciFixes: 1 }],
    ]) {
      const p = setup({
        station,
        extra,
        source: `[
          { run: "touch engine-ran", slot: "heavy", paths: /^factory\\// },
          { run: "touch vitest-ran", slot: "heavy", paths: /^src\\// },
          { run: "touch lint-ran" },
        ]`,
      });
      const git = (...a) =>
        execFileSync(
          "git",
          ["-c", "user.email=f@x", "-c", "user.name=f", ...a],
          { cwd: p.worktree, stdio: "ignore" },
        );
      git("update-ref", "refs/remotes/origin/main", "HEAD");
      mkdirSync(join(p.worktree, "factory"));
      writeFileSync(join(p.worktree, "factory", "engine.mjs"), "\n");
      git("add", ".");
      git("commit", "-qm", "engine only");
      const r = p.factory(p.worktree, "event", "c1", ...event);
      assert.equal(r.status, 0, r.stderr);
      assert.match(
        r.stdout,
        /skipped check touch vitest-ran: the branch changes no file it covers/,
      );
      assert.ok(existsSync(join(p.worktree, "engine-ran")), station);
      assert.ok(existsSync(join(p.worktree, "lint-ran")), station);
      assert.ok(!existsSync(join(p.worktree, "vitest-ran")), station);
      // The heavy slot it took is free again.
      const slots = join(p.base, "engine", "heavy-slots");
      assert.ok(existsSync(slots), "the check took a heavy slot");
      assert.deepEqual(
        readdirSync(slots).filter((f) => f.startsWith("slot-")),
        [],
      );
    }
  },
);
