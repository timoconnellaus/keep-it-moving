// Issue #93: one session per item and station. `launch` stops every live session of the item
// before it starts the next, the heartbeat's reconcile stops a session whose item has left its
// station, and `factory status <id>` shows the live session. With it, a builder launched again
// for the same item resumes its last session when that ended small and recently, else starts
// fresh from its notes; and each role runs at its effort.
//
// The examples (issue #93):
//   1. Given an item at verify with a live verifier, when `factory launch` runs, then it stops that
//      session first, naming it and its pid, and exactly one verifier is launched.
//   2. Given a builder just launched, when `factory launch` runs straight after, then the first is
//      stopped: one builder runs after.
//   3. Given a session that has exited, when `launch` runs, then it starts one as today.
//   4. `factory status <id>` shows the item's live session (role, pid, age).
//
// A live session is a process whose command names relay.mjs (the stand-in's relay), with its
// record in the state folder's sessions/<item>/ (sessions.mjs), as relay.mjs writes it.

import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { newItem } from "./machine.mjs";
import {
  isLive,
  lastContext,
  readLaunch,
  readRecords,
  resumable,
  RESUME_UNDER,
  writeRecord,
} from "./sessions.mjs";
import { projectDir } from "./tokens.mjs";

// These tests find a session with `ps`, which macOS's sandbox refuses to run (the factory's
// checks run inside one, #231): there they skip, and CI runs them.
const NO_PS =
  spawnSync("ps", ["-p", String(process.pid), "-o", "pid="]).status !== 0 &&
  "ps isn't permitted in this sandbox (#231)";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const tmp = (name) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)));
const git = (cwd, ...a) =>
  execFileSync("git", a, { cwd, encoding: "utf8", stdio: "pipe" }).trim();

function script(dir, name, body) {
  const file = join(dir, name);
  writeFileSync(file, `#!${process.execPath}\n${body}`);
  chmodSync(file, 0o755);
}

const FAKE_ORCA = `
const fs = require("node:fs");
fs.appendFileSync(process.env.FAKE_ORCA_LOG, JSON.stringify(process.argv.slice(2)) + "\\n");
process.stdout.write(JSON.stringify({ ok: true }) + "\\n");
`;
const FAKE_GH = `process.stdout.write("[]\\n");`;
const FAKE_KIM = `process.stdout.write("{}\\n");`;

// Long-lived processes that look like the relay to `ps`, stopped when the tests end.
const children = [];
after(() => {
  for (const c of children)
    try {
      c.kill("SIGKILL");
    } catch {
      // Gone.
    }
});
function fakeRelay() {
  const c = spawn(
    process.execPath,
    ["-e", "setInterval(() => {}, 1000)", "/fake/bin/relay.mjs"],
    { stdio: "ignore" },
  );
  c.unref();
  children.push(c);
  return c;
}
const gone = (c) =>
  new Promise((done) => {
    if (c.exitCode !== null || c.signalCode !== null) return done(true);
    const t = setTimeout(() => done(false), 3000);
    c.on("exit", () => {
      clearTimeout(t);
      done(true);
    });
  });

