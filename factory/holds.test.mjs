// Issue #17: every hold is classed (a factory fault, a spec defect, a product choice), only a
// product choice reaches the owner, a retry that would fail the same way is refused, and a hold
// shows what waits behind it and what would have prevented it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { decisionGate, gateEvent } from "./gates.mjs";
import { toSnapshot } from "./kim.mjs";
import {
  apply,
  decisionOptions,
  holdsOf,
  LIMITS,
  newItem,
  TransitionError,
  waitingBehind,
} from "./machine.mjs";
import { measures } from "./measures.mjs";

const A = "a1b2c3d4e5f6";
const B = "b2c3d4e5f6a1";
const now = "2026-12-04T00:00:00.000Z";

const run = (item, ...events) =>
  events.reduce(
    (i, e) => apply(i, typeof e === "string" ? { type: e } : e),
    item,
  );

const item = (id = "i693", extra = {}) =>
  newItem({
    id,
    kind: "change",
    title: `Item ${id}`,
    source: { issue: 693 },
    ...extra,
  });
const toBuild = (i = item()) => run(i, "start", "contract-ok");
const toVerify = (i = item()) =>
  run(toBuild(i), { type: "built", sha: A, pr: 9 });

const BLOCK = {
  type: "blocked",
  summary: "The walkthrough's caption trips its own test.",
  detail: "the caption check fails on the factory's own text",
  prevent: "a test of the caption against the screen checks",
};

test("a blocked session's hold has the class it gives; --factory is the factory's", () => {
  for (const c of ["factory", "spec", "product"])
    assert.equal(run(toVerify(), { ...BLOCK, class: c }).waiting.class, c);
  assert.equal(
    run(toVerify(), { ...BLOCK, factory: true }).waiting.class,
    "factory",
  );
  assert.throws(() => run(toVerify(), BLOCK), TransitionError);
  assert.throws(
    () => run(toVerify(), { ...BLOCK, class: "owner" }),
    TransitionError,
  );
});

test("the engine's own holds are classed: drift is spec, limits and silent CI are the factory's, gates are product", () => {
  const drift = run(item(), "start", {
    type: "contract-drift",
    detail: "ADR 1 moved",
    prevent: "a spec check at intake",
  });
  assert.equal(drift.waiting.class, "spec");
  assert.equal(drift.waiting.prevent, "a spec check at intake");
  let stuck = toVerify();
  while (!stuck.waiting) {
    stuck = run(stuck, "verify-fail");
    if (!stuck.waiting) stuck = run(stuck, { type: "built", sha: A });
  }
  assert.match(stuck.waiting.reason, /^stuck/);
  assert.equal(stuck.waiting.class, "factory");
  const ci = run(toVerify(), { type: "verify-pass", sha: A });
  assert.equal(run(ci, "ci-silent").waiting.class, "factory");
  let failing = ci;
  for (let n = 0; n <= LIMITS.ciFixes; n++) {
    failing = run(failing, "ci-failed");
    // A re-run of the verified commit goes straight back to CI.
    if (!failing.waiting) failing = run(failing, { type: "fixed", sha: A });
  }
  assert.equal(failing.waiting.class, "factory");
  const mockup = run(item("s1", { screens: true }), "start", "contract-ok");
  assert.equal(run(mockup, "mockup-ready").waiting.class, "product");
});

test("only a product hold opens a decision for the owner; reclassing moves it", () => {
  const factory = run(toVerify(), { ...BLOCK, class: "factory" });
  const spec = run(toVerify(), { ...BLOCK, class: "spec" });
  assert.deepEqual(decisionOptions(factory), []);
  assert.deepEqual(decisionOptions(spec), []);
  assert.equal(decisionGate(factory, { now }), null);
  const product = run(factory, { type: "reclass", class: "product" });
  assert.equal(product.waiting.class, "product");
  assert.ok(decisionGate(product, { now }));
  assert.equal(holdsOf(product).at(-1).class, "product");
  assert.throws(
    () => run(toVerify(), { type: "reclass", class: "spec" }),
    TransitionError,
  );
});

