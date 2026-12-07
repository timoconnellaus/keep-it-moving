// Issue #165, examples 1 to 4: the resume trial. A builder launched again for the same item (a
// rebuild) resumes its last session when that is resumable (sessions.mjs, resumable), except that
// the first rebuild of an item with an even id number starts fresh from notes.md, for the trial.
// `sessions.resumeTrial: false` turns the trial off. Only the first rebuild is in the trial. The
// item's history says which path the rebuild took, and why.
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
import { readLaunch, writeRecord } from "./sessions.mjs";
import { projectDir } from "./tokens.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const tmp = (name) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)));
const git = (cwd, ...a) =>
  execFileSync("git", a, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();

function script(dir, name, body) {
  const file = join(dir, name);
  writeFileSync(file, `#!${process.execPath}\n${body}`);
  chmodSync(file, 0o755);
}

// A project with the items given, each at build after a verify bounce, with its first builder
// session recorded (ended 20 minutes ago at 60k tokens of context: resumable).
function project(ids, { sessions } = {}) {
  const base = tmp("i165");
  const root = join(base, "repo");
  mkdirSync(join(root, ".factory"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "one-six-five",
  repo: "me/one-six-five",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, ".home"))} },${sessions ? `\n  sessions: ${JSON.stringify(sessions)},` : ""}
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
  const orcaLog = join(base, "orca.log");
  writeFileSync(orcaLog, "");
  script(
    bin,
    "orca",
    `require("node:fs").appendFileSync(process.env.FAKE_ORCA_LOG, JSON.stringify(process.argv.slice(2)) + "\\n");
process.stdout.write(JSON.stringify({ ok: true }) + "\\n");`,
  );
  script(bin, "gh", `process.stdout.write("[]\\n");`);
  script(bin, "kim", `process.stdout.write("{}\\n");`);
  const stateDir = join(base, "state");
  const state = {
    version: 1,
    items: {},
    ranking: [],
    line: "running",
    parallel: 5,
  };
  mkdirSync(join(base, "ws"), { recursive: true });
  for (const id of ids) {
    const worktree = join(base, "ws", id);
    git(root, "worktree", "add", "-q", "-b", `factory/${id}`, worktree);
    writeFileSync(join(worktree, "notes.md"), "# plan\n");
    state.items[id] = {
      ...newItem({
        id,
        kind: "change",
        title: `Item ${id}`,
        source: { issue: Number(id.slice(1)) },
      }),
      station: "build",
      branch: `factory/${id}`,
      worktree,
      bounces: 1,
      history: [
        { event: "added", at: ago(120) },
        { event: "contract-ok", at: ago(110) },
        { event: "built", at: ago(40) },
        { event: "verify-fail", at: ago(15), station: "verify" },
      ],
    };
  }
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
  const p = {
    base,
    stateDir,
    ws: (id) => join(base, "ws", id),
    run: (...args) =>
      spawnSync(process.execPath, [FACTORY, ...args, "--project", root], {
        cwd: base,
        env,
        encoding: "utf8",
      }),
    state: () => JSON.parse(readFileSync(join(stateDir, "state.json"), "utf8")),
    // A builder session's record, as the relay writes it, and its transcript, whose last turn had
    // `tokens` of context `spoke` minutes ago.
    builder(id, sessionId, { pid, started, spoke, tokens, resumed = null }) {
      writeRecord(stateDir, {
        item: id,
        role: "builder",
        station: "build",
        pid,
        child: null,
        sessionId,
        configDir: join(base, "claude"),
        cwd: join(base, "ws", id),
        startedAt: ago(started),
        resumed,
      });
      const dir = join(
        base,
        "claude",
        "projects",
        projectDir(join(base, "ws", id)),
      );
      mkdirSync(dir, { recursive: true });
      const turn = {
        type: "assistant",
        timestamp: ago(spoke),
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
        `${JSON.stringify({ type: "user", message: { content: "hi" } })}\n${JSON.stringify(turn)}\n`,
      );
    },
    // The item's history as one text: every entry's event, summary and detail.
    history: (id) =>
      (p.state().items[id].history ?? [])
        .map((h) => [h.event, h.summary, h.detail].filter(Boolean).join(" "))
        .join("\n"),
  };
  for (const [n, id] of ids.entries())
    p.builder(id, `first-${id}`, {
      pid: 990_000 + n,
      started: 60,
      spoke: 20,
      tokens: 60_000,
    });
  return p;
}

