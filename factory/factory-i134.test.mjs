// Factory item i134 (issue #134): each item's time at each station is split three ways, working,
// waiting for the owner and waiting for a slot, and the rest is idle. The owner's answer time is
// recorded on each hold and gate they answer. `factory measures --json` gives the totals.
//
// The agreed examples (issue #134):
//   - An item held 2 hours for a product choice, then answered, adds 2 hours of waiting for the
//     owner at that station and records an answer time of 2 hours.
//   - A scenario run that waits 10 minutes for a browser slot, then runs for 5, adds 10 minutes of
//     waiting for a slot and 5 minutes of working at verify.
//   - A hold classed as a factory fault or a spec gap adds no owner time. That time counts as idle.
//
// These drive the engine's pure functions with Node's mocked clock. The whole flow through the
// `factory` command is in the CLI scenarios.

import assert from "node:assert/strict";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, mock, test } from "node:test";
import { apply, holdsOf, newItem } from "./machine.mjs";
import { measures } from "./measures.mjs";
import { readTimes, recordTime, stationTimes } from "./times.mjs";

const MIN = 60_000;
const HOUR = 60 * MIN;
const T0 = Date.parse("2026-12-01T09:00:00.000Z");
const iso = (ms) => new Date(ms).toISOString();

beforeEach(() => mock.timers.enable({ apis: ["Date"], now: T0 }));
afterEach(() => mock.timers.reset());

const wait = (ms) => mock.timers.tick(ms);
const now = () => Date.now();

// Applies each event in turn, at the clock's time now.
const run = (item, ...events) => events.reduce((i, e) => apply(i, e), item);

// A fresh item, moved at once (no time passing) to `station` through the machine's own events.
function itemAt(station, { screens = false } = {}) {
  const item = newItem({
    id: "i1",
    kind: "change",
    title: "An item",
    source: { issue: 1 },
    screens,
    mockupAgreed: true,
  });
  const path = {
    contract: [{ type: "start" }],
    build: [{ type: "start" }, { type: "contract-ok" }],
    verify: [{ type: "start" }, { type: "contract-ok" }, { type: "built" }],
  };
  if (station === "mockup") {
    const i = { ...item, mockupAgreed: false };
    return run(i, { type: "start" }, { type: "contract-ok" });
  }
  if (station === "design")
    return run(item, ...path.verify, { type: "verify-pass", sha: "abc1234" });
  return run(item, ...path[station]);
}

const blocked = (cls) => ({
  type: "blocked",
  class: cls,
  summary: "The session couldn't finish.",
  detail: "Why it couldn't.",
  prevent: "Something that would have prevented it.",
});

const zero = { working: 0, owner: 0, slot: 0, idle: 0 };
const split = (o) => ({ ...zero, ...o });
const pick = ({ working, owner, slot, idle }) => ({
  working,
  owner,
  slot,
  idle,
});

test("1. Given an item held 2 hours at verify for a product choice, when the owner answers, then verify gets 2 hours of waiting for the owner and the hold records an answer time of 2 hours", () => {
  let item = run(itemAt("verify"), blocked("product"));
  wait(2 * HOUR);
  item = apply(item, { type: "resolve", detail: "Use the shorter wording." });

  assert.equal(item.history.at(-1).event, "resolve");
  assert.equal(item.history.at(-1).answerMs, 2 * HOUR);
  const holds = holdsOf(item);
  assert.equal(holds.length, 1);
  assert.equal(holds[0].answerMs, 2 * HOUR);

  const t = stationTimes(item, [], { now: now() });
  assert.deepEqual(pick(t.verify), split({ owner: 2 * HOUR }));
});

test("2. Given a scenario run at verify that waited 10 minutes for a browser slot then ran 5, then verify gets 10 minutes of waiting for a slot and 5 of working, and nothing idle", () => {
  const item = itemAt("verify");
  const spans = [
    { kind: "slot", station: "verify", from: iso(T0), to: iso(T0 + 10 * MIN) },
    {
      kind: "working",
      station: "verify",
      from: iso(T0 + 10 * MIN),
      to: iso(T0 + 15 * MIN),
    },
  ];
  wait(15 * MIN);
  const t = stationTimes(item, spans, { now: now() });
  assert.deepEqual(pick(t.verify), split({ working: 5 * MIN, slot: 10 * MIN }));
});

