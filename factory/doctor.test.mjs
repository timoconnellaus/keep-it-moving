// Issue #300: `factory doctor` checks the state's invariants (doctor.mjs `checkState`, pure), the
// heartbeat makes its safe repairs and logs each, a refused block files no issue, history entries
// stay in the order they won the lock, and `factory status` changes nothing.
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
import { doctorBeat } from "./cmd-heartbeat.mjs";
import { checkState, countRefusal, FEED_REFUSALS } from "./doctor.mjs";
import { apply, newItem } from "./machine.mjs";
import { appendHistory, inOrder, mergeState, update } from "./store.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const HOUR = 60 * 60_000;
const NOW = Date.parse("2026-12-06T12:00:00.000Z");
const iso = (ms) => new Date(ms).toISOString();

const item = (id, extra = {}) => ({
  ...newItem({ id, kind: "change", title: `Item ${id}` }),
  ...extra,
});
const state = (...items) => ({
  version: 1,
  items: Object.fromEntries(items.map((i) => [i.id, i])),
  ranking: [],
  line: "running",
  parallel: 1,
});
const entry = (at, event = "start", extra = {}) => ({
  at,
  event,
  station: "build",
  ...extra,
});

test("an entry earlier than the one before it is history out of order", () => {
  const s = state(
    item("i1", {
      station: "build",
      history: [
        entry("2026-12-06T10:00:00.000Z"),
        entry("2026-12-06T10:05:00.000Z", "built"),
        entry("2026-12-06T10:04:00.000Z", "verify-fail"),
      ],
    }),
  );
  const [f, ...rest] = checkState(s, { now: NOW });
  assert.equal(rest.length, 0);
  assert.equal(f.invariant, "history-order");
  assert.equal(f.detail, "history out of order: i1 at entry 2");
  assert.ok(f.repair);
});

test("a retro launched over an hour ago with no cause is stalled: relaunched once, then an issue", () => {
  const stalled = (retro) =>
    checkState(state(item("i1", { station: "done", retro })), { now: NOW });
  const first = stalled({ launchedAt: iso(NOW - 2 * HOUR), troubles: [] });
  assert.equal(first.length, 1);
  assert.equal(first[0].invariant, "retro-stalled");
  assert.match(first[0].repair, /relaunch/);
  const again = stalled({ launchedAt: iso(NOW - 2 * HOUR), relaunches: 1 });
  assert.match(again[0].repair, /factory-fix issue/);
  // Not yet an hour, finished, or already filed: nothing.
  assert.deepEqual(stalled({ launchedAt: iso(NOW - 30 * 60_000) }), []);
  assert.deepEqual(
    stalled({ launchedAt: iso(NOW - 2 * HOUR), cause: "none" }),
    [],
  );
  assert.deepEqual(
    stalled({ launchedAt: iso(NOW - 2 * HOUR), stalledIssue: 9 }),
    [],
  );
});

test("an open factory-fix issue naming an item whose history never names it is an orphan", () => {
  const named = item("i2", {
    station: "build",
    history: [
      entry(iso(NOW), "blocked", {
        hold: true,
        class: "factory",
        issues: [41],
      }),
    ],
  });
  const s = state(item("i1", { station: "build" }), named);
  const body = (id) =>
    `The build session on factory item ${id} was blocked by the factory itself, not by the item.`;
  const github = {
    fixIssues: [
      { number: 40, body: body("i1") },
      { number: 41, body: body("i2") },
      { number: 42, body: body("i999") },
    ],
    issues: {},
  };
  const found = checkState(s, { github, now: NOW });
  assert.deepEqual(
    found.map((f) => f.detail),
    ["orphan hold issue #40 for i1"],
  );
});

