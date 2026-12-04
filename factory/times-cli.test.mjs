// Issue #134 through the CLI: a scenario run that waits for a full browser pool records a `slot`
// span and a `working` span at the item's station, and `factory measures` shows each station's
// time split (working, waiting for the owner, waiting for a slot, idle), as JSON and as text.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { newItem } from "./machine.mjs";
import { recordTime, readTimes, stationTimes } from "./times.mjs";
import { readRecords, writeRecord } from "./sessions.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const ID = "i7";
const MIN = 60_000;

const gitIn =
  (cwd) =>
  (...a) =>
    execFileSync("git", a, { cwd, encoding: "utf8", stdio: "pipe" }).trim();

// A project with one item, its workspace a git repository with a bare origin, `gh` a stand-in
// that answers every list with nothing.
function project(item = {}, { config = "", state: more = {} } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "factory-i134-")));
  const root = join(dir, "repo");
  const work = join(dir, "work");
  const origin = join(dir, "origin.git");
  const state = join(dir, "state");
  const hidden = join(dir, "hidden");
  const engine = join(dir, "engine");
  mkdirSync(join(root, ".factory"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "times",
  repo: "me/times",
  paths: { state: ${JSON.stringify(state)}, home: ${JSON.stringify(hidden)} },
  ${config}
};
`,
  );
  const rootGit = gitIn(root);
  rootGit("init", "-q", "-b", "main");
  rootGit("add", ".");
  rootGit(
    "-c",
    "user.email=f@x",
    "-c",
    "user.name=f",
    "commit",
    "-q",
    "-m",
    "start",
  );

  execFileSync("git", ["init", "-q", "--bare", origin]);
  mkdirSync(work);
  const git = gitIn(work);
  git("init", "-q", "-b", `factory/${ID}`);
  git("config", "user.email", "f@x");
  git("config", "user.name", "f");
  git("remote", "add", "origin", origin);
  writeFileSync(join(work, "app.js"), "built\n");
  git("add", ".");
  git("commit", "-q", "-m", "the build");
  git("push", "-q", "origin", "HEAD");
  const head = git("rev-parse", "HEAD");
  rootGit("remote", "add", "origin", work);

  const scen = join(hidden, "scenarios", ID);
  mkdirSync(scen, { recursive: true });
  writeFileSync(join(scen, "s0.mjs"), "console.log('scenario');\n");
  writeFileSync(
    join(scen, "manifest.json"),
    JSON.stringify({
      files: [{ from: "s0.mjs", to: "checks/factory-i7.mjs" }],
      commands: ["node checks/factory-i7.mjs"],
    }),
  );

  const it = {
    ...newItem({
      id: ID,
      kind: "factory",
      title: "Times",
      source: { issue: 7 },
    }),
    station: "verify",
    worktree: work,
    branch: `factory/${ID}`,
    pr: 8,
    ...item,
  };
  mkdirSync(state, { recursive: true });
  writeFileSync(
    join(state, "state.json"),
    JSON.stringify({ ...more, items: { [ID]: it, ...(more.items ?? {}) } }),
  );

  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "gh"),
    `#!${process.execPath}\nprocess.stdout.write("[]\\n");\n`,
  );
  chmodSync(join(bin, "gh"), 0o755);

  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("FACTORY_")) delete env[k];
  Object.assign(env, {
    PATH: `${bin}:${process.env.PATH}`,
    FACTORY_PROJECT: root,
    FACTORY_ENGINE_HOME: engine,
    FACTORY_NO_RETRO: "1",
  });
  const factory = (cwd, ...args) => {
    const r = spawnSync(process.execPath, [FACTORY, ...args], {
      cwd,
      env,
      encoding: "utf8",
      maxBuffer: 1 << 28,
    });
    return {
      status: r.status,
      output: `${r.stdout ?? ""}${r.stderr ?? ""}`,
      stdout: r.stdout,
    };
  };
  return { dir, root, work, state, engine, head, env, factory };
}

