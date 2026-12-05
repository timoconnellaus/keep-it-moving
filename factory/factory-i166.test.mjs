// Issue #166: a tool set per station (`sessions.tools`), and each station's first-turn context as
// a measure in `factory measures`.
//
// The examples (issue #166):
//   1. Given sessions.tools.verifier is ["Bash","Read","Grep","Glob"], when a verifier launches,
//      then its argv has `--tools Bash,Read,Grep,Glob` and no --disallowedTools entry for them.
//   2. Given no sessions.tools entry for builder, when a builder launches, its argv is unchanged.
//   3. Given a verifier with the narrowed set, Edit is not offered, and it can still send its
//      verdict (Bash is in the set); this project's own config sets that default.
//   4. Given 20 recent verifier sessions, `factory measures` prints "first turn: verifier 24.1k"
//      (the mean) and the same for each station with sessions.
// Example 5 (lower after merge, else revert) is measured after the merge, not here.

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
import { ConfigError, loadProject, validate } from "./project.mjs";
import { sessionCommand } from "./session.mjs";
import { readLaunch } from "./sessions.mjs";
import { projectDir } from "./tokens.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const REPO = join(import.meta.dirname, "..");
const tmp = (name) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)));
const git = (cwd, ...a) =>
  execFileSync("git", a, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
const NARROW = ["Bash", "Read", "Grep", "Glob"];

function script(dir, name, body) {
  const file = join(dir, name);
  writeFileSync(file, `#!${process.execPath}\n${body}`);
  chmodSync(file, 0o755);
}

// The argv Orca starts a chat with.
const ORCA = [
  "--output-format",
  "stream-json",
  "--input-format",
  "stream-json",
  "--model=claude-opus-5-5",
  "--setting-sources=user,project,local",
  "--permission-mode=auto",
  "--session-id=11111111-1111-1111-1111-111111111111",
  "--settings",
  '{"fastMode":false}',
];

// A project whose config has `sessions` as given, with one item at `station`; `orca`, `gh` and
// `kim` are stand-ins. Returns how to run `factory`, and the argv the stand-in gives the chat
// that the last launch started (sessionCommand, with the launch the engine left).
function project({ sessions = null, id = "i5", station = "verify" } = {}) {
  const base = tmp("i166");
  const root = join(base, "repo");
  const stateDir = join(base, "state");
  mkdirSync(join(root, ".factory"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "one-sixty-six",
  repo: "me/one-sixty-six",
  paths: { state: ${JSON.stringify(stateDir)}, home: ${JSON.stringify(join(base, ".home"))} },${sessions ? `\n  sessions: ${JSON.stringify(sessions)},` : ""}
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
  script(
    bin,
    "orca",
    `process.stdout.write(JSON.stringify({ ok: true }) + "\\n");`,
  );
  script(bin, "gh", `process.stdout.write("[]\\n");`);
  script(bin, "kim", `process.stdout.write("{}\\n");`);
  const worktree = join(base, "ws", id);
  mkdirSync(join(base, "ws"), { recursive: true });
  git(root, "worktree", "add", "-q", "-b", `factory/${id}`, worktree);
  const state = {
    version: 1,
    items: {
      [id]: {
        ...newItem({
          id,
          kind: "change",
          title: `Item ${id}`,
          source: { issue: 5 },
        }),
        station,
        branch: `factory/${id}`,
        worktree,
      },
    },
    ranking: [],
    line: "running",
    parallel: 5,
  };
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(join(stateDir, "state.json"), JSON.stringify(state, null, 2));
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    FACTORY_ENGINE_HOME: engine,
    FACTORY_NO_RETRO: "1",
  };
  for (const k of ["FACTORY_HOME", "FACTORY_SHARED", "FACTORY_PROJECT"])
    delete env[k];
  const run = (...args) =>
    spawnSync(process.execPath, [FACTORY, ...args, "--project", root], {
      cwd: base,
      env,
      encoding: "utf8",
    });
  const chat = () =>
    sessionCommand(
      { kim: { id: "fac" }, items: state.items },
      {
        cwd: worktree,
        argv: ORCA,
        real: "/bin/real-claude",
        home: "/Users/owner",
        configDir: "/Users/owner/.claude",
        launches: (x) => readLaunch(stateDir, x),
      },
    ).lean;
  return { run, chat, id };
}

const launchAs = (p, ...extra) => {
  const r = p.run("launch", p.id, ...extra);
  assert.equal(r.status, 0, r.stderr);
  return p.chat();
};
const toolsOf = (argv) => {
  const i = argv.indexOf("--tools");
  assert.ok(i >= 0, `no --tools in ${JSON.stringify(argv)}`);
  return argv[i + 1];
};
// Every tool named in a --disallowedTools flag (`--disallowedTools=a,b` or `--disallowedTools a,b`).
const disallowed = (argv) => {
  const out = [];
  argv.forEach((a, i) => {
    if (a === "--disallowedTools")
      out.push(...String(argv[i + 1] ?? "").split(","));
    else if (a.startsWith("--disallowedTools="))
      out.push(...a.slice(a.indexOf("=") + 1).split(","));
  });
  return out.map((t) => t.trim());
};

test("1. a verifier launched with sessions.tools.verifier gets --tools Bash,Read,Grep,Glob, and none of them disallowed", () => {
  const p = project({ sessions: { tools: { verifier: NARROW } } });
  const argv = launchAs(p, "--mode", "review");
  assert.equal(toolsOf(argv), "Bash,Read,Grep,Glob");
  const off = disallowed(argv);
  for (const t of NARROW)
    assert.ok(!off.includes(t), `${t} is disallowed: ${off.join(",")}`);
});

test("2. a builder with no sessions.tools entry launches with today's argv", () => {
  const withTools = project({
    sessions: { tools: { verifier: NARROW } },
    station: "build",
  });
  const without = project({ station: "build" });
  const a = launchAs(withTools);
  const b = launchAs(without);
  assert.ok(
    !a.includes("--tools"),
    `the builder got --tools: ${JSON.stringify(a)}`,
  );
  assert.ok(!a.some((x) => x.startsWith("--tools=")));
  assert.deepEqual(a, b);
});

test("3. the narrowed verifier is not offered Edit or Write, and keeps Bash to send its verdict; this project's config sets it", async () => {
  const p = project({ sessions: { tools: { verifier: NARROW } } });
  const offered = toolsOf(launchAs(p, "--mode", "review")).split(",");
  for (const t of ["Edit", "Write", "NotebookEdit", "Agent"])
    assert.ok(!offered.includes(t), `${t} is offered: ${offered}`);
  assert.ok(offered.includes("Bash"), "the verifier can't run factory event");
  // This project's own config: the verifier's set, and nothing else narrowed yet.
  const own = await loadProject(REPO);
  assert.deepEqual(own.sessions?.tools?.verifier, NARROW);
  assert.deepEqual(Object.keys(own.sessions.tools), ["verifier"]);
});

test("3b. a sessions.tools entry that isn't a list of tool names is refused, naming it", () => {
  let err;
  try {
    validate(
      {
        name: "x",
        repo: "me/x",
        paths: { state: "/s", home: "/h" },
        sessions: { tools: { verifier: "Bash,Read" } },
      },
      { root: "/r/x", file: "/r/x/.factory/config.mjs" },
    );
  } catch (e) {
    err = e;
  }
  assert.ok(err instanceof ConfigError, "the config was accepted");
  assert.match(err.message, /sessions\.tools/);
  // A good one is accepted and kept.
  const ok = validate(
    {
      name: "x",
      repo: "me/x",
      paths: { state: "/s", home: "/h" },
      sessions: { tools: { verifier: NARROW } },
    },
    { root: "/r/x", file: "/r/x/.factory/config.mjs" },
  );
  assert.deepEqual(ok.sessions.tools.verifier, NARROW);
});

// A project with session records and their transcripts, for `factory measures`.
function measured(sessions) {
  const base = tmp("i166m");
  const root = join(base, "repo");
  const state = join(base, "state");
  const home = join(base, "home");
  mkdirSync(join(root, ".factory"), { recursive: true });
  mkdirSync(home);
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "measured",
  repo: "me/measured",
  paths: { state: ${JSON.stringify(state)}, home: ${JSON.stringify(join(base, "hidden"))} },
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
    "init",
  );
  mkdirSync(state, { recursive: true });
  writeFileSync(
    join(state, "state.json"),
    JSON.stringify({
      version: 1,
      // Every item with sessions is in the state (merged ones too); the retro's are not items.
      items: Object.fromEntries(
        [...new Set(sessions.map((x) => x.item))]
          .filter((id) => id !== "retro")
          .map((id) => [
            id,
            {
              ...newItem({ id, kind: "factory", title: id, source: {} }),
              station: "done",
              history: [],
            },
          ]),
      ),
      line: "running",
      parallel: 2,
    }),
  );
  const configDir = join(base, "profile");
  const turn = (id, context) =>
    JSON.stringify({
      type: "assistant",
      timestamp: "2026-12-05T10:00:00Z",
      message: {
        id,
        model: "claude-opus-5-5",
        usage: {
          input_tokens: 3,
          cache_creation_input_tokens: context - 1003,
          cache_read_input_tokens: 1000,
          output_tokens: 40,
        },
      },
    });
  for (const [i, s] of sessions.entries()) {
    const cwd = join(base, "work", s.item);
    const record = {
      item: s.item,
      role: s.role,
      station: s.station,
      startedAt: s.startedAt,
      pid: 2000 + i,
      sessionId: `s${i}`,
      cwd,
      configDir,
    };
    mkdirSync(join(state, "sessions", s.item), { recursive: true });
    writeFileSync(
      join(state, "sessions", s.item, `${record.sessionId}.json`),
      JSON.stringify(record),
    );
    const dir = join(configDir, "projects", projectDir(cwd));
    mkdirSync(dir, { recursive: true });
    // The first turn is the context to measure; later turns are bigger and don't count.
    writeFileSync(
      join(dir, `${record.sessionId}.jsonl`),
      [
        JSON.stringify({ type: "user", message: { content: "go" } }),
        "not json",
        turn(`m${i}a`, s.first),
        turn(`m${i}a`, s.first),
        turn(`m${i}b`, s.first + 60_000),
      ].join("\n"),
    );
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
  return spawnSync(process.execPath, [FACTORY, "measures", "--project", root], {
    cwd: base,
    env,
    encoding: "utf8",
  });
}

const at = (day, hour) =>
  `2026-12-${String(day).padStart(2, "0")}T${String(hour).padStart(2, "0")}:00:00Z`;

test("4. factory measures prints each station's mean first-turn context over its last 20 sessions", () => {
  const sessions = [];
  // Two old verifier sessions, before the last 20: large, and not counted.
  sessions.push({
    item: "i1",
    role: "verifier",
    station: "verify",
    startedAt: at(1, 1),
    first: 100_000,
  });
  sessions.push({
    item: "i2",
    role: "verifier",
    station: "verify",
    startedAt: at(1, 2),
    first: 100_000,
  });
  // The last 20 verifier sessions, across items: ten at 24.0k, ten at 24.2k (mean 24.1k).
  for (let n = 0; n < 20; n++)
    sessions.push({
      item: `i${10 + (n % 5)}`,
      role: "verifier",
      station: "verify",
      startedAt: at(2 + Math.floor(n / 10), n % 10),
      first: n % 2 ? 24_200 : 24_000,
    });
  // Three builders: 30k, 31k, 32k (mean 31.0k).
  for (const [n, first] of [30_000, 31_000, 32_000].entries())
    sessions.push({
      item: `i${20 + n}`,
      role: "builder",
      station: "build",
      startedAt: at(4, n),
      first,
    });
  // One retro, in the standing retro workspace's records.
  sessions.push({
    item: "retro",
    role: "retro",
    station: null,
    startedAt: at(4, 5),
    first: 18_000,
  });
  const r = measured(sessions);
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.split("\n").map((l) => l.trim());
  assert.ok(lines.includes("first turn: verifier 24.1k"), r.stdout);
  assert.ok(lines.includes("first turn: builder 31.0k"), r.stdout);
  assert.ok(lines.includes("first turn: retro 18.0k"), r.stdout);
  // A station with no sessions has no first-turn line.
  assert.ok(!lines.some((l) => l.startsWith("first turn: design")), r.stdout);
  // The rest of the measures are still there.
  assert.match(r.stdout, /first-pass yield/);
});

test("4b. with no sessions recorded, factory measures still prints the other measures and no first-turn line", () => {
  const r = measured([]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /first-pass yield/);
  assert.ok(!/^\s*first turn:/m.test(r.stdout), r.stdout);
});
