// Issue #208: a resumed session's transcript starts with a copy of the one before; each message
// (by its id) is counted once across all of an item's transcripts: in the item's tokens (kim's
// card), its list cost (the budget), and the measures' kinds, models and plan cost.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { newItem } from "./machine.mjs";
import {
  PRICES,
  planCost,
  projectDir,
  workspaceCost,
  workspaceTokens,
} from "./tokens.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const tmp = (name) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)));
const GIT_ENV = {
  GIT_AUTHOR_NAME: "f",
  GIT_AUTHOR_EMAIL: "f@x",
  GIT_COMMITTER_NAME: "f",
  GIT_COMMITTER_EMAIL: "f@x",
};

const N = 7;
const usage = (n = N) => ({
  input_tokens: n,
  cache_creation_input_tokens: 2 * n,
  cache_read_input_tokens: 3 * n,
  output_tokens: 4 * n,
});
const kinds = (n) => ({
  input: n,
  cacheWrite: 2 * n,
  cacheRead: 3 * n,
  output: 4 * n,
});
const PER = 10 * N; // one message's tokens
const msg = (id, model = "claude-opus-5-5", u = usage()) =>
  JSON.stringify({ type: "assistant", message: { id, model, usage: u } });
const msgs = (prefix, count, model) =>
  Array.from({ length: count }, (_, i) => msg(`${prefix}${i}`, model));
const listCost = (n, model) => {
  const p = PRICES[model];
  return (
    (n * p.input + 2 * n * p.write + 3 * n * p.read + 4 * n * p.output) / 1e6
  );
};
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);

const WS = "/Users/x/orca/workspaces/kim/factory-i75";
function folder(root) {
  const dir = join(root, projectDir(WS));
  mkdirSync(dir, { recursive: true });
  return dir;
}

test("1. one session of 10 messages: each message counted once", () => {
  const a = tmp("i208-1");
  writeFileSync(join(folder(a), "s1.jsonl"), msgs("m", 10).join("\n"));
  assert.equal(workspaceTokens(WS, { roots: [a] }), 10 * PER);
  close(workspaceCost(WS, { roots: [a] }), listCost(10 * N, "claude-opus-5-5"));
});

test("2. a resumed session copying the 65 messages before it and adding 10: the 65 once, the 10 added", () => {
  const a = tmp("i208-2");
  const first = msgs("m", 65);
  writeFileSync(join(folder(a), "s1.jsonl"), first.join("\n"));
  writeFileSync(
    join(folder(a), "s2.jsonl"),
    [...first, ...msgs("n", 10)].join("\n"),
  );
  assert.equal(workspaceTokens(WS, { roots: [a] }), 75 * PER);
  // The budget's list cost too.
  close(workspaceCost(WS, { roots: [a] }), listCost(75 * N, "claude-opus-5-5"));
});

test("3. the same session in ~/.claude and in an Orca profile's projects folder: counted once", () => {
  const a = tmp("i208-3a");
  const b = tmp("i208-3b");
  writeFileSync(join(folder(a), "s1.jsonl"), msgs("m", 4).join("\n"));
  writeFileSync(join(folder(b), "s1.jsonl"), msgs("m", 5).join("\n"));
  // And its resume, in the profile only.
  writeFileSync(
    join(folder(b), "s2.jsonl"),
    [...msgs("m", 5), ...msgs("n", 2)].join("\n"),
  );
  assert.equal(workspaceTokens(WS, { roots: [a, b] }), 7 * PER);
  close(
    workspaceCost(WS, { roots: [a, b] }),
    listCost(7 * N, "claude-opus-5-5"),
  );
});

test("4. a message whose usage repeats on several content lines: counted once, in its transcript and its resume", () => {
  const a = tmp("i208-4");
  const lines = [msg("m1"), msg("m1"), msg("m1"), msg("m2"), "not json"];
  writeFileSync(join(folder(a), "s1.jsonl"), lines.join("\n"));
  writeFileSync(
    join(folder(a), "s2.jsonl"),
    [...lines, msg("n1"), msg("n1")].join("\n"),
  );
  assert.equal(workspaceTokens(WS, { roots: [a] }), 3 * PER);
});

