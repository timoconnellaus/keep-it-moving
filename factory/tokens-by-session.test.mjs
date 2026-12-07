// Issue #133, through the `factory` command: `factory measures --json` adds `tokens`, every
// recorded session's tokens by kind, item, model, role and rework, at the plan's rates
// (`plan.factor`, 0.045 unless the config sets it; a bad one is refused).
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
import { planCost, projectDir } from "./tokens.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const tmp = (name) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)));
const GIT_ENV = {
  GIT_AUTHOR_NAME: "f",
  GIT_AUTHOR_EMAIL: "f@x",
  GIT_COMMITTER_NAME: "f",
  GIT_COMMITTER_EMAIL: "f@x",
};

const msg = (id, model, usage) =>
  JSON.stringify({ type: "assistant", message: { id, model, usage } });
const usage = (n) => ({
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

function setup({ plan, sessions = [] } = {}) {
  const base = tmp("i133");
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
  name: "onethirtythree",
  repo: "me/onethirtythree",
  paths: { state: ${JSON.stringify(state)}, home: ${JSON.stringify(join(base, "hidden"))} },${plan ? `\n  plan: ${plan},` : ""}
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
  for (const [i, s] of sessions.entries()) {
    const cwd = join(base, "work", s.cwd ?? s.item);
    const record = {
      item: s.item,
      role: s.role,
      station: s.role,
      startedAt: s.startedAt,
      pid: 1000 + i,
      sessionId: s.sessionId ?? `s${i}`,
      cwd,
      configDir,
      ...(s.resumed ? { resumed: s.resumed } : {}),
    };
    mkdirSync(join(state, "sessions", s.item), { recursive: true });
    writeFileSync(
      join(state, "sessions", s.item, `${record.sessionId}-${i}.json`),
      JSON.stringify(record),
    );
    if (s.lines) {
      const dir = join(configDir, "projects", projectDir(cwd));
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${record.sessionId}.jsonl`), s.lines.join("\n"));
      if (s.unrecorded)
        writeFileSync(join(dir, "unrecorded.jsonl"), s.unrecorded.join("\n"));
    }
  }
  mkdirSync(join(state, "sessions", "i1"), { recursive: true });
  writeFileSync(
    join(state, "sessions", "i1", "launch.json"),
    JSON.stringify({ role: "builder" }),
  );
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
  return (...args) =>
    spawnSync(process.execPath, [FACTORY, ...args, "--project", root], {
      cwd: base,
      env,
      encoding: "utf8",
    });
}

const SESSIONS = [
  // i1's first builder (before the verify failure): Opus, with a Fable advisor; its message
  // repeated on two lines.
  {
    item: "i1",
    role: "builder",
    startedAt: "2026-12-01T09:00:00Z",
    lines: [
      msg("a1", "claude-opus-5-5", {
        ...usage(10),
        iterations: [
          { type: "advisor_message", model: "claude-fable-5-2", ...usage(1) },
        ],
      }),
      msg("a1", "claude-opus-5-5", usage(10)),
      "not json",
    ],
  },
  // i1's builder after the verify failure: rework.
  {
    item: "i1",
    role: "builder",
    startedAt: "2026-12-01T12:00:00Z",
    lines: [msg("b1", "claude-opus-5-5", usage(100))],
  },
  // i1's CI fixer, on Sonnet: always rework.
  {
    item: "i1",
    role: "ci-fixer",
    startedAt: "2026-12-01T14:00:00Z",
    lines: [msg("c1", "claude-sonnet-5-5", usage(1000))],
  },
  // i2's contract, first time.
  {
    item: "i2",
    role: "contract",
    startedAt: "2026-12-02T09:00:00Z",
    lines: [msg("d1", "claude-opus-5-5", usage(5))],
  },
  // A session whose transcript is gone adds nothing.
  { item: "i2", role: "verifier", startedAt: "2026-12-02T10:00:00Z" },
];

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);
const tokensOf = (r) => {
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout).tokens;
};

test("factory measures --json: every session's tokens by item, model, role and rework, at plan rates", () => {
  const factory = setup({ sessions: SESSIONS });
  const r = factory("measures", "--json");
  const t = tokensOf(r);
  const m = JSON.parse(r.stdout);
  for (const k of ["window", "escapeRate", "firstPassYield", "holds"])
    assert.ok(k in m, `measures lost ${k}`);
  const cost = (n, model) => planCost(kinds(n), model, 0.045);
  assert.deepEqual({ ...t.total, cost: 0 }, { ...kinds(1116), cost: 0 });
  close(
    t.total.cost,
    cost(115, "opus") + cost(1, "fable") + cost(1000, "sonnet"),
  );
  assert.deepEqual(Object.keys(t.byItem).sort(), ["i1", "i2"]);
  assert.deepEqual(Object.keys(t.byModel).sort(), ["fable", "opus", "sonnet"]);
  assert.deepEqual(Object.keys(t.byRole).sort(), [
    "builder",
    "ci-fixer",
    "contract",
  ]);
  assert.equal(t.byItem.i2.input, 5);
  assert.equal(t.byModel.opus.input, 115);
  assert.equal(t.byModel.fable.output, 4);
  assert.equal(t.byRole.builder.input, 111);
  assert.equal(t.byRework.first.input, 16);
  assert.equal(t.byRework.rework.input, 1100);
  close(t.byRework.rework.cost, cost(100, "opus") + cost(1000, "sonnet"));
  const plain = factory("measures");
  assert.equal(plain.status, 0, plain.stderr);
  assert.match(plain.stdout, /tokens /);
});

test("factory measures --json: zeros with no sessions, the factor the config sets, a bad one refused", () => {
  const zero = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0, cost: 0 };
  assert.deepEqual(tokensOf(setup()("measures", "--json")), {
    total: zero,
    byItem: {},
    byModel: {},
    byRole: {},
    byRework: { first: zero, rework: zero },
    sessions: [],
  });
  const t = tokensOf(
    setup({ plan: "{ factor: 0.1 }", sessions: SESSIONS.slice(3) })(
      "measures",
      "--json",
    ),
  );
  close(t.total.cost, planCost(kinds(5), "opus", 0.1));
  const r = setup({ plan: "{ factor: -1 }" })("measures", "--json");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr + r.stdout, /plan\.factor/);
});

test("factory measures --json: a resumed session adds only its new messages, the copies under the first", () => {
  const first = msg("a1", "claude-opus-5-5", usage(10));
  const t = tokensOf(
    setup({
      sessions: [
        {
          item: "i1",
          role: "builder",
          startedAt: "2026-12-01T09:00:00Z",
          sessionId: "first",
          lines: [first],
        },
        {
          item: "i1",
          role: "ci-fixer",
          startedAt: "2026-12-01T14:00:00Z",
          resumed: "first",
          lines: [first, msg("c1", "claude-sonnet-5-5", usage(1000))],
        },
      ],
    })("measures", "--json"),
  );
  const opus = planCost(kinds(10), "opus", 0.045);
  const sonnet = planCost(kinds(1000), "sonnet", 0.045);
  assert.deepEqual({ ...t.total, cost: 0 }, { ...kinds(1010), cost: 0 });
  close(t.total.cost, opus + sonnet);
  assert.equal(t.byItem.i1.input, 1010);
  assert.equal(t.byModel.opus.input, 10);
  assert.equal(t.byRole.builder.input, 10);
  assert.equal(t.byRole["ci-fixer"].input, 1000);
  assert.equal(t.byRework.first.input, 10);
  assert.equal(t.byRework.rework.input, 1000);
  close(t.sessions[0].cost, opus);
  close(t.sessions[1].cost, sonnet);
});

test("factory measures --json: items sharing a projects folder count only their own recorded sessions", () => {
  const shared = msg("m1", "claude-opus-5-5", usage(10));
  const session = (item, n) => ({
    item,
    role: "builder",
    startedAt: `2026-12-02T0${n}:00:00Z`,
    cwd: "same",
    lines: [shared],
  });
  const t = tokensOf(
    setup({
      sessions: [
        {
          ...session("i1", 1),
          unrecorded: [msg("z1", "claude-opus-5-5", usage(500))],
        },
        session("i2", 2),
      ],
    })("measures", "--json"),
  );
  assert.equal(t.total.input, 20);
  assert.equal(t.byItem.i1.input, 10);
  assert.equal(t.byItem.i2.input, 10);
});
