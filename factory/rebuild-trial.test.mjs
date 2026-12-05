// The resume trial (README.md, "A bounced builder resumes when it can"): an even-numbered item's
// first rebuild starts fresh even when it could resume; the rest follow the normal rule. Each
// rebuild leaves a `rebuild` entry in the item's history, and the measures compare resumed and
// fresh rebuilds (measures.mjs, rebuildTotals).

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
import { rebuildTotals } from "./measures.mjs";
import {
  readLaunch,
  rebuildPath,
  RESUME_UNDER,
  writeRecord,
} from "./sessions.mjs";
import { projectDir } from "./tokens.mjs";

const NOW = Date.parse("2026-12-05T12:00:00Z");
const ago = (mins) => new Date(NOW - mins * 60_000).toISOString();
const small = { tokens: 40_000, at: ago(5) };

test("an even item's first rebuild starts fresh for the trial; odd items, later rebuilds and the trial off follow the normal rule", () => {
  const even = { id: "i152", history: [] };
  const odd = { id: "i153", history: [] };
  const opts = { now: NOW };
  assert.deepEqual(rebuildPath(even, small, opts), {
    resume: false,
    why: "resume trial",
    trial: true,
  });
  assert.equal(rebuildPath(odd, small, opts).resume, true);
  assert.equal(rebuildPath(odd, small, opts).trial, false);
  // A second rebuild (one rebuild entry already) resumes when it can.
  const again = { ...even, history: [{ event: "rebuild", at: ago(30) }] };
  assert.equal(rebuildPath(again, small, opts).resume, true);
  // The trial off: resumes.
  assert.equal(
    rebuildPath(even, small, { ...opts, trial: false }).resume,
    true,
  );
  // No number: never in the trial.
  assert.equal(
    rebuildPath({ id: "abc", history: [] }, small, opts).resume,
    true,
  );
  // Not resumable: fresh, saying why.
  const big = { tokens: RESUME_UNDER + 1, at: ago(5) };
  assert.match(rebuildPath(odd, big, opts).why, /too big/);
  assert.match(
    rebuildPath(odd, { tokens: 1000, at: ago(120) }, opts).why,
    /too long ago/,
  );
  assert.match(rebuildPath(odd, null, opts).why, /no transcript/);
  assert.equal(rebuildPath(odd, null, opts).trial, false);
});

test("rebuild rows: counts, mean cost, mean cost to merge, and the share bounced again", () => {
  const s = (item, role, mins, cost, resumed = null) => ({
    item,
    role,
    station: "build",
    sessionId: `${item}-${mins}`,
    startedAt: ago(mins),
    resumed,
    cost,
  });
  const items = [
    {
      id: "i1",
      station: "done",
      history: [{ event: "verify-fail", at: ago(50) }],
    },
    { id: "i2", station: "build", history: [] },
    { id: "i3", station: "deployable", history: [] },
  ];
  const sessions = [
    // i1: first build, a resumed rebuild at 60, bounced again at 50, a fresh rebuild at 40, then
    // a verifier.
    s("i1", "builder", 100, 5),
    s("i1", "builder", 60, 1, "i1-100"),
    s("i1", "builder", 40, 3),
    s("i1", "verifier", 30, 0.5),
    // i2: a resumed rebuild, not merged.
    s("i2", "builder", 100, 4),
    s("i2", "builder", 20, 2, "i2-100"),
    // i3: no rebuild.
    s("i3", "builder", 100, 9),
  ];
  const r = rebuildTotals({ items, sessions });
  assert.equal(r.resumed.count, 2);
  assert.equal(r.resumed.meanCost, 1.5);
  // Only i1 merged: from 60 on, 1 + 3 + 0.5.
  assert.equal(r.resumed.meanToMerge, 4.5);
  assert.equal(r.resumed.bouncedAgain, "50%");
  assert.equal(r.fresh.count, 1);
  assert.equal(r.fresh.meanCost, 3);
  assert.equal(r.fresh.meanToMerge, 3.5);
  assert.equal(r.fresh.bouncedAgain, "0%");
  // Nothing merged in a row: null. No rebuilds: nulls and "-".
  const none = rebuildTotals({ items, sessions: sessions.slice(4) });
  assert.equal(none.resumed.meanToMerge, null);
  assert.deepEqual(none.fresh, {
    count: 0,
    meanCost: null,
    meanToMerge: null,
    bouncedAgain: "-",
  });
});

