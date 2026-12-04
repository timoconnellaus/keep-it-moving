// Issue #48: a `factory` issue's Needs: line, parsed in the specs' grammar and checked against the
// stages (plan.mjs).
import assert from "node:assert/strict";
import { test } from "node:test";
import { order } from "./machine.mjs";
import { parseNeeds, pulls, unmetNeeds, waitsOn } from "./plan.mjs";

const need = (stage, step) => ({
  stage,
  step: String(step),
  raw: `${stage}.${step}`,
});
const st = (id, state, needs = []) => ({ id: String(id), state, needs });
const stages = (state5 = "not built") => [
  {
    stage: 89,
    steps: [st(4, "built"), st(5, state5, [need(89, 4)]), st(6, "not built")],
  },
  { stage: 78, steps: [st(2, "not built")] },
];

test("a Needs: line names steps in the specs' grammar, several comma-separated", () => {
  assert.deepEqual(parseNeeds("Needs: stage 89 step 5"), [need(89, 5)]);
  assert.deepEqual(
    parseNeeds("Some words.\n\nNeeds: stage 89 step 5, stage 78 step 2\n"),
    [need(89, 5), need(78, 2)],
  );
  assert.deepEqual(parseNeeds("- **Needs:** 89.5, 78.2"), [
    need(89, 5),
    need(78, 2),
  ]);
  assert.deepEqual(parseNeeds("Needs: stage 89 steps 5 and 6"), [
    need(89, 5),
    need(89, 6),
  ]);
});

test("Depends on stage N step M counts too, the wording #720 used", () => {
  assert.deepEqual(
    parseNeeds(
      "Builds the parties' screens.\nDepends on stage 89 step 5's model and operations.",
    ),
    [need(89, 5)],
  );
});

test("the grammar quoted mid-sentence, or no line at all, needs nothing", () => {
  assert.deepEqual(parseNeeds(""), []);
  assert.deepEqual(parseNeeds(null), []);
  assert.deepEqual(
    parseNeeds(
      '1. An issue can declare it with a line: `Needs: stage 89 step 5`.\nIts body says "Depends on stage 89 step 5".',
    ),
    [],
  );
});

test("an issue waits on each need not built, and names a step no spec has", () => {
  assert.deepEqual(unmetNeeds([need(89, 5), need(89, 4)], stages()), {
    waits: ["89.5"],
    unknown: [],
  });
  assert.equal(waitsOn([need(89, 5)], stages()), "waits on 89.5");
  assert.equal(waitsOn([need(89, 5)], stages("built")), null);
  assert.equal(waitsOn([], stages()), null);
  assert.equal(
    waitsOn([need(89, 9)], stages()),
    "needs 89.9, which no spec has",
  );
  assert.equal(waitsOn([need(89, 9)], []), "needs 89.9, which no spec has");
});

test("a step a waiting issue needs is pulled forward for it, through steps in between", () => {
  const s = [
    {
      stage: 89,
      steps: [st(4, "not built"), st(5, "not built", [need(89, 4)])],
    },
    { stage: 91, steps: [st(1, "not built")] },
  ];
  const p = pulls(s, [91], [{ for: "#720", needs: [need(89, 5)] }]);
  assert.deepEqual(p, { 89.5: "#720", 89.4: "#720" });
  const item = (stage, step) => ({
    id: `s${stage}-${step}`,
    kind: "step",
    source: { stage, step },
  });
  assert.deepEqual(
    order([item(91, 1), item(89, 5), item(89, 4)], [91], p).map((i) => i.id),
    ["s89-4", "s89-5", "s91-1"],
  );
  // Without the waiting issue, nothing is pulled.
  assert.deepEqual(pulls(s, [91]), {});
});
