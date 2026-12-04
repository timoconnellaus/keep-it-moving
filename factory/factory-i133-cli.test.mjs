// Issue #133, through the `factory` command: `factory measures --json` gives every recorded
// session's tokens (by kind, at plan rates) totalled per item, model, role, and first-time versus
// rework. Sessions are the records in the state's sessions/<item>/ folder; each one's tokens come
// from its Claude Code transcript (under the record's configDir).
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { newItem } from "./machine.mjs";
import { projectDir } from "./tokens.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const tmp = (name) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)));

const GIT_ENV = {
  GIT_AUTHOR_NAME: "f",
  GIT_AUTHOR_EMAIL: "f@x",
  GIT_COMMITTER_NAME: "f",
  GIT_COMMITTER_EMAIL: "f@x",
};

const at = (m) => `2026-12-01T10:${String(m).padStart(2, "0")}:00.000Z`;

// i1: contract, a builder, a verify-fail, a second builder, then a CI fix round. i2: one builder.
const ITEMS = {
  i1: {
    ...newItem({
      id: "i1",
      kind: "factory",
      title: "One",
      source: { issue: 1 },
    }),
    station: "ci",
    bounces: 1,
    ciFixes: 1,
    history: [
      { event: "added", at: at(0) },
      { event: "contract-ok", at: at(9) },
      { event: "built", at: at(19) },
      { event: "verify-fail", at: at(25) },
      { event: "built", at: at(35) },
      { event: "verify-pass", at: at(38) },
      { event: "ci-failed", at: at(40) },
    ],
  },
  i2: {
    ...newItem({
      id: "i2",
      kind: "factory",
      title: "Two",
      source: { issue: 2 },
    }),
    station: "build",
    history: [
      { event: "added", at: at(0) },
      { event: "contract-ok", at: at(5) },
    ],
  },
};

// Each session: its item, role, model, start and the usage of its messages.
const kinds = (input, cacheWrite, cacheRead, output) => ({
  input_tokens: input,
  cache_creation_input_tokens: cacheWrite,
  cache_read_input_tokens: cacheRead,
  output_tokens: output,
});
const SESSIONS = [
  ["i1", "contract", "claude-opus-5-5", 1, [kinds(100, 1000, 50_000, 2000)]],
  // Example 1: an Opus builder that read 1M cache tokens and wrote 10k output (two messages).
  [
    "i1",
    "builder",
    "claude-opus-5-5",
    10,
    [kinds(0, 0, 600_000, 4000), kinds(0, 0, 400_000, 6000)],
  ],
  ["i1", "builder", "claude-opus-5-5", 30, [kinds(0, 0, 200_000, 5000)]],
  ["i1", "ci-fixer", "claude-sonnet-5-5", 41, [kinds(0, 0, 100_000, 1000)]],
  ["i2", "builder", "claude-sonnet-5-5", 6, [kinds(0, 0, 1_000_000, 10_000)]],
];

// List dollars of each session (Opus: 4 / 5 / 0.2 / 20 per M; Sonnet: 2 / 2.5 / 0.1 / 10).
const LIST = {
  contract1: (100 * 4 + 1000 * 5 + 50_000 * 0.2 + 2000 * 20) / 1e6,
  builder1: (1_000_000 * 0.2 + 10_000 * 20) / 1e6,
  builder2: (200_000 * 0.2 + 5000 * 20) / 1e6,
  ci: (100_000 * 0.1 + 1000 * 10) / 1e6,
  i2builder: (1_000_000 * 0.1 + 10_000 * 10) / 1e6,
};

function setup({ plan } = {}) {
  const base = tmp("i133");
  const root = join(base, "repo");
  const state = join(base, "state");
  mkdirSync(join(root, ".factory"), { recursive: true });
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
  paths: { state: ${JSON.stringify(state)}, home: ${JSON.stringify(join(base, "hidden"))} },${plan === undefined ? "" : `\n  plan: ${JSON.stringify(plan)},`}
};
`,
  );
  git("add", ".");
  git("commit", "-q", "-m", "init");
  mkdirSync(state, { recursive: true });
  writeFileSync(
    join(state, "state.json"),
    JSON.stringify({ version: 1, items: ITEMS, line: "running", parallel: 2 }),
  );

  // The sessions' records, and their transcripts under the record's config folder.
  const configDir = join(base, "claude");
  SESSIONS.forEach(([id, role, model, minute, usages], n) => {
    const cwd = join(base, "workspaces", `factory-${id}`);
    const sessionId = `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const dir = join(state, "sessions", id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, `${at(minute).replace(/[:.]/g, "-")}-${9_000_000 + n}.json`),
      JSON.stringify({
        item: id,
        role,
        station: { builder: "build", "ci-fixer": "ci-fix" }[role] ?? role,
        pid: 9_000_000 + n,
        child: null,
        sessionId,
        configDir,
        cwd,
        startedAt: at(minute),
        resumed: false,
      }),
    );
    const tdir = join(configDir, "projects", projectDir(cwd));
    mkdirSync(tdir, { recursive: true });
    const lines = usages.flatMap((usage, k) => {
      const l = JSON.stringify({
        type: "assistant",
        timestamp: at(minute),
        message: { id: `msg-${n}-${k}`, model, usage },
      });
      return [l, l]; // a message's usage repeats on each content line
    });
    writeFileSync(join(tdir, `${sessionId}.jsonl`), lines.join("\n") + "\n");
  });
  // A session whose transcript can't be found adds nothing.
  writeFileSync(
    join(state, "sessions", "i2", `${at(50).replace(/[:.]/g, "-")}-1.json`),
    JSON.stringify({
      item: "i2",
      role: "builder",
      station: "build",
      pid: 1,
      sessionId: "11111111-1111-4111-8111-111111111111",
      configDir: join(base, "nowhere"),
      cwd: join(base, "workspaces", "factory-i2"),
      startedAt: at(50),
    }),
  );

  const bin = join(base, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "gh"),
    `#!/bin/sh\nif [ "$1" = pr ] || [ "$1" = run ]; then echo '[]'; exit 0; fi\nexit 1\n`,
  );
  writeFileSync(join(bin, "orca"), `#!/bin/sh\necho '{}'\n`);
  chmodSync(join(bin, "gh"), 0o755);
  chmodSync(join(bin, "orca"), 0o755);
  const home = join(base, "home");
  mkdirSync(home);
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("FACTORY_")),
  );
  Object.assign(env, {
    PATH: `${bin}:${process.env.PATH}`,
    HOME: home,
    FACTORY_ENGINE_HOME: join(base, "engine"),
    FACTORY_NO_RETRO: "1",
  });
  const factory = (...args) =>
    spawnSync(process.execPath, [FACTORY, ...args, "--project", root], {
      cwd: base,
      env,
      encoding: "utf8",
    });
  return { factory, state };
}

