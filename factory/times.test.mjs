// Issue #134: each station's time split into working, waiting for the owner, waiting for a slot
// and idle; how long the owner took to answer each product hold; and the measures' `time`.
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import { apply, holdsOf, newItem } from "./machine.mjs";
import { measures } from "./measures.mjs";
import {
  keepSessions,
  noteNoRoom,
  readTimes,
  recordAtStation,
  recordTime,
  sessionsFor,
  stationTimes,
} from "./times.mjs";

const T0 = Date.parse("2026-12-04T00:00:00.000Z");
const MIN = 60_000;
const t = (m) => new Date(T0 + m * MIN).toISOString();
const A = "a1b2c3d4e5f6";

// Applies events with the clock at each one's minute: [minute, event].
function at(item, ...steps) {
  mock.timers.enable({ apis: ["Date"], now: T0 });
  try {
    return steps.reduce((i, [m, e]) => {
      mock.timers.setTime(T0 + m * MIN);
      return apply(i, typeof e === "string" ? { type: e } : e);
    }, queuedAt0(item));
  } finally {
    mock.timers.reset();
  }
}

const queuedAt0 = (i) => ({
  ...i,
  history: i.history.map((h) => ({ ...h, at: new Date(T0).toISOString() })),
});
const item = (id = "i1", extra = {}) =>
  newItem({ id, kind: "change", title: id, source: { issue: 1 }, ...extra });

test("a station's time is idle when nothing else is recorded", () => {
  const i = at(item(), [0, "start"], [10, "contract-ok"]);
  const s = stationTimes(i, [], { now: T0 + 25 * MIN });
  assert.deepEqual(s.contract, {
    working: 0,
    owner: 0,
    slot: 0,
    idle: 10 * MIN,
  });
  assert.deepEqual(s.build, {
    working: 0,
    owner: 0,
    slot: 0,
    idle: 15 * MIN,
  });
});

test("spans count as working and slot at their station; the rest is idle", () => {
  const i = at(
    item(),
    [0, "start"],
    [1, "contract-ok"],
    [2, { type: "built", sha: A, pr: 9 }],
  );
  const spans = [
    { kind: "slot", station: "verify", from: t(2), to: t(12) },
    { kind: "working", station: "verify", from: t(12), to: t(17) },
  ];
  const s = stationTimes(i, spans, { now: T0 + 17 * MIN });
  assert.deepEqual(s.verify, {
    working: 5 * MIN,
    owner: 0,
    slot: 10 * MIN,
    idle: 0,
  });
});

test("an open product hold is the owner's time, to now; a factory or spec hold is idle", () => {
  const product = at(
    item(),
    [0, "start"],
    [1, "contract-ok"],
    [2, { type: "blocked", class: "product", detail: "which?" }],
  );
  assert.equal(
    stationTimes(product, [], { now: T0 + 32 * MIN }).build.owner,
    30 * MIN,
  );
  const factory = at(
    item(),
    [0, "start"],
    [1, "contract-ok"],
    [2, { type: "blocked", class: "factory", detail: "broke" }],
  );
  const f = stationTimes(factory, [], { now: T0 + 32 * MIN }).build;
  assert.equal(f.owner, 0);
  assert.equal(f.idle, 31 * MIN);
});

test("the hold's class as last reclassed, and a reclass doesn't end it", () => {
  const i = at(
    item(),
    [0, "start"],
    [1, "contract-ok"],
    [2, { type: "blocked", class: "factory", detail: "broke" }],
    [5, { type: "reclass", class: "product" }],
    [12, { type: "resolve", detail: "do it this way" }],
  );
  const s = stationTimes(i, [], { now: T0 + 20 * MIN }).build;
  assert.equal(s.owner, 10 * MIN);
  assert.equal(s.idle, 9 * MIN);
});

test("a session works from its start to its end, the item leaving, or now", () => {
  const i = at(
    item(),
    [0, "start"],
    [1, "contract-ok"],
    [20, { type: "built", sha: A, pr: 9 }],
  );
  const sessions = [
    { station: "build", startedAt: t(1), endedAt: t(6) },
    { station: "build", startedAt: t(7) }, // still alive: to when the item left build
    { station: "verify", startedAt: t(21) }, // still alive and there: to now
  ];
  const s = stationTimes(i, [], { now: T0 + 30 * MIN, sessions });
  assert.equal(s.build.working, 5 * MIN + 13 * MIN);
  assert.equal(s.build.idle, 1 * MIN);
  assert.equal(s.verify.working, 9 * MIN);
  assert.equal(s.verify.idle, 1 * MIN);
});

test("a finished station isn't counted, and idle never goes below 0", () => {
  const i = at(item(), [0, "start"], [1, "contract-ok"], [3, "drop"]);
  const s = stationTimes(
    i,
    [{ kind: "working", station: "build", from: t(0), to: t(10) }],
    { now: T0 + 60 * MIN },
  );
  assert.equal(s.dropped, undefined);
  assert.equal(s.build.working, 10 * MIN);
  assert.equal(s.build.idle, 0);
});

