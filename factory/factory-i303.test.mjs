// Factory item i303 (issue #303): a factory-fault hold is the coordinator's, never the owner's.
// What kim is pushed for a held item says who has it: a factory fault is with the coordinator, a
// fix issue nothing will build is one the coordinator must feed, and a hold the coordinator
// resolved says so in the item's history.
import assert from "node:assert/strict";
import { test } from "node:test";
import { toSnapshot } from "./kim.mjs";
import { apply, newItem } from "./machine.mjs";
import { itemAt } from "./test-helpers.mjs";

const A = "a1b2c3d4e5f6";
const PLAN = { stages: [], ranking: [], pulls: {} };

const item = (id, issue) =>
  newItem({ id, kind: "change", title: `Item ${id}`, source: { issue } });
const run = (i, ...events) =>
  events.reduce((x, e) => apply(x, typeof e === "string" ? { type: e } : e), i);
const atBuild = (i) => run(i, "start", "contract-ok");

// i400, held at build on a factory fault that waits on the fix issues given.
const heldOnFix = (issues) =>
  apply(atBuild(item("i400", 400)), {
    type: "blocked",
    class: "factory",
    issues,
    summary: "The guard refuses every edit to the screen-check files",
    prevent: "A guard rule that lets a factory item change them",
    detail: "Every Edit to the scene files is refused.",
  });

const card = (items, id = "i400") =>
  toSnapshot(
    { items: Object.fromEntries(items.map((i) => [i.id, i])), gates: {} },
    { plan: PLAN },
  ).items.find((c) => c.id === id);

test("1. Given an item is held with class factory, when the owner opens the factory page, then its hold says it is with the coordinator, and it is not the owner's", () => {
  const held = heldOnFix([]);
  const c = card([held]);
  assert.equal(c.waiting.class, "factory");
  assert.equal(c.waiting.gate, null, "no decision gate opens for the owner");
  assert.match(c.activity, /coordinator/i);
  assert.match(c.activity, /screen-check files/);
});

test("3. Given an item waits on a fix issue that no queued or running item will build, when the owner opens the factory page, then the hold says the coordinator must feed that issue", () => {
  const c = card([heldOnFix([283])]);
  assert.match(c.activity, /coordinator must feed #283/i);
});

test("3. (a dropped item from the issue builds nothing) Given the only item from the fix issue was dropped, then the hold still says the coordinator must feed that issue", () => {
  const dropped = run(item("i283", 283), "start", "drop");
  assert.equal(dropped.station, "dropped");
  const c = card([heldOnFix([283]), dropped]);
  assert.match(c.activity, /coordinator must feed #283/i);
});

test("3. (the issue is being built) Given an item from the fix issue is at build, then the hold waits on #283 and doesn't ask the coordinator to feed it", () => {
  const building = atBuild(item("i283", 283));
  const c = card([heldOnFix([283]), building]);
  assert.match(c.activity, /#283/);
  assert.match(c.activity, /coordinator/i);
  assert.doesNotMatch(c.activity, /must feed #283/i);
});

test("3. (the issue is queued) Given an item from the fix issue is queued, then the hold doesn't ask the coordinator to feed it", () => {
  const queued = item("i283", 283);
  assert.equal(queued.station, "queued");
  const c = card([heldOnFix([283]), queued]);
  assert.match(c.activity, /#283/);
  assert.doesNotMatch(c.activity, /must feed #283/i);
});

test("4. Given an item is held with class spec, then its hold is the coordinator's", () => {
  const held = apply(atBuild(item("i400", 400)), {
    type: "blocked",
    class: "spec",
    summary: "The spec says two different captions",
    prevent: "One caption in the spec",
    detail: "Example 2 and 4 disagree.",
  });
  const c = card([held]);
  assert.equal(c.waiting.class, "spec");
  assert.equal(c.waiting.gate, null);
  assert.match(c.activity, /coordinator/i);
});

test("6. Given a factory-class hold, when the coordinator resolves it with factory event from outside every item's workspace, then the item's history shows the coordinator dealt with it", () => {
  const p = itemAt("build");
  const held = apply(p.state(), {
    type: "blocked",
    class: "factory",
    issues: [283],
    sha: A,
    summary: "The guard refuses every edit to the screen-check files",
    prevent: "A guard rule that lets a factory item change them",
    detail: "Every Edit to the scene files is refused.",
  });
  p.save(held);
  assert.equal(p.state().waiting.class, "factory");

  const r = p.run(
    p.root,
    "event",
    p.id,
    "resolve",
    "--detail",
    "The guard now lets a factory item change the scene files (#283 closed).",
    "--no-launch",
  );
  assert.equal(r.status, 0, r.stderr);
  const after = p.state();
  assert.equal(after.waiting, null, "the hold is dealt with");
  assert.equal(after.history.at(-1).event, "resolve");

  const entry = toSnapshot(
    { items: { [after.id]: after }, gates: {} },
    { plan: PLAN },
  )
    .items.find((c) => c.id === after.id)
    .history.findLast((h) => h.type === "resolve");
  assert.ok(entry, "the resolve is in the item's history");
  assert.match(entry.title, /coordinator/i);
});