test("a scenario run that waits for a full browser pool records a slot span, then a working span, at the item's station", async () => {
  const p = project();
  // Both browser slots held by this test's own process, freed a moment after the run says it
  // waits.
  const pool = join(p.engine, "browser-slots");
  mkdirSync(pool, { recursive: true });
  const held = [0, 1].map((n) => join(pool, `slot-${n}`));
  for (const f of held)
    writeFileSync(f, JSON.stringify({ pid: process.pid, label: "other" }));

  const child = spawn(
    process.execPath,
    [FACTORY, "scenarios", ID, "--sha", p.head],
    { cwd: p.root, env: p.env },
  );
  let output = "";
  let freed = false;
  const onData = (d) => {
    output += d;
    if (!freed && /waiting for a browser slot/.test(output)) {
      freed = true;
      setTimeout(() => {
        for (const f of held) rmSync(f, { force: true });
      }, 1200);
    }
  };
  child.stdout.on("data", onData);
  child.stderr.on("data", onData);
  const status = await new Promise((done) => child.on("close", done));
  assert.equal(status, 0, output);
  assert.match(output, /waiting for a browser slot/);
  const spans = readTimes(p.state, ID);
  const slot = spans.find((s) => s.kind === "slot");
  const working = spans.find((s) => s.kind === "working");
  assert.ok(slot, JSON.stringify(spans));
  assert.ok(working, JSON.stringify(spans));
  assert.equal(slot.station, "verify");
  assert.equal(working.station, "verify");
  assert.ok(
    Date.parse(slot.to) - Date.parse(slot.from) >= 1000,
    JSON.stringify(slot),
  );
  assert.ok(
    Date.parse(working.from) >= Date.parse(slot.to),
    JSON.stringify(spans),
  );
  assert.ok(
    Date.parse(working.to) > Date.parse(working.from),
    JSON.stringify(working),
  );
});

test("factory measures shows each station's time split, from the history, the spans and the sessions", () => {
  const now = Date.now();
  const t = (m) => new Date(now - m * MIN).toISOString();
  const p = project({
    station: "build",
    history: [
      { at: t(60), event: "start", station: "contract" },
      { at: t(50), event: "contract-ok", station: "build" },
      {
        at: t(40),
        event: "blocked",
        station: "build",
        hold: true,
        class: "product",
      },
      { at: t(30), event: "resolve", station: "build", answerMs: 10 * MIN },
    ],
  });
  recordTime(p.state, ID, {
    kind: "slot",
    station: "contract",
    from: t(60),
    to: t(55),
  });
  recordTime(p.state, ID, {
    kind: "working",
    station: "contract",
    from: t(55),
    to: t(52),
  });
  writeRecord(p.state, {
    item: ID,
    station: "build",
    pid: 1,
    startedAt: t(30),
    endedAt: t(10),
  });

  const j = p.factory(p.root, "measures", "--json");
  assert.equal(j.status, 0, j.output);
  const m = JSON.parse(j.stdout);
  const contract = m.time.byItem[ID].contract;
  assert.equal(contract.slot, 5 * MIN);
  assert.equal(contract.working, 3 * MIN);
  assert.equal(contract.idle, 2 * MIN);
  const build = m.time.byItem[ID].build;
  assert.equal(build.owner, 10 * MIN);
  assert.equal(build.working, 20 * MIN);
  assert.ok(Math.abs(build.idle - 20 * MIN) < MIN, JSON.stringify(build));
  assert.deepEqual(m.time.byStation.contract, contract);

  const text = p.factory(p.root, "measures");
  assert.equal(text.status, 0, text.output);
  const line = text.output
    .split("\n")
    .find((l) => /^\s+build\s/.test(l) && /working/.test(l));
  assert.ok(line, text.output);
  assert.match(
    line,
    /working 20m · waiting for the owner 10m · waiting for a slot 0m · idle 20m/,
  );
  assert.match(
    text.output,
    /contract\s+working 3m · waiting for the owner 0m · waiting for a slot 5m · idle 2m/,
  );
});

