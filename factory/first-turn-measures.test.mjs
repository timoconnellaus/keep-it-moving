// The mean first-turn context per role (issue #166), through `factory measures`: each role's
// last 20 sessions, from every item's records and the retro's, sessions without a transcript left
// out.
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
import { projectDir } from "./tokens.mjs";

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
    const cwd = join(base, "work", s.item);
    const record = {
      item: s.item,
      role: s.role,
      station: s.role,
      startedAt: s.startedAt,
      pid: 1000 + i,
      sessionId: s.sessionId ?? `s${i}`,
      cwd,
      configDir,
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

const first = (n) =>
  msg(`m${n}`, "claude-opus-5-5", {
    input_tokens: n,
    cache_read_input_tokens: 2 * n,
    cache_creation_input_tokens: 3 * n,
    output_tokens: 1_000_000,
  });

test("factory measures prints each role's mean first-turn context over its last 20 sessions", () => {
  const at = (i) => new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString();
  const sessions = [
    // 25 verifier sessions over two items: the oldest 5 (6000 each) fall outside the window.
    ...Array.from({ length: 25 }, (_, i) => ({
      item: i % 2 ? "i1" : "i2",
      role: "verifier",
      sessionId: `v${i}`,
      startedAt: at(i),
      lines: [
        '{"type":"user","message":{"content":"hi"}}',
        "not json",
        first(i < 5 ? 1000 : 4000),
        first(50_000),
      ],
    })),
    // A builder on a merged item, and one without a transcript (left out).
    { item: "i1", role: "builder", startedAt: at(1), lines: [first(10_000)] },
    { item: "i2", role: "builder", startedAt: at(2) },
    // The retro's own records.
    { item: "retro", role: "retro", startedAt: at(3), lines: [first(500)] },
    { item: "retro", role: "retro", startedAt: at(4), lines: [first(1000)] },
    // A contract with no readable session: no line.
    { item: "i2", role: "contract", startedAt: at(5) },
  ];
  const r = setup({ sessions })("measures");
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.split("\n").filter((l) => l.startsWith("first turn:"));
  assert.deepEqual(lines.sort(), [
    "first turn: builder 60.0k",
    "first turn: retro 4.5k",
    "first turn: verifier 24.0k",
  ]);
});

test("with no sessions, factory measures prints no first-turn line and the rest as before", () => {
  const r = setup()("measures");
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!r.stdout.includes("first turn:"));
  assert.match(r.stdout, /time at each station/);
});
