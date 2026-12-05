// Issue #193: taking the factory label off an issue stops its running item before another session
// starts. Reconcile, and every point about to start a station session, reads the issue's labels:
// with the label gone the item records off-feed (its live session stopped, none started, held as
// a spec hold); with the label back reconcile records on-feed and runs the same station again.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { troubles } from "./machine.mjs";
import { writeRecord } from "./sessions.mjs";
import { FIVE_EXAMPLES, itemAt } from "./test-helpers.mjs";

const SUMMARY =
  "Taken off the feed: nothing runs until it is put back or dropped.";

// A fake gh and orca, first on the PATH of every factory command these tests run. gh reads each
// issue's labels from `labels.json` ({ "<n>": ["factory", ...] }) and fails every call while
// `down` exists; it logs its calls. orca logs its calls.
const bin = mkdtempSync(join(tmpdir(), "i193-bin-"));
const labelsFile = join(bin, "labels.json");
const downFile = join(bin, "down");
const ghLog = join(bin, "gh.log");
const orcaLog = join(bin, "orca.log");
writeFileSync(labelsFile, "{}");
writeFileSync(
  join(bin, "gh"),
  `#!/usr/bin/env node
const fs = require("node:fs");
const a = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(ghLog)}, JSON.stringify(a) + "\\n");
if (fs.existsSync(${JSON.stringify(downFile)})) { console.error("gh: could not connect to api.github.com"); process.exit(1); }
if (a[0] === "api" && a[1] === "graphql") { console.log(JSON.stringify({ data: { repository: { issues: { nodes: [] }, issue: { number: 1, title: "", blockedBy: { nodes: [] } } } } })); process.exit(0); }
const labels = JSON.parse(fs.readFileSync(${JSON.stringify(labelsFile)}, "utf8"));
if (a[0] === "issue" && a[1] === "view") {
  const n = a.slice(2).find((x, k, all) => String(Number(x)) === x && all[k - 1] !== "--repo");
  if (!labels[n]) { console.error("could not resolve to an issue " + n); process.exit(1); }
  console.log(JSON.stringify({ number: Number(n), state: "OPEN", title: "Issue " + n, body: ${JSON.stringify(FIVE_EXAMPLES)}, labels: labels[n].map((name) => ({ name })) }));
} else if (a[0] === "issue" && a[1] === "create") console.log("https://github.com/me/item-at/issues/77");
else console.log("[]");
`,
  { mode: 0o755 },
);
writeFileSync(
  join(bin, "orca"),
  `#!/bin/sh\necho "$@" >> ${JSON.stringify(orcaLog)}\necho '{}'\n`,
  { mode: 0o755 },
);
const PATH = process.env.PATH;
process.env.PATH = `${bin}:${PATH}`;

const children = [];
after(() => {
  for (const c of children) c.kill();
  process.env.PATH = PATH;
});

// A process that reads as a live session (sessions.mjs, isLive: its command names relay.mjs).
function liveSession() {
  const dir = mkdtempSync(join(tmpdir(), "i193-relay-"));
  const relay = join(dir, "relay.mjs");
  writeFileSync(relay, "setInterval(() => {}, 1000);\n");
  const child = spawn(process.execPath, [relay], { stdio: "ignore" });
  children.push(child);
  return child.pid;
}
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const exited = (pid) =>
  new Promise((resolve) => {
    const child = children.find((c) => c.pid === pid);
    if (!child || child.exitCode !== null || child.signalCode !== null)
      return resolve(!alive(pid) || child?.exitCode !== null);
    const t = setTimeout(() => resolve(false), 5000);
    child.once("exit", () => {
      clearTimeout(t);
      resolve(true);
    });
  });

const setLabels = (n, labels) => {
  const all = JSON.parse(readFileSync(labelsFile, "utf8"));
  all[n] = labels;
  writeFileSync(labelsFile, JSON.stringify(all));
};
const ghDown = (down) => {
  if (down) writeFileSync(downFile, "");
  else if (existsSync(downFile)) unlinkSync(downFile);
};
const read = (f) => (existsSync(f) ? readFileSync(f, "utf8") : "");
// The calls made from here on.
const mark = () => ({ gh: read(ghLog).length, orca: read(orcaLog).length });
const ghSince = (m) => read(ghLog).slice(m.gh);
const orcaSince = (m) => read(orcaLog).slice(m.orca);
const launches = (m) =>
  orcaSince(m)
    .split("\n")
    .filter((l) => l.startsWith("agent launch"));