// The CLI, with a fake orca, in a project of its own.
const FACTORY = join(import.meta.dirname, "factory.mjs");
const tmp = (name) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)));
const git = (cwd, ...a) =>
  execFileSync("git", a, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
function script(dir, name, body) {
  const file = join(dir, name);
  writeFileSync(file, `#!${process.execPath}\n${body}`);
  chmodSync(file, 0o755);
}

function project(ids, sessions = "") {
  const base = tmp("trial");
  const root = join(base, "repo");
  mkdirSync(join(root, ".factory"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "trial",
  repo: "me/trial",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, ".home"))} },
  ${sessions}
};
`,
  );
  git(root, "init", "-q", "-b", "main");
  git(
    root,
    ...["-c", "user.email=f@x", "-c", "user.name=f"],
    ...["commit", "-q", "--allow-empty", "-m", "start"],
  );
  const engine = join(base, "engine");
  mkdirSync(join(engine, "bin"), { recursive: true });
  writeFileSync(join(engine, "bin", "guard.mjs"), "// stand-in guard\n");
  const bin = join(base, "bin");
  mkdirSync(bin);
  script(bin, "orca", `process.stdout.write('{"ok":true}\\n');`);
  script(bin, "gh", `process.stdout.write("[]\\n");`);
  script(bin, "kim", `process.stdout.write("{}\\n");`);
  const state = { version: 1, items: {}, ranking: [], line: "running" };
  const stateDir = join(base, "state");
  mkdirSync(stateDir, { recursive: true });
  for (const id of ids) {
    const worktree = join(base, "ws", id);
    git(root, "worktree", "add", "-q", "-b", `factory/${id}`, worktree);
    state.items[id] = {
      ...newItem({ id, kind: "change", title: `Item ${id}`, source: {} }),
      station: "build",
      branch: `factory/${id}`,
      worktree,
    };
  }
  writeFileSync(join(stateDir, "state.json"), JSON.stringify(state, null, 2));
  // Only what the engine needs: none of the machine's own factory settings.
  const env = {
    PATH: `${bin}:${process.env.PATH}`,
    HOME: base,
    TMPDIR: tmpdir(),
    FACTORY_ENGINE_HOME: engine,
    FACTORY_NO_RETRO: "1",
  };
  let pid = 999_900;
  return {
    stateDir,
    run: (...args) =>
      spawnSync(process.execPath, [FACTORY, ...args, "--project", root], {
        cwd: base,
        env,
        encoding: "utf8",
      }),
    setStation: (id, station) => {
      const file = join(stateDir, "state.json");
      const st = JSON.parse(readFileSync(file, "utf8"));
      st.items[id].station = station;
      writeFileSync(file, JSON.stringify(st, null, 2));
    },
    history: (id) =>
      JSON.parse(readFileSync(join(stateDir, "state.json"), "utf8")).items[id]
        .history,
    // A builder session that just ended small, with its transcript.
    builder: (id, sessionId, extra = {}) => {
      writeRecord(stateDir, {
        item: id,
        role: "builder",
        station: "build",
        pid: pid++,
        child: null,
        sessionId,
        configDir: join(base, "claude"),
        cwd: join(base, "ws", id),
        startedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
        resumed: null,
        ...extra,
      });
      const dir = join(
        base,
        "claude",
        "projects",
        projectDir(join(base, "ws", id)),
      );
      mkdirSync(dir, { recursive: true });
      const usage = { input_tokens: 10, cache_read_input_tokens: 30_000 };
      const turn = {
        type: "assistant",
        timestamp: new Date().toISOString(),
        message: { id: sessionId, model: "claude-opus-4-1", usage },
      };
      writeFileSync(
        join(dir, `${sessionId}.jsonl`),
        `${JSON.stringify(turn)}\n`,
      );
    },
  };
}

const dryResume = (p, id) => {
  const r = p.run("launch", id, "--dry-run");
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
};

test("a launch follows the trial, writes the launch file and one history entry, and a dry run writes nothing", () => {
  const p = project(["i151", "i152"]);
  for (const id of ["i151", "i152"]) p.builder(id, `${id}-a`);
  // Odd: resumes.
  assert.equal(dryResume(p, "i151").resume, "i151-a");
  assert.equal(p.history("i151").length, 1);
  assert.equal(p.run("launch", "i151").status, 0);
  assert.equal(readLaunch(p.stateDir, "i151").resume, "i151-a");
  const odd = p.history("i151").at(-1);
  assert.equal(odd.event, "rebuild");
  assert.match(odd.summary, /^builder resumes its last session/);
  assert.equal(odd.resumed, true);
  assert.equal(odd.resume, "i151-a");
  assert.equal(odd.trial, false);
  // Even, first rebuild: fresh for the trial.
  const dry = dryResume(p, "i152");
  assert.equal(dry.resume, null);
  assert.match(dry.args[dry.args.indexOf("--prompt") + 1], /notes\.md/);
  assert.equal(p.run("launch", "i152").status, 0);
  assert.equal(readLaunch(p.stateDir, "i152").resume, null);
  const even = p.history("i152").at(-1);
  assert.equal(even.summary, "rebuild starts fresh: resume trial");
  assert.equal(even.resumed, false);
  assert.equal(even.resume, null);
  assert.equal(even.trial, true);
  assert.match(
    p.run("status", "i152").stdout,
    /rebuild starts fresh: resume trial/,
  );
  // Its second rebuild: the normal rule, so it resumes.
  p.builder("i152", "i152-b");
  assert.equal(p.run("launch", "i152").status, 0);
  assert.equal(readLaunch(p.stateDir, "i152").resume, "i152-b");
  assert.equal(
    p.history("i152").filter((h) => h.event === "rebuild").length,
    2,
  );
});

test("sessions.resumeTrial false resumes an even item's first rebuild; a value not true or false is refused", () => {
  const off = project(["i152"], "sessions: { resumeTrial: false },");
  off.builder("i152", "s1");
  assert.equal(dryResume(off, "i152").resume, "s1");
  const on = project(["i152"], "sessions: { resumeTrial: true },");
  on.builder("i152", "s1");
  assert.equal(dryResume(on, "i152").resume, null);
  const bad = project(["i152"], 'sessions: { resumeTrial: "yes" },');
  const r = bad.run("launch", "i152", "--dry-run");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr + r.stdout, /sessions\.resumeTrial/);
});

test("factory measures prints the rebuild rows after the tokens, and --json carries them and each session's resume", () => {
  const p = project(["i20", "i21"]);
  const at = (mins) => new Date(Date.now() - mins * 60_000).toISOString();
  assert.match(p.run("measures").stdout, /^rebuilds .*no rebuilds yet$/m);
  p.setStation("i20", "deployable");
  p.builder("i20", "a", { startedAt: at(90) });
  p.builder("i20", "b", { startedAt: at(60), resumed: "a" });
  p.builder("i21", "c", { startedAt: at(90) });
  p.builder("i21", "d", { startedAt: at(60) });
  const r = p.run("measures", "--json");
  assert.equal(r.status, 0, r.stderr);
  // The JSON, then any line the run prints after it (a finished item cleaned up).
  const m = JSON.parse(r.stdout.slice(0, r.stdout.indexOf("\n}\n") + 2));
  const b = m.tokens.sessions.find((x) => x.sessionId === "b");
  assert.equal(b.resumed, "a");
  assert.equal(b.item, "i20");
  assert.ok(b.cost > 0);
  assert.equal(
    m.tokens.sessions.find((x) => x.sessionId === "d").resumed,
    null,
  );
  assert.equal(m.rebuilds.resumed.count, 1);
  assert.equal(m.rebuilds.fresh.count, 1);
  assert.equal(m.rebuilds.fresh.meanToMerge, null);
  assert.equal(m.rebuilds.resumed.meanToMerge, b.cost);
  const text = p.run("measures").stdout;
  assert.match(
    text,
    /^tokens [^]*\nrebuilds \(resumed vs fresh, at plan rates\)\n/m,
  );
  assert.match(
    text,
    /^ {2}resumed {2}1 · mean \$\d+\.\d\d a rebuild · mean \$\d+\.\d\d to merge · bounced again 0%$/m,
  );
  assert.match(
    text,
    /^ {2}fresh {4}1 · mean \$\d+\.\d\d a rebuild · mean - to merge · bounced again 0%$/m,
  );
});
