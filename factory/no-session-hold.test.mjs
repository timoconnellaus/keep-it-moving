// The heartbeat's no-session check (i185): an item at a station with a session, not held, with no
// live session of its role, is noted at one beat and relaunched at the next (issue #127). No guard
// is installed here, so a relaunch fails and the item is held as a factory problem at that beat.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { writeRecord } from "./sessions.mjs";
import { itemAt } from "./test-helpers.mjs";

// A fake gh and orca, first on the PATH of every factory command the tests run: gh files issue
// #77 and logs its calls; anything else reads as nothing. With NO_SESSION_CLOSED set, an issue
// reads as closed with no labels, as an item's issue is once it has merged.
const bin = mkdtempSync(join(tmpdir(), "no-session-bin-"));
const log = join(bin, "gh.log");
const GH = `#!/usr/bin/env node
require("node:fs").appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + "\\n");
const a = process.argv.slice(2);
if (a[0] === "issue" && a[1] === "create") process.stdout.write("https://github.com/me/p/issues/77\\n");
else if (a[0] === "issue" && a[1] === "view" && process.env.NO_SESSION_CLOSED) process.stdout.write(JSON.stringify({ state: "CLOSED", labels: [] }));
else if (a[0] === "issue" && a[1] === "view") process.stdout.write(JSON.stringify({ state: "OPEN" }));
else process.stdout.write("[]");
`;
writeFileSync(join(bin, "gh"), GH, { mode: 0o755 });
writeFileSync(join(bin, "orca"), "#!/bin/sh\necho '{}'\n", { mode: 0o755 });
const PATH = process.env.PATH;
process.env.PATH = `${bin}:${PATH}`;

// A process that reads as a live session (sessions.mjs, isLive: its command names relay.mjs).
const children = [];
function liveSession() {
  const dir = mkdtempSync(join(tmpdir(), "no-session-relay-"));
  const relay = join(dir, "relay.mjs");
  writeFileSync(relay, "setInterval(() => {}, 1000);\n");
  const child = spawn(process.execPath, [relay], { stdio: "ignore" });
  children.push(child);
  return child.pid;
}
after(() => {
  for (const c of children) c.kill();
  process.env.PATH = PATH;
});

// itemAt installs a stand-in guard so a launch works; these items have none, so a relaunch fails.
const at = (station, item = {}) => {
  const p = itemAt(station, { item: { pr: null, ...item } });
  rmSync(join(p.dir, "engine", "bin", "guard.mjs"));
  return p;
};
const beat = (p) => p.factory(p.root, "reconcile");
// The item's three relaunches (issue #127) tried, the last over 40 minutes ago.
function spendRelaunches(p) {
  const file = join(p.dir, "state", "state.json");
  const s = JSON.parse(readFileSync(file, "utf8"));
  s.items[p.id].noSession = {
    ...s.items[p.id].noSession,
    tries: 3,
    lastTry: new Date(Date.now() - 41 * 60_000).toISOString(),
  };
  writeFileSync(file, JSON.stringify(s, null, 2));
}
const holds = (p) =>
  p.state().history.filter((h) => h.event === "blocked").length;

test("an item at contract with no session is noted at one beat and held as a factory problem at the next", () => {
  const p = at("contract");
  beat(p);
  assert.equal(p.state().waiting, null);
  assert.equal(p.state().noSession.station, "contract");
  assert.equal(holds(p), 0);
  beat(p);
  const item = p.state();
  assert.equal(item.station, "contract");
  assert.equal(item.waiting.class, "factory");
  assert.match(item.waiting.reason, /no session at contract/);
  assert.deepEqual(item.waiting.issues, [77]);
  assert.equal(holds(p), 1);
  assert.equal(item.noSession, undefined);
  // A third beat leaves the hold as it is.
  beat(p);
  assert.equal(holds(p), 1);
});

test("a live session of the item's role clears the note, and holds nothing", () => {
  const p = at("contract");
  beat(p);
  assert.ok(p.state().noSession);
  writeRecord(join(p.dir, "state"), {
    item: p.id,
    role: "contract",
    station: "contract",
    pid: liveSession(),
    startedAt: new Date().toISOString(),
  });
  beat(p);
  beat(p);
  assert.equal(p.state().waiting, null);
  assert.equal(p.state().noSession, undefined);
  assert.equal(holds(p), 0);
});

test("an item already held keeps its hold, and one at ci is never held by the check", () => {
  const held = at("build", {
    waiting: { reason: "blocked: a question", class: "product" },
  });
  const was = held.state();
  beat(held);
  beat(held);
  assert.deepEqual(held.state().waiting, was.waiting);
  assert.equal(held.state().history.length, was.history.length);

  const ci = at("ci");
  beat(ci);
  beat(ci);
  assert.equal(ci.state().waiting, null);
  assert.equal(ci.state().noSession, undefined);
});