let next = 72;
// An item at a station (itemAt), from issue #<n>, with no PR to read, and the guard installed
// so a session can be launched for it.
function at(station, { labels = ["factory"], item = {}, id } = {}) {
  const n = next++;
  setLabels(n, labels);
  const p = itemAt(station, {
    id: id ?? `i${n}`,
    item: { pr: null, ...item },
  });
  mkdirSync(join(p.dir, "engine", "bin"), { recursive: true });
  writeFileSync(join(p.dir, "engine", "bin", "guard.mjs"), "");
  return { ...p, n };
}
const session = (p, role) => {
  const pid = liveSession();
  writeRecord(join(p.dir, "state"), {
    item: p.id,
    role,
    station: p.state().station,
    pid,
    startedAt: new Date().toISOString(),
  });
  return pid;
};
const reconcile = (p) => p.run(p.root, "reconcile");
const events = (p, type) => p.state().history.filter((h) => h.event === type);

test("1. an item at contract whose issue lost the factory label: reconcile records off-feed, stops the session and holds it", async () => {
  const p = at("contract");
  const pid = session(p, "contract");
  setLabels(p.n, []);
  const m = mark();
  const r = reconcile(p);
  assert.equal(r.status, 0, r.stderr);
  const item = p.state();
  assert.equal(events(p, "off-feed").length, 1, JSON.stringify(item.history));
  assert.equal(item.station, "contract");
  assert.equal(item.waiting?.class, "spec");
  assert.equal(item.waiting?.reason, SUMMARY);
  assert.ok(await exited(pid), "the contract session is stopped");
  assert.deepEqual(launches(m), [], "no session starts");
  // Branch and workspace are kept.
  assert.equal(item.branch, `factory/${p.id}`);
  assert.equal(item.worktree, p.work);
  // A second reconcile records nothing more and starts nothing.
  reconcile(p);
  assert.equal(events(p, "off-feed").length, 1);
  assert.deepEqual(launches(m), []);
});

test("2. contract-ok from an item whose issue lost the label: it moves to build, off-feed is recorded and no build session starts", () => {
  const p = at("contract");
  setLabels(p.n, []);
  const m = mark();
  p.run(
    p.work,
    "event",
    p.id,
    "contract-ok",
    "--kind",
    "routine",
    "--size",
    "normal",
    "--detail",
    "1 scenarios",
  );
  const item = p.state();
  assert.equal(item.station, "build");
  assert.equal(events(p, "off-feed").length, 1, JSON.stringify(item.history));
  assert.equal(item.waiting?.class, "spec");
  assert.equal(item.waiting?.reason, SUMMARY);
  assert.deepEqual(launches(m), [], "no build session starts");
});

test("3. an item held by off-feed whose issue has the label again: reconcile records on-feed, clears the hold and runs the same station on the same branch", () => {
  const p = at("contract");
  setLabels(p.n, []);
  reconcile(p);
  assert.equal(events(p, "off-feed").length, 1);
  setLabels(p.n, ["factory"]);
  const m = mark();
  const r = reconcile(p);
  assert.equal(r.status, 0, r.stderr);
  const item = p.state();
  assert.equal(events(p, "on-feed").length, 1, JSON.stringify(item.history));
  assert.equal(item.waiting, null);
  assert.equal(item.station, "contract");
  assert.equal(item.branch, `factory/${p.id}`);
  assert.equal(item.worktree, p.work);
  const started = launches(m);
  assert.equal(started.length, 1, orcaSince(m));
  assert.match(started[0], new RegExp(`path:${p.work}`));
});

test("4. an item held by off-feed is dropped by a drop as today", () => {
  const p = at("build");
  setLabels(p.n, []);
  reconcile(p);
  assert.equal(events(p, "off-feed").length, 1);
  const r = p.run(p.root, "event", p.id, "drop", "--detail", "built by hand");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(p.state().station, "dropped");
});