test("an answered product hold carries answerMs; factory and open holds don't", () => {
  const i = at(
    item(),
    [0, "start"],
    [1, "contract-ok"],
    [2, { type: "blocked", class: "product", detail: "which?" }],
    [9, { type: "resolve", detail: "this one" }],
    [10, { type: "blocked", class: "factory", detail: "broke" }],
    [11, { type: "resolve", detail: "fixed" }],
    [12, { type: "blocked", class: "product", detail: "and?" }],
  );
  const holds = holdsOf(i);
  assert.equal(holds[0].answerMs, 7 * MIN);
  assert.equal(holds[1].answerMs, undefined);
  assert.equal(holds[2].answerMs, undefined);
  assert.equal(i.history.find((h) => h.event === "resolve").answerMs, 7 * MIN);
});

test("a gate's answer and the owner's choices carry answerMs", () => {
  const mock_ = at(
    item("i2", { screens: true }),
    [0, "start"],
    [1, "contract-ok"],
    [2, "mockup-ready"],
    [5, "mockup-approve"],
  );
  assert.equal(mock_.history.at(-1).answerMs, 3 * MIN);
  assert.equal(holdsOf(mock_)[0].answerMs, 3 * MIN);
  const dropped = at(
    item(),
    [0, "start"],
    [1, "contract-ok"],
    [2, { type: "blocked", class: "product", detail: "?" }],
    [4, "drop"],
  );
  assert.equal(dropped.history.at(-1).answerMs, 2 * MIN);
});

test("spans are kept per item, oldest first, and recordAtStation takes the station now", () => {
  const dir = mkdtempSync(join(tmpdir(), "times-"));
  assert.deepEqual(readTimes(dir, "i1"), []);
  recordTime(dir, "i1", {
    kind: "working",
    station: "verify",
    from: t(5),
    to: t(6),
  });
  recordTime(dir, "i1", {
    kind: "slot",
    station: "verify",
    from: t(1),
    to: t(5),
  });
  recordTime(dir, "i2", {
    kind: "slot",
    station: "build",
    from: t(0),
    to: t(1),
  });
  assert.deepEqual(
    readTimes(dir, "i1").map((s) => s.kind),
    ["slot", "working"],
  );
  assert.equal(readTimes(dir, "i2").length, 1);
  assert.throws(() =>
    recordTime(dir, "i1", { kind: "nap", from: t(0), to: t(1) }),
  );
  writeFileSync(
    join(dir, "state.json"),
    JSON.stringify({ items: { i3: { station: "ci" } } }),
  );
  recordAtStation(dir, "i3", "working", t(0), t(2));
  assert.equal(readTimes(dir, "i3")[0].station, "ci");
});

test("measures' time: by item and by station, summed", () => {
  const a = at(item("a"), [0, "start"], [10, "contract-ok"]);
  const b = at(item("b"), [0, "start"], [20, "contract-ok"]);
  const m = measures({
    items: [a, b],
    times: {
      a: [{ kind: "working", station: "contract", from: t(0), to: t(4) }],
    },
    sessions: { b: [{ station: "contract", startedAt: t(0), endedAt: t(5) }] },
    now: T0 + 30 * MIN,
  });
  assert.equal(m.time.byItem.a.contract.working, 4 * MIN);
  assert.equal(m.time.byItem.b.contract.working, 5 * MIN);
  assert.deepEqual(m.time.byStation.contract, {
    working: 9 * MIN,
    owner: 0,
    slot: 0,
    idle: 21 * MIN,
  });
  assert.equal(m.time.byStation.build.idle, 30 * MIN);
});

test("the next item's wait for room is a slot span at queued, closed when there is room or another item is next", () => {
  const dir = mkdtempSync(join(tmpdir(), "times-"));
  noteNoRoom(dir, "a", { now: T0, reason: "At capacity (1/1): b" });
  noteNoRoom(dir, "a", { now: T0 + 5 * MIN });
  assert.deepEqual(readTimes(dir, "a"), []);
  noteNoRoom(dir, "c", { now: T0 + 8 * MIN }); // another item is next now
  noteNoRoom(dir, null, { now: T0 + 9 * MIN }); // room: c starts
  const [a] = readTimes(dir, "a");
  assert.deepEqual(
    [a.kind, a.station, a.from, a.to],
    ["slot", "queued", t(0), t(8)],
  );
  const [c] = readTimes(dir, "c");
  assert.deepEqual([c.from, c.to], [t(8), t(9)]);
  noteNoRoom(dir, null, { now: T0 + 20 * MIN });
  assert.equal(readTimes(dir, "c").length, 1);
});

test("kept sessions are read back with the records still there, each session once", () => {
  const dir = mkdtempSync(join(tmpdir(), "times-kept-"));
  const a = { station: "build", pid: 1, startedAt: t(0), endedAt: t(10) };
  const b = { station: "verify", pid: 2, startedAt: t(20) };
  assert.deepEqual(sessionsFor(dir, "i1", [b]), [b]);
  const kept = keepSessions(dir, "i1", [a, b], { now: T0 + 30 * MIN });
  assert.equal(kept[1].endedAt, t(30));
  const read = sessionsFor(dir, "i1", [a]);
  assert.equal(read.length, 2);
  assert.deepEqual(
    read.map((r) => [r.station, r.startedAt, r.endedAt]),
    [
      ["build", t(0), t(10)],
      ["verify", t(20), t(30)],
    ],
  );
  assert.deepEqual(sessionsFor(dir, "i2"), []);
});
