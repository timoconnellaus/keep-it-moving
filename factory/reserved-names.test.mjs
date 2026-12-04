// `built` and `fixed` refuse a build with its own file at one of the item's scenario targets, so
// the builder renames it in its own session instead of the scenario run holding the item later.
//
// Each test drives the real `factory` command against a throwaway project: a git repository with
// a config, its state and hidden home in a temporary folder, and one item.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { newItem } from "./machine.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const ID = "i9";
const TARGET = "tests/factory-i9.test.ts";
const OTHER_TARGET = "e2e/factory-i9.spec.ts";
const SECRET = "the hidden scenario's text";

function gitIn(cwd) {
  return (...a) =>
    execFileSync("git", a, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
}

function write(root, path, text) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

// One item at `station` whose workspace has committed the files in `build`. `targets` are the
// manifest's; null means the item has no manifest.
function project({
  station = "build",
  build = [],
  targets = [TARGET, OTHER_TARGET],
  item: extra = {},
} = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "factory-reserved-")));
  const root = join(dir, "repo");
  const work = join(dir, "work");
  const state = join(dir, "state");
  const hidden = join(dir, "hidden");
  write(
    root,
    ".factory/config.mjs",
    `export default {
  name: "reserved",
  repo: "me/reserved",
  paths: { state: ${JSON.stringify(state)}, home: ${JSON.stringify(hidden)} },
};
`,
  );
  gitIn(root)("init", "-q", "-b", "main");

  mkdirSync(work);
  const git = gitIn(work);
  git("init", "-q", "-b", `factory/${ID}`);
  git("config", "user.email", "f@x");
  git("config", "user.name", "f");
  const commit = (message) => {
    git("add", "-A");
    git("commit", "-q", "-m", message);
    return git("rev-parse", "HEAD");
  };
  write(work, "app.js", "built\n");
  for (const path of build) write(work, path, "the builder's own tests\n");
  const head = commit("the build");

  if (targets) {
    const scenarios = join(hidden, "scenarios", ID);
    const files = targets.map((to, n) => ({ from: `secret-${n}`, to }));
    for (const { from } of files) write(scenarios, from, SECRET);
    write(
      scenarios,
      "manifest.json",
      JSON.stringify({ files, commands: ["node -e 0"] }),
    );
  }

  const stateFile = join(state, "state.json");
  const item = {
    ...newItem({
      id: ID,
      kind: "factory",
      title: "Reserved names",
      source: { issue: 9 },
    }),
    station,
    worktree: work,
    branch: `factory/${ID}`,
    pr: 10,
    ...extra,
  };
  write(state, "state.json", JSON.stringify({ items: { [ID]: item } }));

  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("FACTORY_")) delete env[k];
  Object.assign(env, {
    FACTORY_PROJECT: root,
    FACTORY_ENGINE_HOME: join(dir, "engine"),
    FACTORY_NO_RETRO: "1",
  });
  const send = (cwd, type, ...args) => {
    const r = spawnSync(
      process.execPath,
      [FACTORY, "event", ID, type, "--no-launch", ...args],
      { cwd, env, encoding: "utf8" },
    );
    return { status: r.status, output: `${r.stdout}${r.stderr}` };
  };
  const stateText = () => readFileSync(stateFile, "utf8");
  return {
    root,
    work,
    head,
    git,
    commit,
    send,
    refused(cwd, type, ...args) {
      const before = stateText();
      const r = send(cwd, type, ...args);
      assert.notEqual(r.status, 0, `${type} was not refused:\n${r.output}`);
      assert.equal(stateText(), before);
      return r.output;
    },
    accepted(cwd, type, ...args) {
      const r = send(cwd, type, ...args);
      assert.equal(r.status, 0, `${type} was refused:\n${r.output}`);
      return JSON.parse(stateText()).items[ID];
    },
  };
}

test("built is refused for the build's file at a scenario target, naming only that file", () => {
  const p = project({ build: [TARGET] });
  const out = p.refused(p.work, "built");
  assert.ok(
    out.includes(
      `refused: ${TARGET}: names carrying factory-i9 are reserved for the factory's scenarios; rename your file, commit and send built again`,
    ),
    out,
  );
  assert.ok(!out.includes(OTHER_TARGET), out);
  assert.ok(!out.includes("secret-"), out);
  assert.ok(!out.includes(SECRET), out);
});

test("--skip-checks from outside the workspace doesn't skip the refusal", () => {
  const p = project({ build: [TARGET] });
  const out = p.refused(p.root, "built", "--sha", p.head, "--skip-checks");
  assert.match(out, /reserved for the factory's scenarios/);
});

test("built without --sha from outside the workspace checks the workspace's HEAD", () => {
  const p = project({ build: [TARGET] });
  assert.match(p.refused(p.root, "built"), /reserved/);
});

test("fixed is refused for several files, saying to send fixed again", () => {
  const p = project({ station: "ci-fix", build: [TARGET, OTHER_TARGET] });
  const out = p.refused(p.work, "fixed");
  assert.ok(out.includes(`${TARGET}, ${OTHER_TARGET}:`), out);
  assert.match(out, /rename your files, commit and send fixed again/);
});

test("built is accepted once the file is renamed and committed", () => {
  const p = project({ build: [TARGET] });
  p.git("mv", TARGET, "tests/reserved.test.ts");
  p.commit("rename");
  assert.equal(p.accepted(p.work, "built").station, "verify");
});

test("the commit sent is the one checked", () => {
  const p = project({ build: [TARGET] });
  rmSync(join(p.work, TARGET));
  const clean = p.commit("remove");
  assert.match(p.refused(p.work, "built", "--sha", p.head), /reserved/);
  assert.equal(p.accepted(p.work, "built", "--sha", clean).station, "verify");
});

test("fixed is accepted with the item's adopted scenario files in the build", () => {
  const p = project({
    station: "ci-fix",
    build: [TARGET],
    item: { scenarioFiles: [TARGET] },
  });
  p.accepted(p.work, "fixed");
});

test("a file the factory's adoption commit added is the item's own", () => {
  const p = project({ station: "ci-fix" });
  write(p.work, TARGET, SECRET);
  p.commit(`Factory ${ID}: the agreed scenarios as regression tests`);
  p.accepted(p.work, "fixed");
});

test("another item's factory-<id> file is allowed", () => {
  const p = project({ build: ["tests/factory-i8.test.ts"] });
  assert.equal(p.accepted(p.work, "built").station, "verify");
});

test("an item with no manifest goes through", () => {
  const p = project({ build: [TARGET], targets: null });
  assert.equal(p.accepted(p.work, "built").station, "verify");
});