test("a hold waiting on an open issue without the factory label will never be fed", () => {
  const held = (issues) =>
    item("i1", {
      station: "build",
      waiting: { reason: "factory problem", class: "factory", issues },
    });
  const github = {
    fixIssues: [],
    issues: {
      7: { state: "OPEN", labels: [{ name: "factory-fix" }] },
      8: { state: "OPEN", labels: [{ name: "factory" }] },
      9: { state: "CLOSED", labels: [] },
    },
  };
  const found = checkState(state(held([7, 8, 9])), { github, now: NOW });
  assert.deepEqual(
    found.map((f) => [f.invariant, f.detail]),
    [["unfed-hold", "hold on #7 will never be fed"]],
  );
  // Without GitHub, those checks wait.
  assert.deepEqual(checkState(state(held([7])), { now: NOW }), []);
});

test("a blocked or gate entry without hold or class is reported", () => {
  const s = state(
    item("i1", {
      station: "build",
      history: [
        entry(iso(NOW), "blocked", { hold: true, class: "spec" }),
        entry(iso(NOW), "blocked"),
        entry(iso(NOW), "mockup-ready", { hold: true }),
      ],
    }),
  );
  assert.deepEqual(
    checkState(s, { now: NOW }).map((f) => [f.invariant, f.detail]),
    [
      ["hold-unclassed", "blocked entry 1 of i1 has no hold and class"],
      ["hold-unclassed", "mockup-ready entry 2 of i1 has no class"],
    ],
  );
});

test("a queued item feed refused on three beats is a finding; refusals in one beat count once", () => {
  let i = item("i1");
  i = { ...i, feedRefused: countRefusal(i, "no examples", NOW) };
  i = { ...i, feedRefused: countRefusal(i, "no examples", NOW + 10_000) };
  assert.equal(i.feedRefused.beats, 1);
  for (let k = 1; k < FEED_REFUSALS; k++)
    i = {
      ...i,
      feedRefused: countRefusal(i, "no examples", NOW + k * 5 * 60_000),
    };
  assert.equal(i.feedRefused.beats, FEED_REFUSALS);
  const [f] = checkState(state(i), { now: NOW });
  assert.equal(f.invariant, "feed-refused");
  assert.match(f.detail, /no examples/);
  // Held, it waits on the coordinator with the refusal, and feed's count starts again.
  const held = apply(i, { type: "feed-refused", detail: "no examples" });
  assert.equal(held.waiting.class, "spec");
  assert.match(held.waiting.reason, /feed refuses it: no examples/);
  assert.equal(held.history.at(-1).hold, true);
  assert.deepEqual(checkState(state(held), { now: NOW }), []);
});

test("a consistent state has no findings, and each finding has its four fields", () => {
  assert.deepEqual(
    checkState(state(item("i1", { history: [entry(iso(NOW))] })), {
      now: NOW,
    }),
    [],
  );
  const [f] = checkState(
    state(
      item("i1", {
        station: "build",
        history: [entry(iso(NOW)), entry(iso(NOW - 1))],
      }),
    ),
    { now: NOW },
  );
  assert.deepEqual(Object.keys(f).sort(), [
    "detail",
    "invariant",
    "item",
    "repair",
  ]);
});