test("a factory fault waits on its fix issues, named in its reason", () => {
  const i = run(toVerify(), { ...BLOCK, class: "factory", issues: [714, 715] });
  assert.deepEqual(i.waiting.issues, [714, 715]);
  assert.match(i.waiting.reason, /^factory problem: .*\(#714, #715\)$/);
  assert.equal(
    run(toVerify(), { ...BLOCK, class: "spec", issues: [714] }).waiting.issues,
    undefined,
  );
});

test("a hold the same way as the one before it can't be retried bare, and isn't offered a retry", () => {
  const first = run(toVerify(), { ...BLOCK, class: "product" });
  assert.equal(first.waiting.repeat, false);
  assert.ok(decisionOptions(first).some((o) => o.id === "retry"));
  // A bare retry the first time is fine; the same failure again is a repeat.
  const again = run(first, "resolve", { ...BLOCK, class: "product" });
  assert.equal(again.waiting.repeat, true);
  assert.ok(!decisionOptions(again).some((o) => o.id === "retry"));
  assert.throws(() => run(again, "resolve"), /the same way/);
  // An answer is something new: the next hold is not a repeat.
  const answered = run(again, { type: "resolve", detail: "use the other API" });
  assert.equal(answered.waiting, null);
  assert.equal(
    run(answered, { ...BLOCK, class: "product" }).waiting.repeat,
    false,
  );
});

test("a repeated product hold with nothing to send back still opens its gate: to the coordinator, or drop", () => {
  const first = run(toBuild(), { ...BLOCK, class: "product" });
  const again = run(first, "resolve", { ...BLOCK, class: "product" });
  assert.equal(again.station, "build");
  assert.equal(again.waiting.repeat, true);
  const options = decisionOptions(again);
  assert.deepEqual(
    options.map((o) => o.id),
    ["to-coordinator", "drop"],
  );
  assert.equal(options.filter((o) => o.primary).length, 1);
  const gate = decisionGate(again, { now });
  assert.ok(gate, "the owner has a gate to answer");
  assert.deepEqual(
    gate.decision.options.map((o) => o.id),
    ["to-coordinator", "drop"],
  );
  // The owner hands it on: it becomes a spec defect, waiting on the coordinator, not the owner.
  const e = gateEvent(gate, {
    decision: "choose",
    option: "to-coordinator",
    round: gate.round,
  });
  assert.equal(e.type, "reclass");
  assert.equal(e.class, "spec");
  const handed = apply(again, e);
  assert.equal(handed.waiting.class, "spec");
  assert.deepEqual(decisionOptions(handed), []);
  // Past the builder, a repeat offers it too, beside sending it back.
  const atVerify = run(toVerify(), { ...BLOCK, class: "product" }, "resolve", {
    ...BLOCK,
    class: "product",
  });
  assert.deepEqual(
    decisionOptions(atVerify).map((o) => o.id),
    ["send-back", "to-coordinator", "drop"],
  );
});

test("a new commit, a merged fix, another station or class is not the same way", () => {
  const first = run(toVerify(), { ...BLOCK, class: "product" }, "resolve");
  assert.equal(
    run(first, { ...BLOCK, class: "product", sha: B }).waiting.repeat,
    false,
  );
  assert.equal(run(first, { ...BLOCK, class: "spec" }).waiting.repeat, false);
  const fixed = run(
    toVerify(),
    { ...BLOCK, class: "factory", issues: [714] },
    { type: "resolve", fix: true, detail: "#714 closed" },
  );
  assert.equal(
    run(fixed, { ...BLOCK, class: "factory", issues: [714] }).waiting.repeat,
    false,
  );
  // A gate's retry with no words of the owner's own brings nothing new.
  const bare = run(
    toVerify(),
    { ...BLOCK, class: "product" },
    { type: "resolve", detail: "The owner chose: Carry on.", answered: false },
    { ...BLOCK, class: "product" },
  );
  assert.equal(bare.waiting.repeat, true);
});

test("a hold shows the items held on the same fix and the steps that need the held step", () => {
  const held = {
    ...run(toVerify(item("s91-2", { source: { stage: 91, step: 2 } })), {
      ...BLOCK,
      class: "factory",
      issues: [714],
    }),
  };
  const other = run(toVerify(item("i700")), {
    ...BLOCK,
    class: "factory",
    issues: [714, 800],
  });
  const free = toVerify(item("i701"));
  const stages = [
    {
      stage: 92,
      name: "Next",
      steps: [
        {
          id: "1",
          text: "Quotes. Then more.",
          state: "not built",
          needs: [{ stage: 91, step: "2", raw: "Stage 91, step 2" }],
        },
        {
          id: "2",
          text: "Done already.",
          state: "built",
          needs: [{ stage: 91, step: "2", raw: "Stage 91, step 2" }],
        },
        { id: "3", text: "Free.", state: "not built", needs: [] },
      ],
    },
  ];
  const behind = waitingBehind(held, [held, other, free], stages);
  assert.deepEqual(
    behind.map((b) => b.id),
    ["i700", "92.1"],
  );
  const snap = toSnapshot(
    { items: { [held.id]: held, i700: other, i701: free }, gates: {} },
    { plan: { stages, ranking: [], pulls: {} } },
  );
  const card = snap.items.find((i) => i.id === "s91-2");
  assert.equal(card.waiting.class, "factory");
  assert.deepEqual(card.waiting.behind, [
    "i700: Item i700",
    "Stage 92, step 1: Quotes.",
  ]);
  assert.equal(card.waiting.prevent, BLOCK.prevent);
  assert.match(
    card.activity,
    /^With the coordinator \(a factory fix\): (the coordinator must feed #\d+ · )*factory problem/,
  );
});

test("measures count holds per station and class, and returns per station", () => {
  const a = run(
    toVerify(),
    { ...BLOCK, class: "factory" },
    { type: "reclass", class: "product" },
  );
  const b = run(item("i2"), "start", {
    type: "contract-drift",
    detail: "x",
    prevent: "y",
  });
  const c = run(toVerify(item("i3")), "verify-fail");
  const m = measures({ items: [a, b, c] });
  assert.equal(m.holds.total, 2);
  assert.deepEqual(m.holds.byClass, { product: 1, spec: 1 });
  assert.deepEqual(m.holds.byStation, {
    verify: { product: 1 },
    contract: { spec: 1 },
  });
  assert.deepEqual(m.returns, { total: 1, byStation: { verify: 1 } });
  const snap = toSnapshot(
    { items: {}, gates: {} },
    { plan: { stages: [], ranking: [], pulls: {} }, measures: m },
  );
  const holds = snap.measures.list.find((x) => x.id === "holds");
  assert.equal(holds.value, "2");
  assert.match(holds.detail, /Verify: 1 product · Contract: 1 spec/);
});