test("a failure to file the fix issue still holds the item, and the reconcile succeeds", () => {
  const p = at("build");
  beat(p);
  spendRelaunches(p);
  writeFileSync(join(bin, "gh"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  try {
    beat(p);
  } finally {
    // Back to the fake that files #77, for the other tests.
    writeFileSync(join(bin, "gh"), GH, { mode: 0o755 });
  }
  assert.equal(p.state().waiting.class, "factory");
  assert.match(p.state().waiting.reason, /no session at build/);
});

test("an item at verify is not held while the engine's scenario run is alive, and its run is relaunched once it is gone", () => {
  const p = at("verify");
  const mark = join(p.dir, "hidden", "runs", `${p.id}.verify-run.json`);
  mkdirSync(dirname(mark), { recursive: true });
  writeFileSync(mark, JSON.stringify({ pid: liveSession() }));
  beat(p);
  beat(p);
  assert.equal(p.state().waiting, null);
  assert.equal(p.state().noSession, undefined);
  assert.equal(holds(p), 0);
  // The run's process is gone (a pid that has exited): the second beat starts the run again.
  writeFileSync(
    mark,
    JSON.stringify({ pid: spawnSync(process.execPath, ["-e", ""]).pid }),
  );
  beat(p);
  assert.equal(p.state().waiting, null);
  beat(p);
  assert.equal(p.state().waiting, null);
  assert.match(
    p.state().history.findLast((h) => h.event === "relaunched")?.summary ?? "",
    /nothing was running at verify/,
  );
  assert.equal(holds(p), 0);
});

test("a live session of another role does not keep an item from being held", () => {
  const p = at("contract");
  writeRecord(join(p.dir, "state"), {
    item: p.id,
    role: "builder",
    station: "build",
    pid: liveSession(),
    startedAt: new Date().toISOString(),
  });
  beat(p);
  assert.equal(p.state().noSession.station, "contract");
  beat(p);
  assert.equal(p.state().waiting.class, "factory");
  assert.match(p.state().waiting.reason, /no session at contract/);
  assert.equal(holds(p), 1);
});

// origin/main gets an engine (a factory/ folder) whose tests fail (no test:factory script), or
// loses it again: with it, the installed engine is behind main's and no session starts.
function mainEngine(p, present) {
  const clone = mkdtempSync(join(tmpdir(), "no-session-main-"));
  const git = (...a) =>
    spawnSync("git", a, { cwd: clone, encoding: "utf8", stdio: "pipe" });
  git("clone", "-q", p.origin, ".");
  git("checkout", "-q", "main");
  if (present) {
    mkdirSync(join(clone, "factory"), { recursive: true });
    writeFileSync(join(clone, "factory", "engine.mjs"), "export {};\n");
  } else git("rm", "-q", "-r", "factory");
  git("add", ".");
  git(
    "-c",
    "user.email=f@example.com",
    "-c",
    "user.name=f",
    "commit",
    "-q",
    "-m",
    present ? "engine" : "no engine",
  );
  const push = git("push", "-q", "origin", "main");
  assert.equal(push.status, 0, push.stderr);
}

test("an item with no session is not held while the engine is behind main's, and is held once it isn't", () => {
  const p = at("build");
  mainEngine(p, true);
  beat(p);
  assert.ok(p.state().waiting == null);
  beat(p);
  beat(p);
  let item = p.state();
  assert.ok(
    item.waiting == null,
    "held while the stale engine starts no session",
  );
  assert.equal(item.noSession, undefined);
  assert.equal(holds(p), 0);
  // The engine is no longer behind: the item has no session, so two beats hold it.
  mainEngine(p, false);
  beat(p);
  assert.equal(p.state().noSession.station, "build");
  beat(p);
  item = p.state();
  assert.equal(item.waiting.class, "factory");
  assert.match(item.waiting.reason, /no session at build/);
  assert.equal(holds(p), 1);
});

// An item merged with trouble, waiting at retro (README.md, "Retros").
function atRetro() {
  const p = at("ci");
  const file = join(p.dir, "state", "state.json");
  const s = JSON.parse(readFileSync(file, "utf8"));
  s.items[p.id] = { ...s.items[p.id], station: "retro", bounces: 1 };
  writeFileSync(file, JSON.stringify(s, null, 2));
  return p;
}

test("an item at retro with no retro session is noted, then held for the coordinator, never relaunched or done", () => {
  const p = atRetro();
  beat(p);
  assert.equal(p.state().station, "retro");
  assert.equal(p.state().waiting, null);
  assert.equal(p.state().noSession.station, "retro");
  beat(p);
  const item = p.state();
  assert.equal(item.station, "retro");
  assert.equal(item.waiting.class, "spec");
  assert.match(item.waiting.reason, /retro not recorded/);
  assert.equal(item.noSession, undefined);
  assert.equal(holds(p), 1);
  beat(p);
  assert.equal(p.state().station, "retro");
  assert.equal(holds(p), 1);
});

test("a live retro session keeps an item at retro from being held", () => {
  const p = atRetro();
  writeRecord(join(p.dir, "state"), {
    item: p.id,
    role: "retro",
    station: "retro",
    pid: liveSession(),
    startedAt: new Date().toISOString(),
  });
  beat(p);
  beat(p);
  assert.equal(p.state().waiting, null);
  assert.equal(p.state().noSession, undefined);
});

test("an item at retro whose issue closed at the merge, with no factory label, is not taken off the feed, and is held as retro not recorded at the second beat", () => {
  process.env.NO_SESSION_CLOSED = "1"; // read when the item's factory command is made
  const p = atRetro();
  try {
    beat(p);
    assert.equal(p.state().station, "retro");
    assert.equal(p.state().waiting, null);
    beat(p);
    const item = p.state();
    assert.equal(item.station, "retro");
    assert.equal(item.waiting.class, "spec");
    assert.match(item.waiting.reason, /retro not recorded/);
    assert.ok(!item.history.some((h) => h.event === "off-feed"));
  } finally {
    delete process.env.NO_SESSION_CLOSED;
  }
});