test("history appended under the lock stays in the order it landed", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "doctor-store-")));
  const was = process.env.FACTORY_SHARED;
  process.env.FACTORY_SHARED = dir;
  try {
    const s = state(
      item("i1", { station: "build", history: [entry(iso(NOW))] }),
    );
    writeFileSync(join(dir, "state.json"), JSON.stringify(s));
    // An event applied before another writer won the lock, written after it.
    update((d) => {
      d.items.i1.history.push(entry(iso(NOW - 5000), "built"));
    });
    appendHistory("i1", entry(iso(NOW - 9000), "checkpoint"));
    const h = JSON.parse(readFileSync(join(dir, "state.json"), "utf8")).items.i1
      .history;
    assert.deepEqual(
      h.map((e) => e.event),
      ["start", "built", "checkpoint"],
    );
    for (let k = 1; k < h.length; k++)
      assert.ok(h[k].at >= h[k - 1].at, `entry ${k} is in order`);
    assert.deepEqual(
      checkState({ items: { i1: { ...s.items.i1, history: h } } }),
      [],
    );
  } finally {
    if (was === undefined) delete process.env.FACTORY_SHARED;
    else process.env.FACTORY_SHARED = was;
  }
  // A save's merge: what this process added goes after what the file has, in order too.
  const base = state(item("i1", { history: [entry(iso(NOW))] }));
  const mine = structuredClone(base);
  mine.items.i1.history.push(entry(iso(NOW + 1000), "built"));
  const disk = structuredClone(base);
  disk.items.i1.history.push(entry(iso(NOW + 2000), "checkpoint"));
  const merged = mergeState(base, mine, disk).items.i1.history;
  assert.deepEqual(
    merged.map((e) => e.event),
    ["start", "checkpoint", "built"],
  );
  assert.equal(merged[2].at, iso(NOW + 2000));
  assert.deepEqual(
    inOrder([entry(iso(NOW)), entry(iso(NOW + 1))], 0)[1].at,
    iso(NOW + 1),
  );
});

test("the heartbeat's doctor relaunches a stalled retro once, logged, then files one issue", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "doctor-beat-")));
  const was = {
    shared: process.env.FACTORY_SHARED,
    retro: process.env.FACTORY_NO_RETRO,
  };
  process.env.FACTORY_SHARED = dir;
  delete process.env.FACTORY_NO_RETRO;
  const file = join(dir, "state.json");
  const read = () => JSON.parse(readFileSync(file, "utf8"));
  try {
    const old = iso(Date.now() - 2 * HOUR);
    writeFileSync(
      file,
      JSON.stringify(
        state(
          item("i1", {
            station: "done",
            history: [entry(old, "merged")],
            retro: { launchedAt: old, troubles: ["1 CI fix"] },
          }),
          item("i2", {
            feedRefused: { text: "no examples", beats: 3, at: old },
          }),
        ),
      ),
    );
    const launched = [];
    const filed = [];
    const deps = {
      read: () => ({ github: null, error: "offline" }),
      relaunch: (s, i) => {
        launched.push(i.id);
        s.retroWorktree = "/tmp/retro";
        return {
          ...i,
          retro: {
            launchedAt: new Date().toISOString(),
            troubles: ["1 CI fix"],
          },
        };
      },
      fileIssue: (i) => (filed.push(i.id), 77),
    };
    doctorBeat(deps);
    let s = read();
    assert.deepEqual(launched, ["i1"]);
    assert.equal(s.items.i1.retro.relaunches, 1);
    assert.equal(s.retroWorktree, "/tmp/retro");
    assert.equal(s.items.i1.history.at(-1).event, "doctor");
    assert.match(s.items.i1.history.at(-1).detail, /relaunched/);
    // The unfeedable queued item now waits on the coordinator, with the refusal.
    assert.equal(s.items.i2.waiting.class, "spec");
    assert.match(s.items.i2.waiting.reason, /feed refuses it: no examples/);
    // A beat soon after does nothing more.
    doctorBeat(deps);
    assert.deepEqual(launched, ["i1"]);
    assert.deepEqual(filed, []);
    // The relaunch stalls too: one issue, named in the history, and not again.
    s = read();
    s.items.i1.retro.launchedAt = iso(Date.now() - 2 * HOUR);
    writeFileSync(file, JSON.stringify(s));
    doctorBeat(deps);
    doctorBeat(deps);
    s = read();
    assert.deepEqual(launched, ["i1"]);
    assert.deepEqual(filed, ["i1"]);
    assert.equal(s.items.i1.retro.stalledIssue, 77);
    assert.deepEqual(s.items.i1.history.at(-1).issues, [77]);
    assert.deepEqual(checkState(s), []);
  } finally {
    if (was.shared === undefined) delete process.env.FACTORY_SHARED;
    else process.env.FACTORY_SHARED = was.shared;
    if (was.retro !== undefined) process.env.FACTORY_NO_RETRO = was.retro;
  }
});