const near = (a, b, what) =>
  assert.ok(
    typeof a === "number" && Math.abs(a - b) < 1e-9,
    `${what}: expected ${b}, got ${a}`,
  );

// A totals object: its four kinds exactly, its cost near the dollars given.
function totals(t, [input, cacheWrite, cacheRead, output], cost, what) {
  assert.ok(t, `${what}: missing`);
  assert.deepEqual(
    {
      input: t.input,
      cacheWrite: t.cacheWrite,
      cacheRead: t.cacheRead,
      output: t.output,
    },
    { input, cacheWrite, cacheRead, output },
    what,
  );
  near(t.cost, cost, `${what} cost`);
}

function measures(p) {
  const r = p.factory("measures", "--json");
  assert.equal(r.status, 0, r.stderr);
  const m = JSON.parse(r.stdout);
  assert.ok(m.tokens, `no tokens in: ${r.stdout}`);
  return m;
}

test("measures --json totals the sessions per item, model, role and first-time versus rework, at the default factor 0.045", () => {
  const p = setup();
  const { tokens } = measures(p);
  const f = 0.045;
  const all = Object.values(LIST).reduce((a, b) => a + b, 0);
  totals(tokens.total, [100, 1000, 2_350_000, 28_000], all * f, "total");

  totals(
    tokens.byItem.i1,
    [100, 1000, 1_350_000, 18_000],
    (LIST.contract1 + LIST.builder1 + LIST.builder2 + LIST.ci) * f,
    "i1",
  );
  totals(tokens.byItem.i2, [0, 0, 1_000_000, 10_000], LIST.i2builder * f, "i2");

  totals(
    tokens.byModel.opus,
    [100, 1000, 1_250_000, 17_000],
    (LIST.contract1 + LIST.builder1 + LIST.builder2) * f,
    "opus",
  );
  totals(
    tokens.byModel.sonnet,
    [0, 0, 1_100_000, 11_000],
    (LIST.ci + LIST.i2builder) * f,
    "sonnet",
  );
  assert.deepEqual(Object.keys(tokens.byModel).sort(), ["opus", "sonnet"]);

  totals(
    tokens.byRole.builder,
    [0, 0, 2_200_000, 25_000],
    (LIST.builder1 + LIST.builder2 + LIST.i2builder) * f,
    "builder",
  );
  totals(
    tokens.byRole.contract,
    [100, 1000, 50_000, 2000],
    LIST.contract1 * f,
    "contract",
  );
  totals(
    tokens.byRole["ci-fixer"],
    [0, 0, 100_000, 1000],
    LIST.ci * f,
    "ci-fixer",
  );

  // Example 3: i1's first builder is first-time work, its builder after the verify-fail and its
  // CI fix round are rework; i2's only builder is first-time.
  totals(
    tokens.byRework.first,
    [100, 1000, 2_050_000, 22_000],
    (LIST.contract1 + LIST.builder1 + LIST.i2builder) * f,
    "first",
  );
  totals(
    tokens.byRework.rework,
    [0, 0, 300_000, 6000],
    (LIST.builder2 + LIST.ci) * f,
    "rework",
  );
});

test("example 2: with plan: { factor: 0.1 } every cost is 0.1/0.045 times as much, the tokens unchanged", () => {
  const def = measures(setup()).tokens;
  const tenth = measures(setup({ plan: { factor: 0.1 } })).tokens;
  const all = Object.values(LIST).reduce((a, b) => a + b, 0);
  totals(tenth.total, [100, 1000, 2_350_000, 28_000], all * 0.1, "total");
  near(tenth.total.cost, (def.total.cost * 0.1) / 0.045, "ratio");
  near(tenth.byItem.i2.cost, LIST.i2builder * 0.1, "i2");
});

test("example 2: a config with plan: { factor: -1 } is refused", () => {
  const p = setup({ plan: { factor: -1 } });
  const r = p.factory("measures", "--json");
  assert.notEqual(r.status, 0, r.stdout);
  assert.match(r.stderr + r.stdout, /plan\.factor/);
});

test("the plain measures still print, and the JSON keeps its other measures", () => {
  const p = setup();
  const m = measures(p);
  for (const k of ["window", "firstPassYield", "holds", "returns"])
    assert.ok(k in m, `measures --json lost ${k}`);
  const r = p.factory("measures");
  assert.equal(r.status, 0, r.stderr);
});
