import assert from "node:assert/strict";
import { test } from "node:test";
import { order } from "./machine.mjs";
import { effectiveRanking, looksLikeScreens, pulls } from "./plan.mjs";

const st = (id, state, needs = []) => ({ id: String(id), state, needs });
const need = (stage, step) => ({
  raw: `stage ${stage} step ${step}`,
  stage,
  step: String(step),
});
const item = (stage, step) => ({
  id: `s${stage}-${step}`,
  kind: "step",
  source: { stage, step },
});

// Stage 91 (ranked first) has step 4 waiting on stage 78 step 5, which waits on 78 step 2.
const stages = [
  {
    stage: 91,
    steps: [
      st(1, "built"),
      st(3, "not built"),
      st(4, "not built", [need(78, 5)]),
    ],
  },
  {
    stage: 78,
    steps: [
      st(1, "not built"),
      st(2, "not built"),
      st(5, "not built", [need(78, 2)]),
    ],
  },
  { stage: 39, steps: [st(1, "not built")] },
];

test("a step a better-ranked stage waits on is pulled for it, through steps in between", () => {
  assert.deepEqual(pulls(stages, [91, 39, 78]), { 78.5: 91, 78.2: 91 });
});

test("nothing is pulled for a stage ranked below the step's own", () => {
  assert.deepEqual(pulls(stages, [78, 91]), {});
});

test("a built step is not pulled", () => {
  const built = structuredClone(stages);
  built[1].steps[1].state = "built";
  assert.deepEqual(pulls(built, [91, 39, 78]), { 78.5: 91 });
});

test("a whole-stage need pulls that stage's unbuilt steps", () => {
  const s = [
    {
      stage: 91,
      steps: [
        st(3, "not built", [
          { raw: "the trades product (stage 89)", external: true },
        ]),
      ],
    },
    {
      stage: 89,
      steps: [st(1, "built"), st(3, "not built"), st(4, "not built")],
    },
  ];
  assert.deepEqual(pulls(s, [91, 89]), { 89.3: 91, 89.4: 91 });
});

test("the pulled step goes first: before its own stage's steps and the next stage", () => {
  const ranking = [91, 39, 78];
  const p = pulls(stages, ranking);
  const ids = order(
    [item(39, 1), item(78, 1), item(91, 3), item(78, 2)],
    ranking,
    p,
  ).map((i) => i.id);
  assert.deepEqual(ids, ["s78-2", "s91-3", "s39-1", "s78-1"]);
});

test("a started stage is finished before the next is started", () => {
  assert.deepEqual(effectiveRanking([91, 39, 78], new Set([78])), [78, 91, 39]);
  assert.deepEqual(effectiveRanking([91, 39], new Set()), [91, 39]);
});

test("screen steps are told apart from the rest by their words", () => {
  assert.ok(looksLikeScreens("The settings screen shows the trade's hours"));
  assert.ok(looksLikeScreens("A block for the job list"));
  assert.ok(
    !looksLikeScreens(
      "Setup at install skips an entry whose pack the client lacks",
    ),
  );
});

test("nothing is pulled through a step that waits on something outside the specs", () => {
  const s = [
    { stage: 91, steps: [st(5, "not built", [need(86, 11)])] },
    {
      stage: 86,
      steps: [
        st(1, "not built", [
          { raw: "the owner's agreement to this spec", external: true },
        ]),
        st(11, "not built", [need(86, 1), need(84, 5)]),
      ],
    },
    { stage: 84, steps: [st(5, "not built")] },
  ];
  assert.deepEqual(pulls(s, [91, 86, 84]), {});
});