test("3. Given a hold classed as a factory fault for 2 hours, when it is resolved, then it adds no owner time, the 2 hours count as idle, and no answer time is recorded", () => {
  let item = run(itemAt("verify"), blocked("factory"));
  wait(2 * HOUR);
  item = apply(item, { type: "resolve", fix: true });

  assert.equal(item.history.at(-1).answerMs, undefined);
  assert.equal(holdsOf(item)[0].answerMs, undefined);
  const t = stationTimes(item, [], { now: now() });
  assert.deepEqual(pick(t.verify), split({ idle: 2 * HOUR }));
});

test("4. Given a spec gap at the contract held 2 hours (contract-drift), when the coordinator resolves it, then it adds no owner time and the 2 hours count as idle", () => {
  let item = itemAt("contract");
  item = apply(item, {
    type: "contract-drift",
    detail: "The spec contradicts the code.",
    prevent: "A spec checked against main.",
  });
  wait(2 * HOUR);
  item = apply(item, { type: "resolve", detail: "Spec amended." });

  assert.equal(item.history.at(-1).answerMs, undefined);
  const t = stationTimes(item, [], { now: now() });
  assert.deepEqual(pick(t.contract), split({ idle: 2 * HOUR }));
});

test("5. Given the walkthrough gate open 30 minutes, when the owner approves it, then the walkthrough gets 30 minutes of waiting for the owner and the approval records an answer time of 30 minutes", () => {
  let item = itemAt("design", { screens: true });
  item = apply(item, { type: "design-pass" });
  assert.equal(item.station, "walkthrough");
  wait(30 * MIN);
  item = apply(item, { type: "walkthrough-approve" });

  assert.equal(item.history.at(-1).event, "walkthrough-approve");
  assert.equal(item.history.at(-1).answerMs, 30 * MIN);
  assert.equal(holdsOf(item).at(-1).answerMs, 30 * MIN);
  const t = stationTimes(item, [], { now: now() });
  assert.deepEqual(pick(t.walkthrough), split({ owner: 30 * MIN }));
});

test("6. Given the mockup gate open 45 minutes, when the owner picks the mockup, then the mockup station gets 45 minutes of waiting for the owner and the pick records an answer time of 45 minutes", () => {
  let item = itemAt("mockup", { screens: true });
  assert.equal(item.station, "mockup");
  wait(20 * MIN); // the designer at work, no session recorded here: idle
  item = apply(item, { type: "mockup-ready" });
  wait(45 * MIN);
  item = apply(item, { type: "mockup-approve" });

  assert.equal(item.history.at(-1).answerMs, 45 * MIN);
  const t = stationTimes(item, [], { now: now() });
  assert.deepEqual(pick(t.mockup), split({ owner: 45 * MIN, idle: 20 * MIN }));
});

test("7. Given two product holds at verify, of 2 hours and then 1 hour, when each is answered, then verify gets 3 hours of waiting for the owner and each hold has its own answer time", () => {
  let item = run(itemAt("verify"), blocked("product"));
  wait(2 * HOUR);
  item = apply(item, { type: "resolve", detail: "First answer." });
  wait(10 * MIN);
  item = apply(item, blocked("product"));
  wait(1 * HOUR);
  item = apply(item, { type: "resolve", detail: "Second answer." });

  assert.deepEqual(
    holdsOf(item).map((h) => h.answerMs),
    [2 * HOUR, 1 * HOUR],
  );
  const t = stationTimes(item, [], { now: now() });
  assert.deepEqual(pick(t.verify), split({ owner: 3 * HOUR, idle: 10 * MIN }));
});

test("8. Given a product hold not answered yet, then its time so far counts as waiting for the owner and no answer time is recorded", () => {
  const item = run(itemAt("verify"), blocked("product"));
  wait(40 * MIN);
  assert.equal(holdsOf(item)[0].answerMs, undefined);
  const t = stationTimes(item, [], { now: now() });
  assert.deepEqual(pick(t.verify), split({ owner: 40 * MIN }));
});