function dryRun(p, id) {
  const r = p.run("launch", id, "--dry-run");
  assert.equal(r.status, 0, r.stderr);
  const l = JSON.parse(r.stdout);
  return { ...l, prompt: l.args[l.args.indexOf("--prompt") + 1] };
}

function launchFor(p, id) {
  const r = p.run("launch", id);
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  return r;
}

test("example 1: i151 (odd), bounced by verify with a resumable last session, resumes it and its history says so", () => {
  const p = project(["i151"]);
  const dry = dryRun(p, "i151");
  assert.equal(dry.resume, "first-i151");
  launchFor(p, "i151");
  assert.equal(readLaunch(p.stateDir, "i151").resume, "first-i151");
  assert.match(p.history("i151"), /builder resumes its last session/);
  assert.doesNotMatch(p.history("i151"), /resume trial/);
});

test("example 2: i152 (even), in the same state, starts fresh from notes.md and its history says why: the resume trial", () => {
  const p = project(["i152"]);
  const dry = dryRun(p, "i152");
  assert.equal(dry.resume, null);
  assert.match(dry.prompt, /notes\.md/);
  launchFor(p, "i152");
  assert.equal(readLaunch(p.stateDir, "i152").resume, null);
  assert.match(p.history("i152"), /rebuild starts fresh: resume trial/);
  assert.doesNotMatch(p.history("i152"), /builder resumes its last session/);
});

test("example 3: with sessions.resumeTrial: false, i152's builder resumes", () => {
  const p = project(["i152"], { sessions: { resumeTrial: false } });
  const dry = dryRun(p, "i152");
  assert.equal(dry.resume, "first-i152");
  launchFor(p, "i152");
  assert.equal(readLaunch(p.stateDir, "i152").resume, "first-i152");
  assert.match(p.history("i152"), /builder resumes its last session/);
  assert.doesNotMatch(p.history("i152"), /resume trial/);
});

test("the trial is on by default: sessions.resumeTrial: true is accepted and i152's first rebuild starts fresh", () => {
  const p = project(["i152"], { sessions: { resumeTrial: true } });
  assert.equal(dryRun(p, "i152").resume, null);
  launchFor(p, "i152");
  assert.match(p.history("i152"), /rebuild starts fresh: resume trial/);
});

test("a config with sessions.resumeTrial that is not true or false is refused, naming it", () => {
  const p = project(["i152"], { sessions: { resumeTrial: "yes" } });
  const r = p.run("launch", "i152", "--dry-run");
  assert.notEqual(r.status, 0);
  assert.match(`${r.stdout}${r.stderr}`, /sessions\.resumeTrial/);
});

// A rebuild's session, as the relay records it once the launch starts it, and a second bounce.
function rebuilt(p, id, { pid, resumed }) {
  p.builder(id, `rebuild-${id}`, {
    pid,
    started: 8,
    spoke: 4,
    tokens: 70_000,
    resumed,
  });
  const s = p.state();
  s.items[id].bounces = 2;
  s.items[id].history.push(
    { event: "built", at: ago(4) },
    { event: "verify-fail", at: ago(2), station: "verify" },
  );
  writeFileSync(join(p.stateDir, "state.json"), JSON.stringify(s, null, 2));
}

test("example 4: only the first rebuild is in the trial: the second rebuild of i151 and of i152 takes the normal rule and resumes", () => {
  const p = project(["i151", "i152"]);
  // First rebuilds: i151 resumes, i152 starts fresh for the trial.
  launchFor(p, "i151");
  launchFor(p, "i152");
  assert.match(p.history("i152"), /rebuild starts fresh: resume trial/);
  rebuilt(p, "i151", { pid: 991_001, resumed: "first-i151" });
  rebuilt(p, "i152", { pid: 991_002, resumed: null });

  // Second rebuilds: both resume their last session (resumable: 70k, spoke 4 minutes ago).
  assert.equal(dryRun(p, "i151").resume, "rebuild-i151");
  assert.equal(dryRun(p, "i152").resume, "rebuild-i152");
  launchFor(p, "i151");
  launchFor(p, "i152");
  assert.equal(readLaunch(p.stateDir, "i151").resume, "rebuild-i151");
  assert.equal(readLaunch(p.stateDir, "i152").resume, "rebuild-i152");
  // i152's history: one trial rebuild (the first), then the second resumes.
  const h = p.history("i152");
  assert.equal(h.match(/rebuild starts fresh: resume trial/g).length, 1);
  assert.ok(
    h.lastIndexOf("builder resumes its last session") >
      h.indexOf("rebuild starts fresh: resume trial"),
    `the second rebuild resumes after the trial one:\n${h}`,
  );
});