// Holds every slot of `pool` with this test's own process, freed `after` ms once `child` says it
// waits. Resolves with the child's exit status and output.
function waitThenFree(child, pool, after = 1200) {
  mkdirSync(pool, { recursive: true });
  const held = [0, 1].map((n) => join(pool, `slot-${n}`));
  for (const f of held)
    writeFileSync(f, JSON.stringify({ pid: process.pid, label: "other" }));
  let output = "";
  let freed = false;
  const onData = (d) => {
    output += d;
    if (!freed && /waiting for a \w+ slot/.test(output)) {
      freed = true;
      setTimeout(() => {
        for (const f of held) rmSync(f, { force: true });
      }, after);
    }
  };
  child.stdout.on("data", onData);
  child.stderr.on("data", onData);
  return new Promise((done) =>
    child.on("close", (status) => done({ status, output })),
  );
}

test("factory run with a slotted command, against a full pool, records one slot span and then one working span at the item's station", async () => {
  const p = project(
    { station: "build" },
    {
      config: `run: { e2e: { run: ["sh", "-c", "sleep 0.3"], slot: "browser" } },`,
    },
  );
  const child = spawn(process.execPath, [FACTORY, "run", "e2e"], {
    cwd: p.work,
    env: p.env,
  });
  const r = await waitThenFree(child, join(p.engine, "browser-slots"));
  assert.match(r.output, /waiting for a browser slot/);
  const spans = readTimes(p.state, ID);
  assert.deepEqual(
    spans.map((s) => [s.kind, s.station]),
    [
      ["slot", "build"],
      ["working", "build"],
    ],
    r.output,
  );
  const [slot, working] = spans;
  assert.ok(
    Date.parse(slot.to) - Date.parse(slot.from) >= 1000,
    JSON.stringify(slot),
  );
  assert.ok(
    Date.parse(working.from) >= Date.parse(slot.to),
    JSON.stringify(spans),
  );
  assert.ok(
    Date.parse(working.to) > Date.parse(working.from),
    JSON.stringify(working),
  );
});

test("the relay sets endedAt on the session's record when its Claude exits", () => {
  const p = project({ station: "build" });
  const fake = join(p.dir, "fake-claude");
  writeFileSync(fake, "#!/bin/sh\nsleep 0.2\nexit 0\n");
  chmodSync(fake, 0o755);
  mkdirSync(p.engine, { recursive: true });
  writeFileSync(
    join(p.engine, "projects.json"),
    JSON.stringify({ projects: { times: { name: "times", state: p.state } } }),
  );
  const r = spawnSync(
    process.execPath,
    [
      join(import.meta.dirname, "relay.mjs"),
      fake,
      "--input-format",
      "stream-json",
    ],
    {
      cwd: p.work,
      encoding: "utf8",
      env: { ...p.env, HOME: p.dir, CLAUDE_CONFIG_DIR: join(p.dir, ".claude") },
    },
  );
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  const [record] = readRecords(p.state, ID);
  assert.ok(record, `no record:\n${r.stdout}${r.stderr}`);
  assert.ok(record.endedAt, JSON.stringify(record));
  assert.ok(Date.parse(record.endedAt) >= Date.parse(record.startedAt));
  assert.equal(record.station, "build");
});

