// Taking the `factory` label off an issue (issue #193): its unfinished item is held where it is
// (`off-feed`), every live session of it is stopped and none is launched; putting the label back
// ends the hold (`on-feed`) and launches the station's session again. A queued item without the
// label is passed over by feed and refused by start. A gh that fails is "can't tell".
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { writeRecord } from "./sessions.mjs";
import { itemAt } from "./test-helpers.mjs";

// gh reads the labels from labels.json ({ "<n>": ["factory", ...] }), and fails while gh.down
// exists; orca logs every call to orca.log.
const bin = mkdtempSync(join(tmpdir(), "off-feed-bin-"));
const LABELS = join(bin, "labels.json");
const DOWN = join(bin, "gh.down");
// Each item's factory logs to its own file (its env, taken when it is made), so a session launched
// late by one test's background run never lands in the next test's log.
let ORCA_LOG = join(bin, "orca.log");
writeFileSync(
  join(bin, "gh"),
  `#!/usr/bin/env node
const fs = require("node:fs");
const a = process.argv.slice(2);
if (fs.existsSync(${JSON.stringify(DOWN)})) { console.error("gh: could not connect to api.github.com"); process.exit(1); }
if (a[0] === "issue" && a[1] === "view") {
  const n = a.find((x, k) => k > 1 && /^\\d+$/.test(x));
  let labels = {};
  try { labels = JSON.parse(fs.readFileSync(${JSON.stringify(LABELS)}, "utf8")); } catch {}
  console.log(JSON.stringify({ number: Number(n), state: "OPEN", labels: (labels[n] ?? []).map((name) => ({ name })) }));
} else console.log("[]");
`,
  { mode: 0o755 },
);
writeFileSync(
  join(bin, "orca"),
  `#!/bin/sh\necho "$@" >> "$OFF_FEED_ORCA_LOG"\necho '{}'\n`,
  { mode: 0o755 },
);
const PATH = process.env.PATH;
process.env.PATH = `${bin}:${PATH}`;

// Whether `ps` runs here: a session's sandbox can't, so whether a session is live can't be told.
const PS = !spawnSync("ps", ["-p", String(process.pid)]).error;
const children = [];
after(() => {
  for (const c of children) c.kill();
  process.env.PATH = PATH;
});

const labelled = (on) =>
  writeFileSync(
    LABELS,
    JSON.stringify({ 1: on ? ["factory", "bug"] : ["bug"] }),
  );
const ghDown = (down) =>
  down ? writeFileSync(DOWN, "") : rmSync(DOWN, { force: true });
const launches = () =>
  existsSync(ORCA_LOG)
    ? readFileSync(ORCA_LOG, "utf8")
        .split("\n")
        .filter((l) => l.startsWith("agent launch")).length
    : 0;

// An item (issue #1) at a station, with its label as given, and a live session of it.
function at(station, { on = true, session = true } = {}) {
  labelled(on);
  ORCA_LOG = join(mkdtempSync(join(tmpdir(), "off-feed-orca-")), "orca.log");
  writeFileSync(ORCA_LOG, "");
  process.env.OFF_FEED_ORCA_LOG = ORCA_LOG;
  const p = itemAt(station, { item: { pr: null } });
  mkdirSync(join(p.dir, "engine", "bin"), { recursive: true });
  writeFileSync(join(p.dir, "engine", "bin", "guard.mjs"), "");
  let child = null;
  if (session) {
    const dir = mkdtempSync(join(tmpdir(), "off-feed-relay-"));
    writeFileSync(join(dir, "relay.mjs"), "setInterval(() => {}, 1000);\n");
    child = spawn(process.execPath, [join(dir, "relay.mjs")], {
      stdio: "ignore",
    });
    children.push(child);
    writeRecord(join(p.dir, "state"), {
      item: p.id,
      role: "builder",
      station,
      pid: child.pid,
      startedAt: new Date().toISOString(),
    });
  }
  const alive = () => {
    if (!child) return false;
    try {
      process.kill(child.pid, 0);
      return child.exitCode === null && child.signalCode === null;
    } catch {
      return false;
    }
  };
  const events = (type) =>
    p.state().history.filter((h) => h.event === type).length;
  return { ...p, alive, events, beat: () => p.factory(p.root, "reconcile") };
}

