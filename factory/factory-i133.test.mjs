// Issue #133: each session's tokens by kind (input, cache write, cache read, output) and model,
// costed at plan rates (each model's list rates × the config's `plan.factor`, 0.045 by default),
// and whether the session was rework, read from the item's history.
import assert from "node:assert/strict";
import { test } from "node:test";
import { isRework } from "./measures.mjs";
import { PLAN_FACTOR, validate } from "./project.mjs";
import { countKinds, countTokens, planCost } from "./tokens.mjs";

const near = (a, b, what) =>
  assert.ok(Math.abs(a - b) < 1e-9, `${what}: expected ${b}, got ${a}`);

const line = (id, model, usage) =>
  JSON.stringify({ type: "assistant", message: { id, model, usage } });

test("example 1: an Opus session that read 1M cache tokens and wrote 10k output keeps all four kinds, as opus", () => {
  const text = [
    line("m1", "claude-opus-5-5", {
      input_tokens: 0,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 600_000,
      output_tokens: 4_000,
    }),
    // The same message again (its usage repeats on each content line): counted once.
    line("m1", "claude-opus-5-5", {
      input_tokens: 0,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 600_000,
      output_tokens: 4_000,
    }),
    line("m2", "claude-opus-5-5", {
      input_tokens: 0,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 400_000,
      output_tokens: 6_000,
    }),
    "not json",
    '{"type":"user"}',
  ].join("\n");
  assert.deepEqual(countKinds(text), {
    opus: { input: 0, cacheWrite: 0, cacheRead: 1_000_000, output: 10_000 },
  });
});

test("example 1: its cost at factor 0.045 is (1M × Opus's cache-read rate + 10k × Opus's output rate) × 0.045", () => {
  assert.equal(PLAN_FACTOR, 0.045);
  const kinds = {
    input: 0,
    cacheWrite: 0,
    cacheRead: 1_000_000,
    output: 10_000,
  };
  // Opus list: cache read $0.20/M, output $20/M.
  const list = (1_000_000 * 0.2 + 10_000 * 20) / 1e6;
  near(planCost(kinds, "opus"), list * 0.045, "default factor");
  near(planCost(kinds, "opus", 0.045), list * 0.045, "factor 0.045");
  near(planCost(kinds, "claude-opus-5-5", 0.045), list * 0.045, "by model id");
});

test("every kind is priced: input, cache write, cache read and output", () => {
  const kinds = {
    input: 1_000,
    cacheWrite: 2_000,
    cacheRead: 3_000,
    output: 4_000,
  };
  const list = (1_000 * 4 + 2_000 * 5 + 3_000 * 0.2 + 4_000 * 20) / 1e6;
  near(planCost(kinds, "opus", 1), list, "factor 1 is the list price");
});

test("example 2: at factor 0.1 the same session costs 0.1/0.045 times as much", () => {
  const kinds = {
    input: 0,
    cacheWrite: 0,
    cacheRead: 1_000_000,
    output: 10_000,
  };
  near(
    planCost(kinds, "opus", 0.1),
    (planCost(kinds, "opus", 0.045) * 0.1) / 0.045,
    "factor 0.1",
  );
});

test("example 4: the same tokens on Sonnet cost half as much as on Opus (each model keeps its list ratio)", () => {
  const kinds = {
    input: 0,
    cacheWrite: 0,
    cacheRead: 1_000_000,
    output: 10_000,
  };
  near(
    planCost(kinds, "sonnet", 0.045),
    planCost(kinds, "opus", 0.045) / 2,
    "sonnet",
  );
  near(planCost(kinds, "claude-sonnet-5-5"), planCost(kinds, "sonnet"), "id");
});

test("an advisor's turns count on the advisor's model", () => {
  const text = line("m1", "claude-sonnet-5-5", {
    input_tokens: 4,
    output_tokens: 31,
    cache_read_input_tokens: 100,
    cache_creation_input_tokens: 7,
    iterations: [
      { type: "message", input_tokens: 2, output_tokens: 26 },
      {
        type: "advisor_message",
        model: "claude-opus-5-5",
        input_tokens: 28_377,
        output_tokens: 173,
      },
    ],
  });
  assert.deepEqual(countKinds(text), {
    sonnet: { input: 4, cacheWrite: 7, cacheRead: 100, output: 31 },
    opus: { input: 28_377, cacheWrite: 0, cacheRead: 0, output: 173 },
  });
});

test("tokens.mjs no longer leaves cache reads out of the count", () => {
  const u = {
    input_tokens: 10,
    cache_creation_input_tokens: 100,
    cache_read_input_tokens: 5000,
    output_tokens: 1,
  };
  const text = [
    line("m1", "claude-opus-5-5", u),
    line("m1", "claude-opus-5-5", u),
    line("m2", "claude-opus-5-5", u),
  ].join("\n");
  assert.equal(countTokens(text), 2 * 5111);
});

test("an empty transcript has no tokens", () => {
  assert.deepEqual(countKinds(""), {});
});

// The config's plan factor.
const cfg = (plan) =>
  validate(
    { name: "kim", repo: "me/kim", ...(plan === undefined ? {} : { plan }) },
    { root: "/r/kim" },
  );

test("example 2: the plan factor defaults to 0.045 and is read from plan: { factor }", () => {
  assert.equal(cfg().plan.factor, 0.045);
  assert.equal(cfg({}).plan.factor, 0.045);
  assert.equal(cfg({ factor: 0.1 }).plan.factor, 0.1);
  assert.equal(cfg({ factor: 1 }).plan.factor, 1);
});

test("example 2: a plan factor of -1, 0 or not a number is refused", () => {
  for (const factor of [-1, 0, "0.1", Number.NaN, Number.POSITIVE_INFINITY])
    assert.throws(() => cfg({ factor }), /plan\.factor/, `factor ${factor}`);
  assert.throws(() => cfg({ factor: 0.1, other: 1 }), /plan/);
});

// Rework, from the item's history before the session started.
const at = (m) => `2026-12-01T10:${String(m).padStart(2, "0")}:00.000Z`;
const item = (...events) => ({
  id: "i1",
  history: events.map(([event, m]) => ({ event, at: at(m) })),
});
const session = (role, m) => ({ item: "i1", role, startedAt: at(m) });

test("example 3: the item's first builder session is not rework; one after a verify-fail is", () => {
  const i = item(
    ["added", 0],
    ["contract-ok", 5],
    ["built", 20],
    ["verify-fail", 30],
    ["built", 45],
  );
  assert.equal(isRework(i, session("builder", 10)), false);
  assert.equal(isRework(i, session("builder", 35)), true);
});

test("a builder session after any send-back is rework: design check, the owner's walkthrough comment or send-back", () => {
  for (const back of ["design-fail", "walkthrough-comment", "owner-send-back"])
    assert.equal(
      isRework(item(["contract-ok", 5], [back, 30]), session("builder", 35)),
      true,
      back,
    );
});

test("a CI fix round is rework", () => {
  const i = item(["contract-ok", 5], ["ci-failed", 30]);
  assert.equal(isRework(i, session("ci-fixer", 35)), true);
});

test("a second contract after a drift is rework; the first contract is not", () => {
  const i = item(["added", 0], ["contract-drift", 10], ["resolve", 20]);
  assert.equal(isRework(i, session("contract", 1)), false);
  assert.equal(isRework(i, session("contract", 25)), true);
});

test("a verifier's or designer's session is first-time work", () => {
  const i = item(["contract-ok", 5], ["verify-fail", 30]);
  assert.equal(isRework(i, session("verifier", 40)), false);
  assert.equal(isRework(i, session("designer", 40)), false);
});
