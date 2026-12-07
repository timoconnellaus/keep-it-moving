import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { countTokens, projectDir, workspaceTokens } from "./tokens.mjs";

const line = (id, u) =>
  JSON.stringify({ type: "assistant", message: { id, usage: u } });
const u = {
  input_tokens: 10,
  cache_creation_input_tokens: 100,
  cache_read_input_tokens: 5000,
  output_tokens: 1,
};

test("a message counts once, cache reads included", () => {
  const text = [
    line("m1", u),
    line("m1", u),
    line("m2", u),
    "not json",
    '{"type":"user"}',
  ].join("\n");
  assert.equal(countTokens(text), 10222);
});

test("a workspace's sessions, each counted once across roots, with subagents", () => {
  const ws = "/Users/x/orca/workspaces/composable-os/factory-i1";
  assert.equal(
    projectDir(ws),
    "-Users-x-orca-workspaces-composable-os-factory-i1",
  );
  const a = mkdtempSync(join(tmpdir(), "tok-a-"));
  const b = mkdtempSync(join(tmpdir(), "tok-b-"));
  for (const root of [a, b])
    mkdirSync(join(root, projectDir(ws), "s1", "subagents"), {
      recursive: true,
    });
  writeFileSync(join(a, projectDir(ws), "s1.jsonl"), line("m1", u));
  writeFileSync(
    join(b, projectDir(ws), "s1.jsonl"),
    [line("m1", u), line("m2", u)].join("\n"),
  );
  writeFileSync(
    join(a, projectDir(ws), "s1", "subagents", "x.jsonl"),
    line("m3", u),
  );
  assert.equal(workspaceTokens(ws, { roots: [a, b] }), 15333);
  assert.equal(workspaceTokens("/nowhere", { roots: [a, b] }), null);
  assert.equal(workspaceTokens(null, { roots: [a] }), null);
});

test("a resumed session's copied messages count once, in tokens and cost", async () => {
  const { workspaceCost, countCost } = await import("./tokens.mjs");
  const ws = "/Users/x/orca/workspaces/composable-os/factory-i2";
  const a = mkdtempSync(join(tmpdir(), "tok-r-"));
  const b = mkdtempSync(join(tmpdir(), "tok-s-"));
  for (const root of [a, b])
    mkdirSync(join(root, projectDir(ws)), { recursive: true });
  const anon = JSON.stringify({ message: { usage: u } });
  writeFileSync(
    join(a, projectDir(ws), "s1.jsonl"),
    [line("m1", u), line("m2", u), anon].join("\n"),
  );
  // The resume, in another root, and a copy of the first session there too.
  writeFileSync(
    join(b, projectDir(ws), "s2.jsonl"),
    [line("m1", u), line("m2", u), line("m3", u)].join("\n"),
  );
  writeFileSync(
    join(b, projectDir(ws), "s1.jsonl"),
    [line("m1", u), anon].join("\n"),
  );
  const distinct = ["m1", "m2", "m3", "m4"].map((id) => line(id, u));
  const roots = [a, b];
  // Twice: the second call reads the cached parses.
  for (let n = 0; n < 2; n++) {
    assert.equal(workspaceTokens(ws, { roots }), 4 * 5111);
    const cost = workspaceCost(ws, { roots });
    assert.ok(Math.abs(cost - countCost(distinct.join("\n"))) < 1e-9);
  }
});

test("an advisor's turns count on the advisor's model, though the message's totals leave them out", async () => {
  const { countCost } = await import("./tokens.mjs");
  // From a real `claude --advisor opus` run (2026-12-04): Sonnet's message, Opus's advice inside.
  const msg = (id) =>
    JSON.stringify({
      type: "assistant",
      message: {
        id,
        model: "claude-sonnet-5-5",
        usage: {
          input_tokens: 4,
          output_tokens: 31,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
          iterations: [
            { type: "message", input_tokens: 2, output_tokens: 26 },
            {
              type: "advisor_message",
              model: "claude-opus-5-5",
              input_tokens: 28377,
              output_tokens: 173,
            },
          ],
        },
      },
    });
  const text = [msg("m1"), msg("m1")].join("\n");
  assert.equal(countTokens(text), 4 + 31 + 28377 + 173);
  const sonnet = (4 * 2 + 31 * 10) / 1e6;
  const opus = (28377 * 4 + 173 * 20) / 1e6;
  assert.ok(Math.abs(countCost(text) - (sonnet + opus)) < 1e-9);
});