test("7. gh can't read the labels when a session is about to start: none starts, no off-feed, and the next reconcile tries again", () => {
  const p = at("contract");
  const m = mark();
  ghDown(true);
  try {
    p.run(
      p.work,
      "event",
      p.id,
      "contract-ok",
      "--kind",
      "routine",
      "--size",
      "normal",
      "--detail",
      "1 scenarios",
    );
  } finally {
    ghDown(false);
  }
  assert.equal(p.state().station, "build");
  assert.deepEqual(launches(m), [], "no session starts on that pass");
  assert.equal(events(p, "off-feed").length, 0);
  // GitHub is back, and the issue still has its label: the next reconcile starts the build.
  const r = reconcile(p);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(events(p, "off-feed").length, 0);
  assert.equal(p.state().waiting, null);
  const started = launches(m);
  assert.equal(started.length, 1, orcaSince(m));
  assert.match(started[0], new RegExp(`path:${p.work}`));
});

test("8. an item whose issue keeps the factory label is unchanged by reconcile", async () => {
  const p = at("build");
  const pid = session(p, "builder");
  const was = p.state();
  const m = mark();
  const r = reconcile(p);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(p.state(), was);
  assert.ok(alive(pid), "its session still runs");
  assert.deepEqual(launches(m), []);
  // Its labels were read.
  // (The engine's gh wrapper may put `--repo <repo>` anywhere after `issue view`.)
  const views = ghSince(m)
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter((a) => a[0] === "issue" && a[1] === "view");
  assert.ok(
    views.some(
      (a) =>
        a
          .slice(2)
          .some((x, k, all) => x === String(p.n) && all[k - 1] !== "--repo") &&
        a.some(
          (x, k) => a[k - 1] === "--json" && x.split(",").includes("labels"),
        ),
    ),
    JSON.stringify(views),
  );
});

test("9. a private brief and a stage step have no labels read and are unchanged", () => {
  for (const source of [{ brief: true }, { stage: 39, step: 2 }]) {
    const p = at("build", { item: { source }, id: `b${next}` });
    session(p, "builder");
    const was = p.state();
    const m = mark();
    const r = reconcile(p);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(p.state(), was, JSON.stringify(source));
    assert.doesNotMatch(ghSince(m), /"issue","view"/, JSON.stringify(source));
  }
});

test("10. an item whose only incident is off-feed then on-feed has no trouble, so no retro", () => {
  const p = at("build");
  setLabels(p.n, []);
  reconcile(p);
  setLabels(p.n, ["factory"]);
  reconcile(p);
  assert.equal(events(p, "off-feed").length, 1);
  assert.equal(events(p, "on-feed").length, 1);
  assert.deepEqual(troubles({ ...p.state(), station: "done" }), []);
});

test("11. a done or dropped item whose issue has no factory label: reconcile records nothing", () => {
  for (const station of ["done", "dropped"]) {
    const p = at("contract", { labels: [], item: { station } });
    const was = p.state();
    const r = reconcile(p);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(p.state().history, was.history, station);
    assert.equal(events(p, "off-feed").length, 0, station);
  }
});

test("12. off-feed then on-feed from verify, ci and ci-fix: held at the station, then back at it with the hold cleared", () => {
  for (const station of ["verify", "ci", "ci-fix"]) {
    const p = at(station);
    setLabels(p.n, []);
    let r = reconcile(p);
    assert.equal(r.status, 0, r.stderr);
    let item = p.state();
    assert.equal(events(p, "off-feed").length, 1, station);
    assert.equal(item.station, station);
    assert.equal(item.waiting?.class, "spec", station);
    assert.equal(item.waiting?.reason, SUMMARY, station);
    setLabels(p.n, ["factory"]);
    const m = mark();
    r = reconcile(p);
    assert.equal(r.status, 0, r.stderr);
    item = p.state();
    assert.equal(events(p, "on-feed").length, 1, station);
    assert.equal(item.waiting, null, station);
    assert.equal(item.station, station);
    assert.equal(item.worktree, p.work, station);
    // The CI fixer runs again in the same workspace.
    if (station === "ci-fix") {
      const started = launches(m);
      assert.equal(started.length, 1, orcaSince(m));
      assert.match(started[0], new RegExp(`path:${p.work}`));
    }
  }
});
