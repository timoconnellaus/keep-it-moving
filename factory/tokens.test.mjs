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

test("a message counts once, without cache reads", () => {
  const text = [
    line("m1", u),
    line("m1", u),
    line("m2", u),
    "not json",
    '{"type":"user"}',
  ].join("\n");
  assert.equal(countTokens(text), 222);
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
  assert.equal(workspaceTokens(ws, { roots: [a, b] }), 333);
  assert.equal(workspaceTokens("/nowhere", { roots: [a, b] }), null);
  assert.equal(workspaceTokens(null, { roots: [a] }), null);
});