test("countKinds: each kind by model, each message once, advisors on their own model", async () => {
  const { countKinds } = await import("./tokens.mjs");
  const msg = (id, model, usage) =>
    JSON.stringify({ type: "assistant", message: { id, model, usage } });
  const text = [
    msg("m1", "claude-opus-5-5", u),
    msg("m1", "claude-opus-5-5", u),
    msg("m2", "claude-sonnet-5-5-20261101", {
      input_tokens: 3,
      output_tokens: 4,
      iterations: [
        {
          type: "advisor_message",
          model: "claude-opus-5-5",
          input_tokens: 7,
          cache_read_input_tokens: 9,
          output_tokens: 1,
        },
      ],
    }),
    "not json",
    '{"type":"user","message":{"content":"usage"}}',
  ].join("\n");
  assert.deepEqual(countKinds(text), {
    opus: { input: 17, cacheWrite: 100, cacheRead: 5009, output: 2 },
    sonnet: { input: 3, cacheWrite: 0, cacheRead: 0, output: 4 },
  });
  assert.deepEqual(countKinds(""), {});
});

test("planCost: list rates × the plan's factor, by short name or id, unknown as Opus", async () => {
  const { planCost, PRICES } = await import("./tokens.mjs");
  const { PLAN_FACTOR } = await import("./project.mjs");
  const k = { input: 1e6, cacheWrite: 1e6, cacheRead: 1e6, output: 1e6 };
  const list = (p) => p.input + p.write + p.read + p.output;
  assert.ok(
    Math.abs(planCost(k, "opus", 1) - list(PRICES["claude-opus-5-5"])) < 1e-9,
  );
  assert.ok(
    Math.abs(
      planCost(k, "claude-sonnet-5-5") -
        list(PRICES["claude-sonnet-5-5"]) * PLAN_FACTOR,
    ) < 1e-9,
  );
  assert.equal(planCost(k, "haiku", 0.1), planCost(k, "claude-haiku-5-5", 0.1));
  assert.equal(planCost(k, "mystery", 1), planCost(k, "opus", 1));
  assert.equal(PLAN_FACTOR, 0.045);
});

test("a workspace's tokens by kind, summed over models, advisor turns and resumes once", async () => {
  const { workspaceKinds } = await import("./tokens.mjs");
  const ws = "/Users/x/orca/workspaces/composable-os/factory-i3";
  const a = mkdtempSync(join(tmpdir(), "tok-k-"));
  const b = mkdtempSync(join(tmpdir(), "tok-l-"));
  for (const root of [a, b])
    mkdirSync(join(root, projectDir(ws)), { recursive: true });
  const advised = {
    ...u,
    iterations: [
      {
        type: "advisor_message",
        model: "claude-sonnet-5-5",
        input_tokens: 7,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 9,
        output_tokens: 2,
      },
    ],
  };
  writeFileSync(
    join(a, projectDir(ws), "s1.jsonl"),
    [line("m1", u), line("m2", advised)].join("\n"),
  );
  // A resume in another root repeats m1 and m2.
  writeFileSync(
    join(b, projectDir(ws), "s2.jsonl"),
    [line("m1", u), line("m2", advised), line("m3", u)].join("\n"),
  );
  const kinds = workspaceKinds(ws, { roots: [a, b] });
  assert.deepEqual(kinds, {
    input: 37,
    cacheWrite: 300,
    cacheRead: 15009,
    output: 5,
  });
  assert.equal(
    kinds.input + kinds.cacheWrite + kinds.cacheRead + kinds.output,
    workspaceTokens(ws, { roots: [a, b] }),
  );
  assert.equal(workspaceKinds("/nowhere", { roots: [a, b] }), null);
  assert.equal(workspaceKinds(null, { roots: [a] }), null);
});