test("9. Given an item just queued with nothing recorded, then all its time so far is idle at queued, and no other station has any time", () => {
  const item = newItem({
    id: "i1",
    kind: "change",
    title: "An item",
    source: { issue: 1 },
  });
  wait(5 * MIN);
  const t = stationTimes(item, [], { now: now() });
  assert.deepEqual(pick(t.queued), split({ idle: 5 * MIN }));
  for (const [station, s] of Object.entries(t))
    if (station !== "queued")
      assert.equal(
        s.working + s.owner + s.slot + s.idle,
        0,
        `${station} has time`,
      );
});

test("10. Given a station's working, owner and slot time, then they and its idle time add up to the whole time the item spent there", () => {
  let item = itemAt("verify");
  const spans = [
    { kind: "slot", station: "verify", from: iso(T0), to: iso(T0 + 3 * MIN) },
    {
      kind: "working",
      station: "verify",
      from: iso(T0 + 3 * MIN),
      to: iso(T0 + 7 * MIN),
    },
  ];
  wait(10 * MIN);
  item = apply(item, blocked("product"));
  wait(20 * MIN);
  item = apply(item, { type: "resolve", detail: "Go ahead." });
  wait(5 * MIN);
  item = apply(item, { type: "verify-pass", sha: "abc1234" });
  assert.equal(item.station, "ci");

  const t = stationTimes(item, spans, { now: now() });
  const v = t.verify;
  assert.deepEqual(
    pick(v),
    split({ working: 4 * MIN, slot: 3 * MIN, owner: 20 * MIN, idle: 8 * MIN }),
  );
  assert.equal(v.working + v.owner + v.slot + v.idle, 35 * MIN);
});

test("11. Given spans recorded for two items, when one item's are read, then only its own come back, oldest first", () => {
  const state = realpathSync(mkdtempSync(join(tmpdir(), "i134-")));
  recordTime(state, "i1", {
    kind: "working",
    station: "build",
    from: iso(T0 + 2 * MIN),
    to: iso(T0 + 3 * MIN),
  });
  recordTime(state, "i2", {
    kind: "slot",
    station: "verify",
    from: iso(T0),
    to: iso(T0 + MIN),
  });
  recordTime(state, "i1", {
    kind: "slot",
    station: "build",
    from: iso(T0),
    to: iso(T0 + 2 * MIN),
  });
  const mine = readTimes(state, "i1");
  assert.equal(mine.length, 2);
  assert.deepEqual(
    mine.map((s) => s.kind),
    ["slot", "working"],
  );
  assert.ok(mine.every((s) => s.station === "build"));
  assert.deepEqual(readTimes(state, "i3"), []);
});

test("12. Given two items' spans and holds, when the measures are taken, then the time is given per item and station, and per station summed over the items", () => {
  let a = run(itemAt("verify"), blocked("product"));
  let b = { ...itemAt("verify"), id: "i2" };
  wait(1 * HOUR);
  a = apply(a, { type: "resolve", detail: "Answered." });
  const times = {
    i2: [
      {
        kind: "slot",
        station: "verify",
        from: iso(T0),
        to: iso(T0 + 10 * MIN),
      },
      {
        kind: "working",
        station: "verify",
        from: iso(T0 + 10 * MIN),
        to: iso(T0 + 15 * MIN),
      },
    ],
  };
  const m = measures({ items: [a, b], times, now: now() });
  assert.equal(m.time.byItem.i1.verify.owner, 1 * HOUR);
  assert.equal(m.time.byItem.i2.verify.slot, 10 * MIN);
  assert.equal(m.time.byItem.i2.verify.working, 5 * MIN);
  assert.equal(m.time.byItem.i2.verify.idle, 45 * MIN);
  assert.deepEqual(
    pick(m.time.byStation.verify),
    split({
      owner: 1 * HOUR,
      slot: 10 * MIN,
      working: 5 * MIN,
      idle: 45 * MIN,
    }),
  );
});
