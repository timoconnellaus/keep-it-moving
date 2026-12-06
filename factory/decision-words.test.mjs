// A decision's options say what each one does in the owner's words: retry names the station's
// session that runs again, send-back goes to the builder, and both say the owner's comment goes
// with it. None says "note".
import assert from "node:assert/strict";
import { test } from "node:test";
import { decisionGate } from "./gates.mjs";
import { apply, decisionOptions, newItem } from "./machine.mjs";

const A = "a1b2c3d4e5f6";
const now = "2026-12-04T00:00:00.000Z";
const run = (item, ...events) =>
  events.reduce(
    (i, e) => apply(i, typeof e === "string" ? { type: e } : e),
    item,
  );
const item = () =>
  newItem({
    id: "i700",
    kind: "change",
    title: "Item",
    source: { issue: 700 },
  });
const held = (i) =>
  run(i, {
    type: "blocked",
    class: "product",
    summary: "The owner must choose.",
    prevent: "Asking sooner.",
    detail: "**Why** it held.",
  });

const atContract = () => held(run(item(), "start"));
const atVerify = () =>
  held(run(item(), "start", "contract-ok", { type: "built", sha: A, pr: 9 }));

test("at the contract, retry runs the contract again with the owner's comment", () => {
  const i = atContract();
  const retry = decisionOptions(i).find((o) => o.id === "retry");
  assert.equal(retry.label, "Run the contract again");
  assert.equal(
    retry.detail,
    "A fresh contract session starts with your comment in its prompt.",
  );
  const gate = decisionGate(i, { now });
  assert.deepEqual(
    gate.decision.options.map((o) => o.id),
    decisionOptions(i).map((o) => o.id),
  );
});

test("at verify, retry runs the verifier again and send-back goes to the builder with the comment", () => {
  const options = decisionOptions(atVerify());
  const retry = options.find((o) => o.id === "retry");
  assert.equal(retry.label, "Run the verifier again");
  assert.match(retry.detail, /comment/);
  const back = options.find((o) => o.id === "send-back");
  assert.match(
    `${back.label} ${back.detail}`,
    /^send it back to the builder with your comment/i,
  );
  assert.deepEqual(
    options.map((o) => [o.id, o.primary, o.needsComment]),
    [
      ["send-back", false, false],
      ["retry", true, false],
      ["drop", false, true],
    ],
  );
});

test("no option says note", () => {
  for (const i of [atContract(), atVerify()])
    for (const o of decisionOptions(i))
      assert.doesNotMatch(`${o.label} ${o.detail}`, /\bnotes?\b/i);
});
