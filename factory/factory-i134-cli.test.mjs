// Factory item i134 (issue #134), through the real `factory` command: a scenario run that waits
// for a browser slot records its wait and its run at the item's station, and `factory measures`
// (and `--json`) gives each item's time per station, working, waiting for the owner, waiting for
// a slot and idle, from what was recorded: the runs' spans and the sessions' records.
//
// Each test drives `factory` against a throwaway project: a git repository with a config, its
// state, hidden home and engine home in a temporary folder, one item, and a `gh` stand-in that
// answers every question with an empty list.

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { newItem } from "./machine.mjs";
import { writeRecord } from "./sessions.mjs";
import { recordTime } from "./times.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const ID = "i7";
const MIN = 60_000;
const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), "factory-i134-")));
const iso = (ms) => new Date(ms).toISOString();

function gitIn(cwd) {
  return (...a) =>
    execFileSync("git", a, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
}

// A project with one item (`item` overrides its fields). The item's workspace is a git repository
// on its branch, pushed to a bare origin that the project's checkout also fetches from, so a
// scenario run can check out its commit. `commands` are the hidden manifest's.
function project({ item: extra = {}, commands = ["node -e 0"] } = {}) {
  const dir = tmp();
  const root = join(dir, "repo");
  const work = join(dir, "work");
  const origin = join(dir, "origin.git");
  const state = join(dir, "state");
  const hidden = join(dir, "hidden");
  const engine = join(dir, "engine");
  mkdirSync(join(root, ".factory", "roles"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "times",
  repo: "me/times",
  paths: { state: ${JSON.stringify(state)}, home: ${JSON.stringify(hidden)} },
};
`,
  );
  writeFileSync(join(root, ".factory", "roles", "contract.md"), "# contract\n");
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
  rootGit("remote", "add", "origin", origin);

  // The hidden scenarios: one file and the manifest.
  const sc = join(hidden, "scenarios", ID);
  mkdirSync(sc, { recursive: true });
  writeFileSync(join(sc, "s0.mjs"), "// a scenario\n");
  writeFileSync(
    join(sc, "manifest.json"),
    JSON.stringify({
      files: [{ from: "s0.mjs", to: `checks/factory-${ID}.mjs` }],
      commands,
    }),
  );
  writeFileSync(join(sc, "interface.md"), "# Interface\n\n- `x`\n");

  const item = {
    ...newItem({
      id: ID,
      kind: "factory",
      title: "Times",
      source: { issue: 134 },
    }),
    station: "verify",
    worktree: work,
    branch: `factory/${ID}`,
    pr: 51,
    ...extra,
  };
  mkdirSync(state, { recursive: true });
  writeFileSync(
    join(state, "state.json"),
    JSON.stringify({
      version: 1,
      items: { [ID]: item },
      ranking: [],
      line: "running",
      parallel: 5,
    }),
  );

  // The machine's browser pool has one slot.
  mkdirSync(engine, { recursive: true });
  writeFileSync(
    join(engine, "settings.json"),
    JSON.stringify({ slots: { browser: 1 } }),
  );

  const bin = join(dir, "bin");
  mkdirSync(bin);
  const gh = join(bin, "gh");
  writeFileSync(gh, `#!${process.execPath}\nprocess.stdout.write("[]\\n");\n`);
  chmodSync(gh, 0o755);

  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("FACTORY_")) delete env[k];
  Object.assign(env, {
    PATH: `${bin}:${process.env.PATH}`,
    FACTORY_PROJECT: root,
    FACTORY_ENGINE_HOME: engine,
    FACTORY_NO_RETRO: "1",
  });

  // Runs `factory` without blocking the test, so it can free a slot while the command waits.
  // The promise's `live()` gives the output so far, to see when the command starts to wait.
  const factory = (cwd, ...args) => {
    let output = "";
    let stdout = "";
    const done = new Promise((resolve) => {
      const c = spawn(process.execPath, [FACTORY, ...args], { cwd, env });
      c.stdout.on("data", (d) => {
        output += d;
        stdout += d;
      });
      c.stderr.on("data", (d) => (output += d));
      c.on("close", (status) => {
        done.closed = true;
        resolve({ status, output, stdout });
      });
    });
    done.live = () => output;
    return done;
  };
  const ok = async (cwd, ...args) => {
    const r = await factory(cwd, ...args);
    assert.equal(r.status, 0, `factory ${args.join(" ")}:\n${r.output}`);
    return r;
  };
  const read = () =>
    JSON.parse(readFileSync(join(state, "state.json"), "utf8")).items[ID];
  return { dir, root, work, state, engine, head, factory, ok, read };
}

// Another project's run holding the browser pool's one slot, until `free` is called.
function holdSlot(engine) {
  const other = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], {
    stdio: "ignore",
  });
  const dir = join(engine, "browser-slots");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "slot-0"),
    JSON.stringify({ pid: other.pid, label: "another project's e2e" }),
  );
  return { free: () => other.kill("SIGKILL") };
}

const timeOf = async (p) =>
  JSON.parse((await p.ok(p.root, "measures", "--json")).stdout).time;

const total = (s) =>
  (s?.working ?? 0) + (s?.owner ?? 0) + (s?.slot ?? 0) + (s?.idle ?? 0);

