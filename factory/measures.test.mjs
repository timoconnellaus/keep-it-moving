import assert from "node:assert/strict";
import { test } from "node:test";
import { measures, reworkLinks } from "./measures.mjs";

const done = (id, pr, extra = {}) => ({
  id,
  pr,
  station: "done",
  bounces: 0,
  ciFixes: 0,
  history: [{ at: "2026-12-01T00:00:00Z", event: "merged" }],
  ...extra,
});

test("escapes come from recorded rework, Reworks: lines within 30 days, and walkthrough changes", () => {
  const items = [
    done("a", 1),
    done("b", 2),
    done("c", 3, { ownerRework: 1 }),
    done("d", 4),
  ];
  const reworkPrs = reworkLinks([
    {
      number: 10,
      body: "Fixes rounding.\n\nReworks: #2",
      createdAt: "2026-12-05T00:00:00Z",
    },
    { number: 11, body: "Reworks: #4", createdAt: "2027-02-01T00:00:00Z" }, // too late to count
  ]);
  const m = measures({
    items,
    reworkPrs,
    rework: [{ item: "a", cause: "spec-gap", at: "2026-12-02" }],
  });
  assert.deepEqual(m.escaped.sort(), ["a", "b", "c"]);
  assert.equal(m.escapeRate, "75%");
});

test("a repeat is rework whose cause a retro had already acted on", () => {
  const rework = [
    { item: "a", cause: "flaky-e2e", at: "2026-12-02" },
    { item: "b", cause: "flaky-e2e", at: "2026-12-09" },
  ];
  const actions = [
    { cause: "flaky-e2e", fix: "wait for the toast", at: "2026-12-05" },
  ];
  assert.equal(measures({ items: [], rework, actions }).repeatCauseRate, "50%");
});

test("first-pass yield leaves out bounces, CI fixes, owner changes and drift stops", () => {
  const items = [
    done("a", 1),
    done("b", 2, { bounces: 1 }),
    done("c", 3, { ciFixes: 1 }),
    done("d", 4),
  ];
  assert.equal(measures({ items }).firstPassYield, "50%");
});

test("a scenario that is a script test joins pnpm lint's node --test list", async () => {
  const { registerScriptTests } = await import("./scenarios.mjs");
  const pkg = `${JSON.stringify({ scripts: { lint: "biome check . && node --test scripts/a.test.mjs" } }, null, 2)}\n`;
  const out = registerScriptTests(pkg, [
    "scripts/b.test.mjs",
    "packages/x/test/y.test.ts",
  ]);
  assert.equal(
    JSON.parse(out).scripts.lint,
    "biome check . && node --test scripts/a.test.mjs scripts/b.test.mjs",
  );
  assert.equal(registerScriptTests(out, ["scripts/b.test.mjs"]), null);
});

test("isRework: by role, and what happened to the item before the session started", async () => {
  const { isRework } = await import("./measures.mjs");
  const item = {
    id: "i1",
    history: [
      { event: "built", at: "2026-12-01T10:00:00Z" },
      { event: "verify-fail", at: "2026-12-01T11:00:00Z" },
      { event: "contract-drift", at: "2026-12-01T13:00:00Z" },
    ],
  };
  const rec = (role, startedAt) => ({ item: "i1", role, startedAt });
  assert.equal(isRework(item, rec("builder", "2026-12-01T09:00:00Z")), false);
  assert.equal(isRework(item, rec("builder", "2026-12-01T12:00:00Z")), true);
  assert.equal(isRework(item, rec("ci-fixer", "2026-12-01T09:00:00Z")), true);
  assert.equal(isRework(item, rec("contract", "2026-12-01T12:00:00Z")), false);
  assert.equal(isRework(item, rec("contract", "2026-12-01T14:00:00Z")), true);
  assert.equal(isRework(item, rec("verifier", "2026-12-01T14:00:00Z")), false);
  for (const event of ["design-fail", "walkthrough-comment", "owner-send-back"])
    assert.equal(
      isRework(
        { history: [{ event, at: "2026-12-01T11:00:00Z" }] },
        rec("builder", "2026-12-01T12:00:00Z"),
      ),
      true,
    );
});

test("tokenTotals: by item, model, role and rework, zeros with no sessions", async () => {
  const { tokenTotals } = await import("./measures.mjs");
  const zero = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0, cost: 0 };
  assert.deepEqual(tokenTotals({ items: [], sessions: [], cost: () => 0 }), {
    total: zero,
    byItem: {},
    byModel: {},
    byRole: {},
    byRework: { first: zero, rework: zero },
    sessions: [],
  });
  const k = { input: 1, cacheWrite: 2, cacheRead: 3, output: 4 };
  const t = tokenTotals({
    items: [{ id: "i1", history: [] }],
    sessions: [
      {
        record: { item: "i1", role: "builder", startedAt: "x" },
        kinds: { opus: k },
      },
      {
        record: { item: "i1", role: "ci-fixer", startedAt: "x" },
        kinds: { sonnet: k, opus: k },
      },
    ],
    cost: (kinds, model) => (model === "opus" ? 1 : 0.5),
  });
  assert.deepEqual(t.total, {
    input: 3,
    cacheWrite: 6,
    cacheRead: 9,
    output: 12,
    cost: 2.5,
  });
  assert.equal(t.byModel.opus.cost, 2);
  assert.equal(t.byRole["ci-fixer"].cost, 1.5);
  assert.equal(t.byRework.first.cost, 1);
  assert.equal(t.byRework.rework.cost, 1.5);
  assert.equal(t.byItem.i1.input, 3);
});