test("a queued item that waits for a full line, then starts, has that wait as waiting for a slot, not idle", () => {
  const now = Date.now();
  const t = (m) => new Date(now - m * MIN).toISOString();
  // i7 is queued (20 minutes ago); i8 takes the line's only place.
  const p = project(
    {
      station: "queued",
      history: [{ at: t(20), event: "queued", station: "queued" }],
    },
    {
      state: {
        parallel: 1,
        line: "running",
        items: {
          i8: {
            ...newItem({
              id: "i8",
              kind: "factory",
              title: "Busy",
              source: { issue: 8 },
            }),
            station: "build",
          },
        },
      },
    },
  );
  const full = p.factory(p.root, "next");
  assert.equal(full.status, 0, full.output);
  assert.match(full.output, /At capacity/);
  // It has waited ten minutes since the line was first found full.
  const mark = join(p.state, "times", "no-room.json");
  const m = JSON.parse(readFileSync(mark, "utf8"));
  assert.equal(m.item, ID);
  writeFileSync(mark, JSON.stringify({ ...m, since: t(10) }));
  // Still full: the same wait goes on, nothing recorded yet.
  p.factory(p.root, "next");
  assert.deepEqual(readTimes(p.state, ID), []);

  // i8 finishes: the line has room, and feeding starts i7.
  const s = JSON.parse(readFileSync(join(p.state, "state.json"), "utf8"));
  s.items.i8.station = "done";
  writeFileSync(join(p.state, "state.json"), JSON.stringify(s));
  const fed = p.factory(p.root, "feed", "--no-gh", "--dry-run");
  assert.equal(fed.status, 0, fed.output);
  assert.match(fed.output, /would start i7/);

  const spans = readTimes(p.state, ID);
  assert.equal(spans.length, 1, JSON.stringify(spans));
  assert.equal(spans[0].kind, "slot");
  assert.equal(spans[0].station, "queued");
  const item = JSON.parse(readFileSync(join(p.state, "state.json"), "utf8"))
    .items[ID];
  const q = stationTimes(item, spans, { now: Date.parse(spans[0].to) }).queued;
  assert.ok(Math.abs(q.slot - 10 * MIN) < MIN, JSON.stringify(q));
  assert.ok(Math.abs(q.idle - 10 * MIN) < MIN, JSON.stringify(q));
});

test("a finished item's sessions still count as working after its cleanup removes their records", () => {
  const now = Date.now();
  const t = (m) => new Date(now - m * MIN).toISOString();
  const p = project({
    station: "build",
    history: [
      { at: t(60), event: "start", station: "contract" },
      { at: t(50), event: "contract-ok", station: "build" },
    ],
  });
  // `orca worktree rm` removes the workspace, as the real one does.
  writeFileSync(
    join(p.dir, "bin", "orca"),
    `#!${process.execPath}
const { rmSync } = require("node:fs");
const a = process.argv.find((x) => x.startsWith("path:"));
if (a) rmSync(a.slice(5), { recursive: true, force: true });
process.stdout.write("{}\\n");
`,
  );
  chmodSync(join(p.dir, "bin", "orca"), 0o755);
  writeRecord(p.state, {
    item: ID,
    role: "contract",
    station: "contract",
    pid: 1,
    startedAt: t(58),
    endedAt: t(52),
  });
  writeRecord(p.state, {
    item: ID,
    role: "builder",
    station: "build",
    pid: 2,
    startedAt: t(45),
    endedAt: t(25),
  });

  const r = p.factory(p.root, "event", ID, "drop", "--detail", "not needed");
  assert.equal(r.status, 0, r.output);
  const s = JSON.parse(readFileSync(join(p.state, "state.json"), "utf8"));
  assert.equal(s.items[ID].station, "dropped");
  assert.equal(s.items[ID].worktree, null, r.output);
  assert.deepEqual(readRecords(p.state, ID), []);

  const j = p.factory(p.root, "measures", "--json");
  assert.equal(j.status, 0, j.output);
  const m = JSON.parse(j.stdout);
  assert.equal(m.time.byItem[ID].contract.working, 6 * MIN);
  assert.equal(m.time.byItem[ID].build.working, 20 * MIN);
  assert.equal(m.time.byStation.build.working, 20 * MIN);

  // Cleaning up again (or reading with the records back) counts each session once.
  const again = p.factory(p.root, "measures", "--json");
  assert.equal(
    JSON.parse(again.stdout).time.byItem[ID].build.working,
    20 * MIN,
  );
});