test("1. Given the browser pool full, when an item's scenario run at verify waits for the slot and then runs, then factory measures --json gives verify its wait as waiting for a slot and its run as working", async () => {
  const p = project({
    commands: ['node -e "setTimeout(() => {}, 1500)"'],
  });
  const other = holdSlot(p.engine);
  const started = Date.now();
  const running = p.factory(p.root, "scenarios", ID, "--sha", p.head);
  // Free the slot only once the run is waiting for it (it sets up its worktree first), then
  // a further 2s, so the run waits about 2s.
  const slots = join(p.engine, "browser-slots");
  const waiting = () =>
    /waiting for a browser slot/.test(running.live()) ||
    readdirSync(slots).some((f) => f.startsWith("waiting"));
  for (let i = 0; i < 1200 && !waiting() && !running.closed; i++)
    await new Promise((r) => setTimeout(r, 100));
  assert.ok(waiting(), `the run never waited for a slot:\n${running.live()}`);
  await new Promise((r) => setTimeout(r, 2000));
  other.free();
  const r = await running;
  const elapsed = Date.now() - started;
  assert.equal(r.status, 0, r.output);
  assert.match(r.output, /PASS at/);

  const t = await timeOf(p);
  const v = t.byItem[ID].verify;
  assert.ok(v, `no time at verify:\n${JSON.stringify(t, null, 2)}`);
  assert.ok(v.slot >= 1500, `waiting for a slot ${v.slot}ms, expected ~2s`);
  assert.ok(v.working >= 1400, `working ${v.working}ms, expected over 1.5s`);
  assert.ok(
    v.slot + v.working <= elapsed + 500,
    `slot ${v.slot} + working ${v.working} is more than the ${elapsed}ms the run took`,
  );
  assert.equal(v.owner, 0);
  assert.ok(t.byStation.verify.slot >= v.slot);
});

test("2. Given an item's history, its sessions' records and its runs' spans, when factory measures --json runs, then each station's time is split from them, a session counting until it ended or the item left its station, and nothing is counted after the merge", async () => {
  const T0 = Date.now() - 24 * 60 * MIN;
  const at = (m) => iso(T0 + m * MIN);
  const p = project({
    item: {
      station: "done",
      worktree: null,
      history: [
        { at: at(0), event: "queued", station: "queued" },
        { at: at(0), event: "start", station: "contract" },
        { at: at(10), event: "contract-ok", station: "build" },
        { at: at(70), event: "built", station: "verify" },
        { at: at(80), event: "verify-pass", station: "ci" },
        { at: at(90), event: "ci-passed", station: "merge" },
        { at: at(90), event: "merged", station: "done" },
      ],
    },
  });
  // The contract's session: no end recorded (its process is gone); the item left at minute 10.
  writeRecord(p.state, {
    item: ID,
    role: "contract",
    station: "contract",
    pid: 999_999,
    startedAt: at(1),
  });
  // The builder's session: started at 11, ended at 61.
  writeRecord(p.state, {
    item: ID,
    role: "builder",
    station: "build",
    pid: 999_998,
    startedAt: at(11),
    endedAt: at(61),
  });
  // The scenario run at verify: 2 minutes for a slot, 5 running.
  recordTime(p.state, ID, {
    kind: "slot",
    station: "verify",
    from: at(70),
    to: at(72),
  });
  recordTime(p.state, ID, {
    kind: "working",
    station: "verify",
    from: at(72),
    to: at(77),
  });

  const t = await timeOf(p);
  const mine = t.byItem[ID];
  const pick = (s) => ({
    working: s?.working ?? 0,
    owner: s?.owner ?? 0,
    slot: s?.slot ?? 0,
    idle: s?.idle ?? 0,
  });
  assert.deepEqual(pick(mine.contract), {
    working: 9 * MIN,
    owner: 0,
    slot: 0,
    idle: 1 * MIN,
  });
  assert.deepEqual(pick(mine.build), {
    working: 50 * MIN,
    owner: 0,
    slot: 0,
    idle: 10 * MIN,
  });
  assert.deepEqual(pick(mine.verify), {
    working: 5 * MIN,
    owner: 0,
    slot: 2 * MIN,
    idle: 3 * MIN,
  });
  assert.deepEqual(pick(mine.ci), {
    working: 0,
    owner: 0,
    slot: 0,
    idle: 10 * MIN,
  });
  assert.equal(total(mine.done), 0, "time after the merge was counted");
});

test("3. Given an item's recorded time, when factory measures runs without --json, then it prints each station's working, waiting for the owner, waiting for a slot and idle time", async () => {
  const T0 = Date.now() - 60 * MIN;
  const at = (m) => iso(T0 + m * MIN);
  const p = project({
    item: {
      station: "verify",
      history: [
        { at: at(0), event: "queued", station: "queued" },
        { at: at(0), event: "start", station: "contract" },
        { at: at(0), event: "contract-ok", station: "build" },
        { at: at(0), event: "built", station: "verify" },
      ],
    },
  });
  recordTime(p.state, ID, {
    kind: "slot",
    station: "verify",
    from: at(0),
    to: at(10),
  });
  recordTime(p.state, ID, {
    kind: "working",
    station: "verify",
    from: at(10),
    to: at(15),
  });
  const r = await p.ok(p.root, "measures");
  const line = r.stdout
    .split("\n")
    .find((l) => /verify/.test(l) && /waiting for a slot/.test(l));
  assert.ok(line, `no time line for verify:\n${r.stdout}`);
  assert.match(line, /working/);
  assert.match(line, /waiting for the owner/);
  assert.match(line, /idle/);
});
