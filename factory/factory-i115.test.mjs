// Issue #115, in the machine: an item dropped before it ever started (its history has no `start`)
// and with no other trouble has nothing for a retro to look into, so `troubles()` gives []. An item
// dropped after it started, or one held while queued and then dropped, still has its troubles.
import assert from "node:assert/strict";
import { test } from "node:test";
import { apply, newItem, troubles } from "./machine.mjs";

const queued = (id = "i93") =>
  newItem({
    id,
    kind: "factory",
    title: "Built elsewhere",
    source: { issue: Number(id.slice(1)) },
  });

test("example 1 (replay of i93): an item queued and dropped without ever starting has no troubles", () => {
  const i = apply(queued(), {
    type: "drop",
    detail: "Built in #106 (issue closed).",
  });
  assert.equal(i.station, "dropped");
  assert.deepEqual(
    i.history.map((h) => h.event),
    ["queued", "drop"],
  );
  assert.deepEqual(troubles(i), []);
});

test("example 1: dropped with the reconcile's detail, the item still has no troubles", () => {
  const i = apply(queued(), { type: "drop", detail: "#93 is already closed" });
  assert.deepEqual(troubles(i), []);
});

test("example 4: an item dropped after it started still counts the drop as trouble", () => {
  let i = apply(queued("i94"), {
    type: "start",
    branch: "factory/i94",
    worktree: "<worktree for i94>",
  });
  i = apply(i, {
    type: "contract-ok",
    work: { kind: "routine", size: "small" },
    detail: "3 scenarios",
  });
  assert.equal(i.station, "build");
  i = apply(i, { type: "drop", detail: "no longer wanted" });
  assert.equal(i.station, "dropped");
  assert.ok(
    troubles(i).includes("the item was dropped"),
    JSON.stringify(troubles(i)),
  );
});

test("example 4: an item dropped at the contract, after it started, still has troubles", () => {
  let i = apply(queued("i96"), {
    type: "start",
    branch: "factory/i96",
    worktree: "<worktree for i96>",
  });
  i = apply(i, { type: "drop", detail: "no longer wanted" });
  assert.ok(troubles(i).length > 0, "the drop after a start is trouble");
});

test("example 5: a queued item that was blocked and then dropped without starting still has troubles", () => {
  let i = apply(queued("i95"), {
    type: "blocked",
    class: "spec",
    summary: "The issue contradicts itself.",
    detail: "the examples disagree",
    prevent: "agree the examples",
  });
  assert.ok(i.waiting, "the queued item is held");
  i = apply(i, { type: "drop", detail: "the owner dropped it" });
  assert.equal(i.station, "dropped");
  assert.ok(!i.history.some((h) => h.event === "start"), "it never started");
  const t = troubles(i);
  assert.ok(t.length > 0, "it still has troubles for its retro");
  assert.ok(
    t.some((x) => /blocked/.test(x)),
    `the block is among its troubles: ${JSON.stringify(t)}`,
  );
});
