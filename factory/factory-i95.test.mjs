// Issue #95: `factory guard-workspace` (and every launch, through the same code) writes the
// workspace's git info/exclude at the repository's absolute git common dir, so it works whatever
// folder the engine runs from, and a plain checkout (not a linked worktree) is handled too.
//
// The example (issue #95): given a workspace that is a plain git repo, when the item is relaunched
// from another folder, then the exclude file is written in that workspace.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const tmp = (name) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)));
const git = (cwd, ...a) =>
  execFileSync("git", a, { cwd, encoding: "utf8", stdio: "pipe" }).trim();

function repo(dir) {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  git(
    dir,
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
  return dir;
}

function setup() {
  const base = tmp("i95");
  const root = join(base, "project");
  mkdirSync(join(root, ".factory"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "ninety-five",
  repo: "me/ninety-five",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, ".home"))} },
};
`,
  );
  repo(root);
  const engine = join(base, "engine");
  mkdirSync(join(engine, "bin"), { recursive: true });
  writeFileSync(join(engine, "bin", "guard.mjs"), "// stand-in guard\n");
  const elsewhere = join(base, "elsewhere");
  mkdirSync(elsewhere);
  const env = {
    ...process.env,
    FACTORY_ENGINE_HOME: engine,
    FACTORY_NO_RETRO: "1",
  };
  for (const k of ["FACTORY_HOME", "FACTORY_SHARED", "FACTORY_PROJECT"])
    delete env[k];
  return {
    base,
    root,
    elsewhere,
    guard: (ws, cwd = elsewhere) =>
      spawnSync(
        process.execPath,
        [FACTORY, "guard-workspace", ws, "--project", root],
        { cwd, env, encoding: "utf8" },
      ),
  };
}

const lines = (file) => readFileSync(file, "utf8").split("\n");
const count = (file, line) => lines(file).filter((l) => l === line).length;
const ok = (r) =>
  assert.equal(
    r.status,
    0,
    `guard-workspace failed:\n${r.stdout}\n${r.stderr}`,
  );

test("1. a plain git repo, guarded from another folder: its own info/exclude gets the factory's lines", () => {
  const p = setup();
  const ws = repo(join(p.base, "ws", "plain"));
  rmSync(join(ws, ".git", "info"), { recursive: true, force: true });
  ok(p.guard(ws));
  const exclude = join(ws, ".git", "info", "exclude");
  assert.ok(
    existsSync(exclude),
    "the workspace's .git/info/exclude is written",
  );
  assert.equal(count(exclude, ".claude/settings.local.json"), 1);
  assert.equal(count(exclude, ".factory/mockup/"), 1);
  assert.equal(count(exclude, "/notes.md"), 1);
  assert.ok(existsSync(join(ws, ".claude", "settings.local.json")));
});

test("2. nothing is written in the folder the engine runs from", () => {
  const p = setup();
  const ws = repo(join(p.base, "ws", "plain"));
  // The running folder has a .git/info of its own, where a relative path would resolve.
  mkdirSync(join(p.elsewhere, ".git", "info"), { recursive: true });
  ok(p.guard(ws));
  assert.ok(
    !existsSync(join(p.elsewhere, ".git", "info", "exclude")),
    "no exclude file is written in the running folder",
  );
  assert.equal(
    count(join(ws, ".git", "info", "exclude"), ".claude/settings.local.json"),
    1,
  );
});

test("3. run from inside another git repo: that repo's info/exclude is left alone", () => {
  const p = setup();
  const ws = repo(join(p.base, "ws", "plain"));
  const other = repo(join(p.base, "other"));
  mkdirSync(join(other, ".git", "info"), { recursive: true });
  const otherExclude = join(other, ".git", "info", "exclude");
  writeFileSync(otherExclude, "# other's own\n");
  ok(p.guard(ws, other));
  assert.equal(readFileSync(otherExclude, "utf8"), "# other's own\n");
  const exclude = join(ws, ".git", "info", "exclude");
  assert.equal(count(exclude, ".claude/settings.local.json"), 1);
  assert.equal(count(exclude, ".factory/mockup/"), 1);
});

test("4. the second time: the lines are not added again, and the workspace's own lines are kept", () => {
  const p = setup();
  const ws = repo(join(p.base, "ws", "plain"));
  mkdirSync(join(ws, ".git", "info"), { recursive: true });
  const exclude = join(ws, ".git", "info", "exclude");
  writeFileSync(exclude, "# mine\n*.log\n");
  ok(p.guard(ws));
  ok(p.guard(ws));
  assert.equal(count(exclude, "*.log"), 1);
  assert.equal(count(exclude, ".claude/settings.local.json"), 1);
  assert.equal(count(exclude, ".factory/mockup/"), 1);
  assert.equal(count(exclude, "/notes.md"), 1);
});

test("5. an older engine's `.factory/` line in a plain repo is narrowed to `.factory/mockup/`", () => {
  const p = setup();
  const ws = repo(join(p.base, "ws", "plain"));
  mkdirSync(join(ws, ".git", "info"), { recursive: true });
  const exclude = join(ws, ".git", "info", "exclude");
  writeFileSync(exclude, ".claude/settings.local.json\n.factory/\n");
  ok(p.guard(ws));
  assert.equal(count(exclude, ".factory/"), 0);
  assert.equal(count(exclude, ".factory/mockup/"), 1);
  assert.equal(count(exclude, ".claude/settings.local.json"), 1);
});

test("6. a linked worktree still writes its repository's shared info/exclude", () => {
  const p = setup();
  const main = repo(join(p.base, "main-repo"));
  mkdirSync(join(p.base, "ws"), { recursive: true });
  const ws = join(p.base, "ws", "linked");
  git(main, "worktree", "add", "-q", "-b", "factory/x", ws);
  ok(p.guard(ws));
  const exclude = join(main, ".git", "info", "exclude");
  assert.equal(count(exclude, ".claude/settings.local.json"), 1);
  assert.equal(count(exclude, ".factory/mockup/"), 1);
  assert.equal(count(exclude, "/notes.md"), 1);
});

test("7. a relative workspace path, from another folder, still lands in that workspace", () => {
  const p = setup();
  const ws = repo(join(p.base, "ws", "plain"));
  ok(p.guard(join("..", "ws", "plain")));
  assert.equal(
    count(join(ws, ".git", "info", "exclude"), ".claude/settings.local.json"),
    1,
  );
});
