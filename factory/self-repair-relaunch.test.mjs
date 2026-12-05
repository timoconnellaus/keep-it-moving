// The heartbeat relaunches a lost session (issue #127), and a stopped writer's uncommitted work is
// committed to the item's branch first (issue #267).
//
// Each test is an itemAt() project (test-helpers.mjs) with a stand-in `orca` that records every
// launch, a stand-in `gh` (issues read as open, a filed issue is #77) and a stand-in guard.

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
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
import { after, test } from "node:test";
import { writeRecord } from "./sessions.mjs";
import { itemAt } from "./test-helpers.mjs";
import { checkpoint } from "./workspace.mjs";

const git = (cwd, ...a) =>
  execFileSync("git", a, { cwd, encoding: "utf8", stdio: "pipe" }).trim();

function project(station, item = {}) {
  const aux = realpathSync(mkdtempSync(join(tmpdir(), "relaunch-")));
  const bin = join(aux, "bin");
  mkdirSync(bin);
  const orcaLog = join(aux, "orca.log");
  writeFileSync(
    join(bin, "orca"),
    `#!/bin/sh\necho "$*" >> ${JSON.stringify(orcaLog)}\necho '{}'\n`,
  );
  writeFileSync(
    join(bin, "gh"),
    `#!/bin/sh
case "$1 $2" in
  "issue create") echo "https://github.com/me/p/issues/77" ;;
  "issue view") echo '{"state":"OPEN"}' ;;
  *) echo '[]' ;;
esac
`,
  );
  chmodSync(join(bin, "orca"), 0o755);
  chmodSync(join(bin, "gh"), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  let p;
  try {
    p = itemAt(station, { item: { pr: null, ...item } });
  } finally {
    process.env.PATH = path;
  }
  const guard = join(p.dir, "engine", "bin", "guard.mjs");
  mkdirSync(join(p.dir, "engine", "bin"), { recursive: true });
  writeFileSync(guard, "");
  const run = (...a) => {
    process.env.PATH = `${bin}:${path}`;
    try {
      return p.factory(p.root, ...a);
    } finally {
      process.env.PATH = path;
    }
  };
  const launches = () =>
    existsSync(orcaLog)
      ? readFileSync(orcaLog, "utf8")
          .split("\n")
          .filter((l) => l.startsWith("agent launch")).length
      : 0;
  const stateFile = join(p.dir, "state", "state.json");
  const edit = (fn) => {
    const s = JSON.parse(readFileSync(stateFile, "utf8"));
    fn(s.items[p.id]);
    writeFileSync(stateFile, `${JSON.stringify(s, null, 2)}\n`);
  };
  const minutesAgo = (m) => new Date(Date.now() - m * 60_000).toISOString();
  return {
    ...p,
    beat: () => run("reconcile"),
    run,
    launches,
    edit,
    minutesAgo,
    noGuard: () => rmSync(guard),
  };
}

// A process that reads as a live session (sessions.mjs, isLive: its command names relay.mjs).
const children = [];
function liveSession() {
  const dir = mkdtempSync(join(tmpdir(), "relaunch-relay-"));
  const relay = join(dir, "relay.mjs");
  writeFileSync(relay, "setInterval(() => {}, 1000);\n");
  const child = spawn(process.execPath, [relay], { stdio: "ignore" });
  children.push(child);
  return child.pid;
}
after(() => {
  for (const c of children) c.kill();
});

const events = (p, type) =>
  p.state().history.filter((h) => h.event === type).length;

test("Given an item at build with no live session for two beats, when the heartbeat reconciles, then the builder is relaunched and the history says so", () => {
  const p = project("build");
  p.beat();
  assert.equal(p.launches(), 0, "the first beat only notes it");
  p.beat();
  assert.equal(p.launches(), 1, "the second beat relaunches it");
  const item = p.state();
  assert.equal(item.waiting ?? null, null, "a relaunch holds nothing");
  assert.equal(item.noSession.tries, 1);
  assert.match(
    item.history.findLast((h) => h.event === "relaunched").summary,
    /relaunched: nothing was running at build/,
  );
});

test("Given a relaunch 5 minutes ago whose session is gone again, when the heartbeat reconciles, then it waits; after 10 minutes it relaunches again", () => {
  const p = project("build");
  p.beat();
  p.beat();
  p.edit((i) => {
    i.noSession.lastTry = p.minutesAgo(5);
  });
  p.beat();
  assert.equal(p.launches(), 1, "no second relaunch within 10 minutes");
  assert.equal(p.state().waiting ?? null, null);
  p.edit((i) => {
    i.noSession.lastTry = p.minutesAgo(11);
  });
  p.beat();
  assert.equal(p.launches(), 2);
  assert.equal(p.state().noSession.tries, 2);
  // The third waits 20 minutes after the second.
  p.edit((i) => {
    i.noSession.lastTry = p.minutesAgo(15);
  });
  p.beat();
  assert.equal(p.launches(), 2);
});

test("Given three relaunches whose sessions were all lost, when the heartbeat reconciles after the last wait, then the item is held as a factory problem, not relaunched", () => {
  const p = project("build");
  p.beat();
  p.edit((i) => {
    i.noSession.tries = 3;
    i.noSession.lastTry = p.minutesAgo(41);
  });
  p.beat();
  assert.equal(p.launches(), 0);
  const item = p.state();
  assert.equal(item.waiting.class, "factory");
  assert.match(item.waiting.reason, /no session at build/);
  assert.deepEqual(item.waiting.issues, [77]);
  assert.match(item.history.at(-1).detail, /relaunched it 3 times/);
});

test("Given a relaunch that throws, when the heartbeat reconciles, then the item is held as a factory problem naming the error", () => {
  const p = project("build");
  p.noGuard();
  p.beat();
  p.beat();
  const item = p.state();
  assert.equal(item.waiting.class, "factory");
  assert.match(item.waiting.reason, /relaunching it failed/);
  assert.match(item.history.at(-1).detail, /guard isn't installed/);
});

test("Given an item waiting on the owner, when the heartbeat reconciles, then nothing is launched", () => {
  const p = project("build", {
    waiting: { reason: "a question", class: "product" },
  });
  p.beat();
  p.beat();
  assert.equal(p.launches(), 0);
  assert.equal(events(p, "relaunched"), 0);
});

test("Given a live session seen after a relaunch, when the heartbeat reconciles, then the note and its count clear", () => {
  const p = project("build");
  p.beat();
  p.beat();
  writeRecord(join(p.dir, "state"), {
    item: p.id,
    role: "builder",
    station: "build",
    pid: liveSession(),
    startedAt: new Date().toISOString(),
  });
  p.beat();
  assert.equal(p.state().noSession, undefined);
});

test("Given a builder session with uncommitted edits, when the next launch stops it, then the edits are committed to the item's branch and the history names the commit", () => {
  const p = project("build");
  writeRecord(join(p.dir, "state"), {
    item: p.id,
    role: "builder",
    station: "build",
    pid: liveSession(),
    startedAt: new Date().toISOString(),
  });
  const before = p.head();
  writeFileSync(join(p.work, "added.txt"), "new work\n");
  writeFileSync(join(p.work, ".design-finding-i1.md"), "a factory note\n");
  p.run("launch", p.id);
  assert.notEqual(p.head(), before, "a checkpoint commit was made");
  const files = git(p.work, "show", "--name-only", "--format=", "HEAD");
  assert.match(files, /added\.txt/);
  assert.doesNotMatch(files, /design-finding/);
  assert.match(
    git(p.work, "log", "-1", "--format=%s"),
    /^checkpoint: builder session stopped at build/,
  );
  const entry = p.state().history.findLast((h) => h.event === "checkpoint");
  assert.equal(entry.sha, git(p.work, "rev-parse", "HEAD"));
});

test("Given a clean workspace, when a checkpoint is taken, then no commit is made", () => {
  const p = project("build");
  const before = p.head();
  assert.equal(checkpoint(p.work, { role: "builder", station: "build" }), null);
  assert.equal(p.head(), before);
});

test("Given tracked edits and only factory notes untracked, when a checkpoint is taken, then the edits are committed and the notes stay untracked", () => {
  const p = project("build");
  const tracked = git(p.work, "ls-files").split("\n")[0];
  writeFileSync(join(p.work, tracked), "changed\n");
  writeFileSync(join(p.work, ".verify-detail-i1.md"), "note\n");
  const done = checkpoint(p.work, { role: "builder", station: "build" });
  assert.ok(done?.sha);
  assert.equal(git(p.work, "status", "--porcelain"), "?? .verify-detail-i1.md");
});

test("Given a commit that fails, when a checkpoint is taken, then it says why and nothing is thrown", () => {
  const p = project("build");
  const tracked = git(p.work, "ls-files").split("\n")[0];
  writeFileSync(join(p.work, tracked), "changed\n");
  writeFileSync(join(p.work, ".git", "index.lock"), "");
  const done = checkpoint(p.work, { role: "builder", station: "build" });
  assert.match(done?.error ?? "", /git/);
});