// The measures, through `factory measures --json` (as tokens-by-session.test.mjs).
function setup(sessions) {
  const base = tmp("i208");
  const root = join(base, "repo");
  const state = join(base, "state");
  const home = join(base, "home");
  mkdirSync(join(root, ".factory"), { recursive: true });
  mkdirSync(home);
  const git = (...a) =>
    execFileSync("git", a, {
      cwd: root,
      env: { ...process.env, ...GIT_ENV },
      stdio: "ignore",
    });
  git("init", "-q", "-b", "main");
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "twooheight",
  repo: "me/twooheight",
  paths: { state: ${JSON.stringify(state)}, home: ${JSON.stringify(join(base, "hidden"))} },
};
`,
  );
  git("add", ".");
  git("commit", "-q", "-m", "init");
  const items = {
    i1: {
      ...newItem({ id: "i1", kind: "factory", title: "One", source: {} }),
      station: "done",
      pr: 1,
      history: [
        { event: "built", at: "2026-12-01T10:00:00Z" },
        { event: "verify-fail", at: "2026-12-01T11:00:00Z" },
        { event: "merged", at: "2026-12-01T15:00:00Z" },
      ],
    },
    i2: {
      ...newItem({ id: "i2", kind: "factory", title: "Two", source: {} }),
      station: "build",
      history: [],
    },
  };
  mkdirSync(state, { recursive: true });
  writeFileSync(
    join(state, "state.json"),
    JSON.stringify({ version: 1, items, line: "running", parallel: 2 }),
  );
  const configDir = join(base, "profile");
  const shared = join(base, "work", "shared");
  for (const [i, s] of sessions.entries()) {
    const cwd = s.sharedFolder ? shared : join(base, "work", s.item);
    const record = {
      item: s.item,
      role: s.role,
      station: s.role,
      startedAt: s.startedAt,
      pid: 1000 + i,
      sessionId: s.sessionId,
      cwd,
      configDir,
      ...(s.resumed ? { resumed: true } : {}),
    };
    if (s.item) {
      mkdirSync(join(state, "sessions", s.item), { recursive: true });
      writeFileSync(
        join(state, "sessions", s.item, `${record.sessionId}-${i}.json`),
        JSON.stringify(record),
      );
    }
    const dir = join(configDir, "projects", projectDir(cwd));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${record.sessionId}.jsonl`), s.lines.join("\n"));
  }
  const bin = join(base, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "gh"),
    `#!/bin/sh\nif [ "$1" = pr ] || [ "$1" = run ]; then echo '[]'; else exit 1; fi\n`,
  );
  chmodSync(join(bin, "gh"), 0o755);
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("FACTORY_")),
  );
  Object.assign(env, {
    PATH: `${bin}:${process.env.PATH}`,
    HOME: home,
    FACTORY_ENGINE_HOME: join(base, "engine"),
    FACTORY_NO_RETRO: "1",
  });
  const r = spawnSync(
    process.execPath,
    [FACTORY, "measures", "--json", "--project", root],
    { cwd: base, env, encoding: "utf8" },
  );
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout).tokens;
}

// i1's first build on Opus (65 messages), then, after the verify failure, its resume: a copy of
// the 65 and 10 new messages on Sonnet.
const FIRST = msgs("m", 65, "claude-opus-5-5");
const RESUMED = [
  {
    item: "i1",
    role: "builder",
    sessionId: "58ec0868",
    startedAt: "2026-12-01T09:00:00Z",
    lines: FIRST,
  },
  {
    item: "i1",
    role: "builder",
    sessionId: "e3eb14ec",
    startedAt: "2026-12-01T12:00:00Z",
    resumed: true,
    lines: [...FIRST, ...msgs("n", 10, "claude-sonnet-5-5")],
  },
];
const plan = (n, model) => planCost(kinds(n), model, 0.045);

test("5. a resumed session: the measures count the copied messages under the first session only", () => {
  const t = setup(RESUMED);
  assert.deepEqual({ ...t.byItem.i1, cost: 0 }, { ...kinds(75 * N), cost: 0 });
  assert.deepEqual({ ...t.total, cost: 0 }, { ...kinds(75 * N), cost: 0 });
  assert.deepEqual(
    { ...t.byModel.opus, cost: 0 },
    { ...kinds(65 * N), cost: 0 },
  );
  assert.deepEqual(
    { ...t.byModel.sonnet, cost: 0 },
    { ...kinds(10 * N), cost: 0 },
  );
  assert.equal(t.byRole.builder.input, 75 * N);
  // The first build is first-time work; only the resume's own 10 messages are rework.
  assert.equal(t.byRework.first.input, 65 * N);
  assert.equal(t.byRework.rework.input, 10 * N);
  const s = Object.fromEntries(t.sessions.map((x) => [x.sessionId, x]));
  close(s["58ec0868"].cost, plan(65 * N, "opus"));
  close(s.e3eb14ec.cost, plan(10 * N, "sonnet"));
});

test("6. a resumed session: the item's plan cost prices the copied messages once", () => {
  const t = setup(RESUMED);
  const want = plan(65 * N, "opus") + plan(10 * N, "sonnet");
  close(t.byItem.i1.cost, want);
  close(t.total.cost, want);
  close(t.byModel.opus.cost, plan(65 * N, "opus"));
  close(t.byRework.rework.cost, plan(10 * N, "sonnet"));
});

test("7. two items whose transcripts are in the same projects folder: each counts only its own messages", () => {
  const t = setup([
    { ...RESUMED[0], sharedFolder: true },
    { ...RESUMED[1], sharedFolder: true },
    {
      item: "i2",
      role: "contract",
      sessionId: "c0ffee01",
      startedAt: "2026-12-02T09:00:00Z",
      sharedFolder: true,
      lines: msgs("k", 3, "claude-opus-5-5"),
    },
    // A transcript in the folder that no item's session recorded.
    {
      sessionId: "deadbeef",
      startedAt: "2026-12-02T10:00:00Z",
      sharedFolder: true,
      lines: msgs("z", 50, "claude-opus-5-5"),
    },
  ]);
  assert.equal(t.byItem.i1.input, 75 * N);
  assert.equal(t.byItem.i2.input, 3 * N);
  assert.equal(t.total.input, 78 * N);
  close(t.byItem.i2.cost, plan(3 * N, "opus"));
});
