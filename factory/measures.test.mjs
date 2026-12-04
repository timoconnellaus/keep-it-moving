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