test("while the line is stopped, the heartbeat's doctor prints its findings and repairs nothing", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "doctor-stopped-")));
  const was = {
    shared: process.env.FACTORY_SHARED,
    retro: process.env.FACTORY_NO_RETRO,
  };
  process.env.FACTORY_SHARED = dir;
  delete process.env.FACTORY_NO_RETRO;
  const file = join(dir, "state.json");
  const logged = [];
  const log = console.log;
  try {
    const old = iso(Date.now() - 2 * HOUR);
    const stalled = (id, retro) =>
      item(id, {
        station: "done",
        history: [entry(old, "merged")],
        retro: { launchedAt: old, troubles: ["1 CI fix"], ...retro },
      });
    for (const line of [
      "stopped: the owner's word",
      "stopped by the engine check (abc1234): the installed engine stays",
    ]) {
      const before = JSON.stringify(
        {
          ...state(
            stalled("i1"),
            stalled("i3", { relaunches: 1 }),
            item("i2", {
              feedRefused: { text: "no examples", beats: 3, at: old },
            }),
          ),
          line,
        },
        null,
        2,
      );
      writeFileSync(file, before);
      const touched = [];
      console.log = (...a) => logged.push(a.join(" "));
      const findings = doctorBeat({
        read: () => ({ github: null, error: "offline" }),
        relaunch: (_s, i) => (touched.push(`relaunch ${i.id}`), i),
        fileIssue: (i) => (touched.push(`issue ${i.id}`), 77),
      });
      console.log = log;
      assert.deepEqual(findings.map((f) => `${f.invariant} ${f.item}`).sort(), [
        "feed-refused i2",
        "retro-stalled i1",
        "retro-stalled i3",
      ]);
      assert.deepEqual(touched, [], "nothing launched or filed");
      assert.equal(readFileSync(file, "utf8"), before, "no item changed");
      assert.ok(logged.some((l) => /^doctor: feed refused i2/.test(l)));
      assert.ok(
        logged.some((l) => /no repairs while the line is stopped/.test(l)),
      );
    }
  } finally {
    console.log = log;
    if (was.shared === undefined) delete process.env.FACTORY_SHARED;
    else process.env.FACTORY_SHARED = was.shared;
    if (was.retro !== undefined) process.env.FACTORY_NO_RETRO = was.retro;
  }
});

// A project with its state, a stand-in gh that logs each call (and files issue #501), and a way
// to run `factory` in it.
function project(items) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "doctor-cli-")));
  const root = join(base, "repo");
  mkdirSync(join(root, ".factory"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "doctor",
  repo: "me/doctor",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, ".home"))} },
};
`,
  );
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root });
  execFileSync(
    "git",
    [
      "-c",
      "user.email=f@x",
      "-c",
      "user.name=f",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "start",
    ],
    { cwd: root },
  );
  mkdirSync(join(base, "state"), { recursive: true });
  const file = join(base, "state", "state.json");
  writeFileSync(file, JSON.stringify(state(...items), null, 2));
  const bin = join(base, "bin");
  mkdirSync(bin);
  const log = join(base, "gh.log");
  writeFileSync(
    join(bin, "gh"),
    `#!${process.execPath}