function project(items) {
  const base = tmp("i93");
  const root = join(base, "repo");
  mkdirSync(join(root, ".factory"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "ninety-three",
  repo: "me/ninety-three",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, ".home"))} },
};
`,
  );
  git(root, "init", "-q", "-b", "main");
  git(
    root,
    "-c",
    "user.email=f@x",
    "-c",
    "user.name=f",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "start",
  );
  const engine = join(base, "engine");
  mkdirSync(join(engine, "bin"), { recursive: true });
  writeFileSync(join(engine, "bin", "guard.mjs"), "// stand-in guard\n");
  const bin = join(base, "bin");
  mkdirSync(bin);
  script(bin, "orca", FAKE_ORCA);
  script(bin, "gh", FAKE_GH);
  script(bin, "kim", FAKE_KIM);
  const orcaLog = join(base, "orca.log");
  writeFileSync(orcaLog, "");
  const state = {
    version: 1,
    items: {},
    ranking: [],
    line: "running",
    parallel: 5,
  };
  for (const { id, station, ...extra } of items) {
    const worktree = join(base, "ws", id);
    mkdirSync(join(base, "ws"), { recursive: true });
    git(root, "worktree", "add", "-q", "-b", `factory/${id}`, worktree);
    state.items[id] = {
      ...newItem({
        id,
        kind: "change",
        title: `Item ${id}`,
        source: { issue: 93 },
      }),
      station,
      branch: `factory/${id}`,
      worktree,
      ...extra,
    };
  }
  const stateDir = join(base, "state");
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(join(stateDir, "state.json"), JSON.stringify(state, null, 2));
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    FACTORY_ENGINE_HOME: engine,
    FACTORY_NO_RETRO: "1",
    FAKE_ORCA_LOG: orcaLog,
  };
  for (const k of ["FACTORY_HOME", "FACTORY_SHARED", "FACTORY_PROJECT"])
    delete env[k];
  return {
    base,
    stateDir,
    ws: (id) => join(base, "ws", id),
    run: (...args) =>
      spawnSync(process.execPath, [FACTORY, ...args, "--project", root], {
        cwd: base,
        env,
        encoding: "utf8",
      }),
    launches: () =>
      readFileSync(orcaLog, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l)),
    // A session's record, as relay.mjs writes it.
    session: (id, role, station, pid, extra = {}) =>
      writeRecord(stateDir, {
        item: id,
        role,
        station,
        pid,
        child: null,
        sessionId: extra.sessionId ?? `s-${pid}`,
        configDir: join(base, "claude"),
        cwd: join(base, "ws", id),
        startedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
        resumed: null,
        ...extra,
      }),
  };
}

// A transcript Claude Code would keep for a session, whose last turn had `tokens` of context.
function transcript(p, id, sessionId, tokens, at = new Date().toISOString()) {
  const dir = join(p.base, "claude", "projects", projectDir(p.ws(id)));
  mkdirSync(dir, { recursive: true });
  const line = {
    type: "assistant",
    timestamp: at,
    message: {
      usage: {
        input_tokens: 10,
        cache_read_input_tokens: tokens - 1010,
        cache_creation_input_tokens: 1000,
        output_tokens: 50,
      },
    },
  };
  writeFileSync(
    join(dir, `${sessionId}.jsonl`),
    `${JSON.stringify({ type: "user", message: { content: "hi" } })}\n${JSON.stringify(line)}\n`,
  );
}

test(
  "1. a live verifier is stopped, named with its pid, before exactly one verifier is launched",
  { skip: NO_PS },
  async () => {
    const p = project([{ id: "i68", station: "verify" }]);
    const old = fakeRelay();
    p.session("i68", "verifier", "verify", old.pid);
    // The verifier's review session (a plain launch at verify starts the engine's scenario run
    // first, which launches the session when it ends).
    const r = p.run("launch", "i68", "--mode", "review");
    assert.equal(r.status, 0, r.stderr);
    assert.match(
      r.stdout,
      new RegExp(`stopped i68's verifier session \\(pid ${old.pid}\\)`),
    );
    assert.ok(await gone(old), "the old verifier still runs");
    assert.equal(p.launches().length, 1);
  },
);

test(
  "2. a builder launched straight after another stops the first: one builder runs after",
  { skip: NO_PS },
  async () => {
    const p = project([{ id: "i69", station: "build" }]);
    const first = fakeRelay();
    p.session("i69", "builder", "build", first.pid);
    assert.equal(p.run("launch", "i69").status, 0);
    assert.ok(await gone(first));
    const second = fakeRelay();
    p.session("i69", "builder", "build", second.pid);
    assert.equal(p.run("launch", "i69").status, 0);
    assert.ok(await gone(second));
    assert.equal(
      readRecords(p.stateDir, "i69").filter((r) => isLive(r)).length,
      0,
    );
    assert.equal(p.launches().length, 2);
  },
);

test("3. a session that has exited is left: launch starts one as today", () => {
  const p = project([{ id: "i70", station: "verify" }]);
  const done = spawnSync(process.execPath, ["-e", "0"]);
  p.session("i70", "verifier", "verify", done.pid);
  const r = p.run("launch", "i70", "--mode", "review");
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /stopped/);
  assert.equal(p.launches().length, 1);
});

test(
  "4. factory status <id> shows the live session: its role, pid and age",
  { skip: NO_PS },
  () => {
    const p = project([{ id: "i71", station: "build" }]);
    const live = fakeRelay();
    p.session("i71", "builder", "build", live.pid);
    const r = p.run("status", "i71");
    assert.equal(r.status, 0, r.stderr);
    assert.match(
      r.stdout,
      new RegExp(`live session: builder at build, pid ${live.pid}, 5m old`),
    );
    live.kill();
    const none = project([{ id: "i72", station: "build" }]).run(
      "status",
      "i72",
    );
    assert.match(none.stdout, /no live session/);
  },
);

