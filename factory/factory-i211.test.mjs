// Factory item i211 (issue #211): an item shows its input, output and cache hit %, not one token
// total. The engine works out each item's tokens by kind, over every session in its workspace
// (each message once, advisor turns included), and kim's snapshot carries them on the item.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { toSnapshot } from "./kim.mjs";
import { apply, newItem } from "./machine.mjs";
import { projectDir, workspaceKinds } from "./tokens.mjs";

const tmp = (name) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)));
const WS = "/Users/x/orca/workspaces/kim/factory-i9211";
function folder(root, ws = WS) {
  const dir = join(root, projectDir(ws));
  mkdirSync(dir, { recursive: true });
  return dir;
}
const msg = (id, usage, model = "claude-opus-5-5") =>
  JSON.stringify({ type: "assistant", message: { id, model, usage } });

test("example 1: an item's sessions are summed by kind: input, cache writes, cache reads, output", () => {
  const a = tmp("i211-1");
  writeFileSync(
    join(folder(a), "s1.jsonl"),
    [
      msg("m1", {
        input_tokens: 300,
        cache_creation_input_tokens: 500_000,
        cache_read_input_tokens: 8_000_000,
        output_tokens: 60_000,
      }),
      msg(
        "m2",
        {
          input_tokens: 88,
          cache_creation_input_tokens: 100_000,
          cache_read_input_tokens: 500_000,
          output_tokens: 9_000,
        },
        "claude-sonnet-5-5",
      ),
    ].join("\n"),
  );
  assert.deepEqual(workspaceKinds(WS, { roots: [a] }), {
    input: 388,
    cacheWrite: 600_000,
    cacheRead: 8_500_000,
    output: 69_000,
  });
});

test("example 2: an item with no sessions has no kinds", () => {
  const a = tmp("i211-2");
  assert.equal(workspaceKinds(WS, { roots: [a] }), null);
  assert.equal(workspaceKinds(null, { roots: [a] }), null);
});

test("example 5: an advisor's turns are counted, under the message that carries them", () => {
  const a = tmp("i211-5");
  writeFileSync(
    join(folder(a), "s1.jsonl"),
    msg("m1", {
      input_tokens: 4,
      cache_creation_input_tokens: 10,
      cache_read_input_tokens: 100,
      output_tokens: 31,
      iterations: [
        { type: "message", input_tokens: 2, output_tokens: 26 },
        {
          type: "advisor_message",
          model: "claude-opus-5-5",
          input_tokens: 28_377,
          cache_creation_input_tokens: 5,
          cache_read_input_tokens: 7,
          output_tokens: 173,
        },
      ],
    }),
  );
  assert.deepEqual(workspaceKinds(WS, { roots: [a] }), {
    input: 4 + 28_377,
    cacheWrite: 10 + 5,
    cacheRead: 100 + 7,
    output: 31 + 173,
  });
});

test("example 7: a resumed session's copied messages are counted once", () => {
  const a = tmp("i211-7");
  const u = {
    input_tokens: 1,
    cache_creation_input_tokens: 2,
    cache_read_input_tokens: 3,
    output_tokens: 4,
  };
  const first = Array.from({ length: 5 }, (_, i) => msg(`m${i}`, u));
  writeFileSync(join(folder(a), "s1.jsonl"), first.join("\n"));
  writeFileSync(
    join(folder(a), "s2.jsonl"),
    [...first, msg("n1", u), msg("n2", u)].join("\n"),
  );
  assert.deepEqual(workspaceKinds(WS, { roots: [a] }), {
    input: 7,
    cacheWrite: 14,
    cacheRead: 21,
    output: 28,
  });
});

test("examples 1 and 2: kim's snapshot carries each item's kinds beside its total, null with no sessions", () => {
  // The snapshot reads the transcripts under HOME's ~/.claude/projects.
  const home = tmp("i211-home");
  process.env.HOME = home;
  const ws = "/Users/x/orca/workspaces/kim/factory-i9212";
  writeFileSync(
    join(folder(join(home, ".claude", "projects"), ws), "s1.jsonl"),
    msg("m1", {
      input_tokens: 388,
      cache_creation_input_tokens: 600_000,
      cache_read_input_tokens: 8_500_000,
      output_tokens: 69_000,
    }),
  );
  const worked = apply(
    newItem({ id: "i9212", kind: "issue", title: "Worked" }),
    {
      type: "start",
      worktree: ws,
    },
  );
  const idle = apply(newItem({ id: "i9213", kind: "issue", title: "Idle" }), {
    type: "start",
    worktree: "/Users/x/orca/workspaces/kim/factory-i9213",
  });
  const snap = toSnapshot(
    {
      items: { [worked.id]: worked, [idle.id]: idle },
      ranking: [],
      line: "running",
      lineSince: "2026-12-01T00:00:00.000Z",
      parallel: 2,
      gates: {},
    },
    { plan: { stages: [], ranking: [], pulls: {} } },
  );
  const byId = Object.fromEntries(snap.items.map((i) => [i.id, i]));
  assert.deepEqual(byId.i9212.kinds, {
    input: 388,
    cacheWrite: 600_000,
    cacheRead: 8_500_000,
    output: 69_000,
  });
  // The single total stays, for a kim from before this change.
  assert.equal(byId.i9212.tokens, 388 + 600_000 + 8_500_000 + 69_000);
  assert.equal(byId.i9213.kinds, null);
  assert.equal(byId.i9213.tokens, null);
});
