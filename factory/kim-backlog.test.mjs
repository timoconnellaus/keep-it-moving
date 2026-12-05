// kim's Backlog: the snapshot's `backlog` is the open factory issues the engine last read that are
// not yet items, in the order feed takes them (bugs, factory fixes, then the rest).
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { toBacklog, toSnapshot } from "./kim.mjs";
import { newItem } from "./machine.mjs";

const open = (issue, kind = "change", extra = {}) => ({
  issue,
  title: `Issue ${issue}`,
  kind,
  screens: false,
  mockupAgreed: false,
  ...extra,
});

test("the backlog is the open issues not yet items, bugs then fixes then changes, each in GitHub's order", () => {
  const state = {
    items: {
      i5: newItem({
        id: "i5",
        kind: "change",
        title: "x",
        source: { issue: 5 },
      }),
      i6: {
        ...newItem({ id: "i6", kind: "bug", title: "y", source: { issue: 6 } }),
        station: "done",
      },
      i7: {
        ...newItem({ id: "i7", kind: "bug", title: "z", source: { issue: 7 } }),
        station: "dropped",
      },
    },
    openIssues: [
      open(9),
      open(5),
      open(4, "factory"),
      open(6, "bug"),
      open(3),
      open(8, "bug", { screens: true }),
      open(2, "factory", { screens: true, mockupAgreed: true }),
      open(7, "bug"),
    ],
  };
  const backlog = toBacklog(state, {
    repo: "o/r",
    waits: { i3: "waits on 89.5" },
  });
  assert.deepEqual(
    backlog.map((x) => x.issue),
    [8, 4, 2, 9, 3],
  );
  assert.deepEqual(backlog[0], {
    issue: 8,
    title: "Issue 8",
    kind: "bug",
    screens: true,
    mockupAgreed: false,
    waits: null,
    url: "https://github.com/o/r/issues/8",
  });
  assert.equal(backlog[2].mockupAgreed, true);
  assert.equal(backlog[4].waits, "waits on 89.5");
});

test("a snapshot carries an empty backlog when no open issues were read", () => {
  const snap = toSnapshot({ items: {} }, { plan: { stages: [] }, repo: "o/r" });
  assert.deepEqual(snap.backlog, []);
});

// Through the `factory` command: a project of its own with a stand-in gh that lists open issues.
const tmp = (name) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)));
const git = (cwd, ...a) =>
  execFileSync("git", ["-c", "user.email=f@x", "-c", "user.name=f", ...a], {
    cwd,
    stdio: "ignore",
  });

function project(issues, items = {}) {
  const base = tmp("kim-backlog");
  const fake = join(base, "fake");
  const engine = join(base, "engine");
  mkdirSync(fake, { recursive: true });
  mkdirSync(join(engine, "bin"), { recursive: true });
  writeFileSync(join(engine, "bin", "guard.mjs"), "");
  writeFileSync(join(base, "issues.json"), JSON.stringify(issues));
  writeFileSync(
    join(fake, "gh"),
    `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0] === "issue" && args[1] === "list")
  process.stdout.write(require("fs").readFileSync(${JSON.stringify(join(base, "issues.json"))}, "utf8"));
else if (args[1] === "list") process.stdout.write("[]");
else process.stdout.write("{}");
`,
    { mode: 0o755 },
  );
  for (const f of ["orca", "kim"])
    writeFileSync(
      join(fake, f),
      `#!/usr/bin/env node\nprocess.stdout.write("{}");\n`,
      { mode: 0o755 },
    );
  const origin = join(base, "origin.git");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  const root = join(base, "repo");
  execFileSync("git", ["clone", "-q", origin, root], { stdio: "ignore" });
  git(root, "symbolic-ref", "HEAD", "refs/heads/main");
  writeFileSync(join(root, "README.md"), "the project\n");
  git(root, "add", "README.md");
  git(root, "commit", "-q", "-m", "start");
  git(root, "push", "-q", "origin", "main");
  mkdirSync(join(root, ".factory"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "backlog-test",
  repo: "me/backlog",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, "secret"))} },
};
`,
  );
  mkdirSync(join(base, "state"), { recursive: true });
  const stateFile = join(base, "state", "state.json");
  writeFileSync(
    stateFile,
    JSON.stringify({
      version: 1,
      items,
      ranking: [],
      line: "running",
      parallel: 3,
      kim: { id: "fac-backlog", cursor: 0 },
    }),
  );
  const env = {
    ...process.env,
    PATH: `${fake}:${process.env.PATH}`,
    FACTORY_ENGINE_HOME: engine,
    FACTORY_COMMAND: join(base, "bin", "factory"),
    FACTORY_LAUNCH_AGENTS: join(base, "LaunchAgents"),
    FACTORY_NO_RETRO: "1",
  };
  for (const k of ["FACTORY_SHARED", "FACTORY_PROJECT", "FACTORY_REPO"])
    delete env[k];
  const factory = (...args) => {
    const r = spawnSync(
      process.execPath,
      [join(import.meta.dirname, "factory.mjs"), ...args, "--project", root],
      { cwd: root, env, encoding: "utf8" },
    );
    assert.equal(r.status, 0, `factory ${args.join(" ")}: ${r.stderr}`);
    return r.stdout;
  };
  const state = () => JSON.parse(readFileSync(stateFile, "utf8"));
  return { factory, state };
}

const gh = (number, labels, body = "") => ({
  number,
  title: `Issue ${number}`,
  body,
  labels: ["factory", ...labels].map((name) => ({ name })),
});

test("after factory queue, kim push --dry-run carries the backlog in feed order, and no item is added", () => {
  const p = project(
    [
      gh(20, []),
      gh(21, ["screens"]),
      gh(22, ["factory-fix"]),
      gh(23, ["bug"]),
      gh(24, ["screens", "mockup-agreed"]),
      gh(25, ["bug"]),
    ],
    {
      i25: newItem({
        id: "i25",
        kind: "bug",
        title: "Issue 25",
        source: { issue: 25 },
      }),
    },
  );
  assert.deepEqual(
    JSON.parse(p.factory("kim", "push", "--dry-run")).backlog,
    [],
  );
  p.factory("queue");
  const snap = JSON.parse(p.factory("kim", "push", "--dry-run"));
  assert.deepEqual(
    snap.backlog.map((x) => [x.issue, x.kind]),
    [
      [23, "bug"],
      [22, "factory"],
      [20, "change"],
      [21, "change"],
      [24, "change"],
    ],
  );
  const by = Object.fromEntries(snap.backlog.map((x) => [x.issue, x]));
  assert.equal(by[21].screens, true);
  assert.equal(by[21].mockupAgreed, false);
  assert.equal(by[24].mockupAgreed, true);
  assert.equal(by[20].url, "https://github.com/me/backlog/issues/20");
  assert.equal(by[20].waits, null);
  assert.deepEqual(Object.keys(p.state().items), ["i25"]);
});