test(
  "the heartbeat's reconcile stops a session whose item has left its station, and keeps the current one",
  { skip: NO_PS },
  async () => {
    const p = project([{ id: "i73", station: "verify" }]);
    const builder = fakeRelay();
    const verifier = fakeRelay();
    p.session("i73", "builder", "build", builder.pid);
    p.session("i73", "verifier", "verify", verifier.pid);
    const r = p.run("reconcile");
    assert.equal(r.status, 0, r.stderr);
    assert.match(
      r.stdout,
      /stopped i73's builder session .*the item is at verify/,
    );
    assert.ok(await gone(builder));
    assert.ok(!(await gone(verifier)), "the verifier was stopped too");
    verifier.kill();
  },
);

test("a builder launched again resumes its last session when it ended small and recently, else starts fresh from notes.md", () => {
  const p = project([
    { id: "i77", station: "build" },
    { id: "i75", station: "build" },
  ]);
  // Small and recent: resumed, with a short prompt. (An odd item: an even one's first rebuild
  // starts fresh for the resume trial, sessions.mjs rebuildPath.)
  p.session("i77", "builder", "build", 999_991, { sessionId: "small" });
  transcript(p, "i77", "small", 40_000);
  const dry = JSON.parse(p.run("launch", "i77", "--dry-run").stdout);
  assert.equal(dry.resume, "small");
  const prompt = dry.args[dry.args.indexOf("--prompt") + 1];
  assert.match(prompt, /again, in the same conversation/);
  assert.equal(p.run("launch", "i77").status, 0);
  assert.equal(readLaunch(p.stateDir, "i77").resume, "small");
  // Too big: fresh, and told to read the notes it left.
  writeFileSync(join(p.ws("i75"), "notes.md"), "# plan\n");
  p.session("i75", "builder", "build", 999_992, { sessionId: "big" });
  transcript(p, "i75", "big", RESUME_UNDER + 1);
  const fresh = JSON.parse(p.run("launch", "i75", "--dry-run").stdout);
  assert.equal(fresh.resume, null);
  const freshPrompt = fresh.args[fresh.args.indexOf("--prompt") + 1];
  assert.match(freshPrompt, /read its notes\.md in the workspace first/);
  // notes.md is never committed.
  assert.equal(p.run("launch", "i75").status, 0);
  assert.equal(git(p.ws("i75"), "status", "--porcelain", "notes.md"), "");
});

test("a session is resumable only under the context limit and within the hour's cache", () => {
  const now = Date.parse("2026-12-04T12:00:00Z");
  const at = (mins) => new Date(now - mins * 60_000).toISOString();
  assert.equal(resumable({ tokens: 50_000, at: at(5) }, { now }), true);
  assert.equal(resumable({ tokens: RESUME_UNDER, at: at(5) }, { now }), false);
  assert.equal(resumable({ tokens: 50_000, at: at(56) }, { now }), false);
  assert.equal(resumable(null, { now }), false);
  const dir = tmp("ctx");
  const f = join(dir, "s.jsonl");
  writeFileSync(
    f,
    [
      {
        type: "assistant",
        timestamp: at(9),
        message: { usage: { input_tokens: 1 } },
      },
      {
        type: "assistant",
        timestamp: at(2),
        message: {
          usage: {
            input_tokens: 5,
            cache_read_input_tokens: 100,
            cache_creation_input_tokens: 20,
          },
        },
      },
      { type: "user", message: { content: "next" } },
    ]
      .map((l) => JSON.stringify(l))
      .join("\n"),
  );
  assert.deepEqual(lastContext(f), { tokens: 125, at: at(2) });
  assert.equal(lastContext(join(dir, "none.jsonl")), null);
});

test("each role runs at its effort: the CI fixer low, the builder at Orca's default", () => {
  const p = project([
    { id: "i76", station: "ci-fix" },
    { id: "i77", station: "build" },
  ]);
  const ci = JSON.parse(p.run("launch", "i76", "--dry-run").stdout);
  assert.equal(ci.args[ci.args.indexOf("--effort") + 1], "low");
  const b = JSON.parse(p.run("launch", "i77", "--dry-run").stdout);
  assert.ok(!b.args.includes("--effort"));
  assert.ok(
    !existsSync(join(p.stateDir, "sessions", "i77")),
    "a dry run launches nothing",
  );
});