const args = process.argv.slice(2);
require("node:fs").appendFileSync(${JSON.stringify(log)}, args.join(" ") + "\\n");
if (args[0] === "issue" && args[1] === "create") { console.log("https://github.com/me/doctor/issues/501"); process.exit(0); }
if (args[0] === "issue" && args[1] === "list") { console.log("[]"); process.exit(0); }
if (args[0] === "issue" && args[1] === "view") { console.log(JSON.stringify({ state: "OPEN", labels: [] })); process.exit(0); }
console.log("[]");
`,
    { mode: 0o755 },
  );
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("FACTORY_")),
  );
  env.FACTORY_ENGINE_HOME = join(base, "engine");
  env.PATH = `${bin}:${process.env.PATH}`;
  const factory = (...args) =>
    spawnSync(process.execPath, [FACTORY, ...args, "--project", root], {
      cwd: base,
      env,
      encoding: "utf8",
    });
  const calls = () => {
    try {
      return readFileSync(log, "utf8").trim().split("\n").filter(Boolean);
    } catch {
      return [];
    }
  };
  return { base, file, factory, calls, raw: () => readFileSync(file, "utf8") };
}

test("factory doctor prints each finding and exits 1, or says the state is consistent", () => {
  const bad = project([
    item("i1", {
      station: "build",
      history: [entry(iso(NOW)), entry(iso(NOW - 60_000), "built")],
    }),
  ]);
  const r = bad.factory("doctor");
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stdout, /history out of order: i1 at entry 1/);
  assert.match(r.stdout, /repair: /);
  const good = project([item("i1", { history: [entry(iso(NOW))] })]);
  const ok = good.factory("doctor");
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.stdout.trim(), "state is consistent");
});

test("factory doctor --json prints the findings and changes nothing", () => {
  const p = project([
    item("i1", {
      station: "build",
      history: [entry(iso(NOW)), entry(iso(NOW - 60_000), "built")],
    }),
    item("i2", {
      station: "done",
      worktree: "/nowhere/i2",
      bounces: 2,
      history: [entry(iso(NOW), "merged")],
      retro: { launchedAt: iso(Date.now() - 2 * HOUR) },
    }),
  ]);
  const before = p.raw();
  const r = p.factory("doctor", "--json");
  assert.equal(r.status, 0, r.stderr);
  const found = JSON.parse(r.stdout);
  assert.ok(Array.isArray(found));
  assert.deepEqual(found.map((f) => f.invariant).sort(), [
    "history-order",
    "retro-stalled",
  ]);
  for (const f of found)
    assert.deepEqual(Object.keys(f).sort(), [
      "detail",
      "invariant",
      "item",
      "repair",
    ]);
  assert.equal(p.raw(), before);
});

test("factory status changes no state: no cleanup, retro or push", () => {
  const p = project([
    item("i1", {
      station: "done",
      worktree: "/nowhere/i1",
      bounces: 1,
      history: [entry(iso(NOW), "merged")],
    }),
  ]);
  const before = p.raw();
  const r = p.factory("status");
  assert.equal(r.status, 0, r.stderr);
  const one = p.factory("status", "i1");
  assert.equal(one.status, 0, one.stderr);
  assert.equal(p.raw(), before);
});

const factoryBlock = (p, id) =>
  p.factory(
    "event",
    id,
    "blocked",
    "--class",
    "factory",
    "--summary",
    "The sandbox refuses the browser.",
    "--prevent",
    "a sandbox test",
    "--no-launch",
  );

test("a factory block the machine refuses files no issue", () => {
  const p = project([
    item("i1", { station: "done", history: [entry(iso(NOW), "merged")] }),
  ]);
  const r = factoryBlock(p, "i1");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /refused/);
  assert.deepEqual(
    p.calls().filter((c) => c.startsWith("issue create")),
    [],
  );
});

test("a factory block the machine accepts files exactly one issue, named in its history", () => {
  const p = project([
    item("i1", { station: "build", history: [entry(iso(NOW))] }),
  ]);
  const r = factoryBlock(p, "i1");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(p.calls().filter((c) => c.startsWith("issue create")).length, 1);
  const i1 = JSON.parse(p.raw()).items.i1;
  assert.deepEqual(i1.history.at(-1).issues, [501]);
  assert.deepEqual(i1.waiting.issues, [501]);
});