const OFF = "Taken off the feed: nothing runs until it is put back or dropped.";

for (const station of ["contract", "build", "verify", "ci", "ci-fix"])
  test(`at ${station}: the label taken off holds the item there by off-feed and stops its session; put back, on-feed ends the hold at the same station`, async () => {
    const p = at(station);
    const workspace = p.state().worktree;
    labelled(false);
    p.beat();
    let item = p.state();
    assert.equal(item.station, station);
    assert.equal(item.waiting.reason, OFF);
    assert.equal(item.waiting.class, "spec");
    assert.equal(item.history.at(-1).event, "off-feed");
    assert.equal(p.events("blocked"), 0);
    assert.equal(item.worktree, workspace);
    assert.equal(launches(), 0, "no session is launched");
    await new Promise((r) => setTimeout(r, 300));
    if (PS) assert.equal(p.alive(), false, "its live session was stopped");
    // Recorded once while the label stays off.
    p.beat();
    assert.equal(p.events("off-feed"), 1);
    assert.equal(launches(), 0);
    labelled(true);
    p.beat();
    item = p.state();
    assert.equal(item.station, station);
    assert.equal(item.waiting, null);
    assert.equal(item.history.at(-1).event, "on-feed");
    assert.equal(item.worktree, workspace);
    if (["contract", "build", "ci-fix"].includes(station))
      assert.equal(launches(), 1, "the station's session is launched again");
    if (station === "ci") assert.equal(launches(), 0, "ci has no session");
  });

test("a label still there leaves the item byte for byte as it was, and its session running", () => {
  const p = at("build");
  const before = JSON.stringify(p.state());
  p.beat();
  assert.equal(JSON.stringify(p.state()), before);
  assert.equal(p.alive(), true);
  assert.equal(launches(), 0);
});

test("labels that can't be read record nothing and leave the session running", () => {
  const p = at("build");
  labelled(false);
  ghDown(true);
  try {
    const before = JSON.stringify(p.state());
    p.beat();
    assert.equal(JSON.stringify(p.state()), before);
    assert.equal(p.alive(), true);
  } finally {
    ghDown(false);
  }
});

test("contract-ok with the label gone moves the item to build, held by off-feed, with no builder", () => {
  const p = at("contract", { on: false, session: false });
  p.factory(p.root, "event", p.id, "contract-ok");
  const item = p.state();
  assert.equal(item.station, "build");
  assert.equal(item.waiting.reason, OFF);
  assert.equal(p.events("off-feed"), 1);
  assert.equal(launches(), 0);
});

test("contract-ok while gh is down moves the item to build with no builder; the next reconcile launches it", () => {
  const p = at("contract", { session: false });
  ghDown(true);
  try {
    p.factory(p.root, "event", p.id, "contract-ok");
  } finally {
    ghDown(false);
  }
  const item = p.state();
  assert.equal(item.station, "build");
  assert.equal(item.waiting, null);
  assert.equal(p.events("off-feed"), 0);
  assert.equal(launches(), 0);
  p.beat();
  assert.equal(launches(), 1, "the builder is launched once the label is read");
  assert.equal(p.state().noSession, undefined);
});

test("an item held by off-feed is dropped as any other", () => {
  const p = at("build", { on: false, session: false });
  p.beat();
  assert.equal(p.state().waiting.reason, OFF);
  p.factory(p.root, "event", p.id, "drop", "--detail", "not wanted");
  assert.equal(p.state().station, "dropped");
});

test("a brief item's labels are never read", () => {
  const p = at("build", { on: false, session: false });
  p.save({ source: { brief: "a private brief" } });
  const { waiting, history } = p.state();
  p.beat();
  assert.deepEqual(p.state().waiting, waiting);
  assert.deepEqual(p.state().history, history);
});
