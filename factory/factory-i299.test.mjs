// i299 (issue #299): the engine updates itself without stopping the heartbeat, or the line on a
// flaky test. A beat whose main has a different engine starts its check in the background and
// goes on; the check installs main's engine when main's CI passed at that commit (no tests run
// here), waits while CI runs, and stops the line naming the failing jobs and the run when CI
// failed. When gh can't say, the tests run here, each failing test file run again alone once. A
// check over its time limit is stopped and tried once more; `factory engine --retest` checks a
// failed main again; an engine installed by hand at main's commit or past it clears the stop.
//
// Each test makes a throwaway project whose main has a copy of this engine in factory/, pushed to
// a bare origin, and installs this checkout's engine into a temporary engine home. A stub gh
// answers `run list` and `run view` from files the test writes (or fails, with gh-fails).
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { newItem } from "./machine.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
const short = (sha) => sha.slice(0, 7);
const out = (r) => `${r.stdout}\n${r.stderr}`;
const ok = (r) => assert.equal(r.status, 0, out(r));
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const pids = [];
after(() => {
  for (const pid of pids)
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // Gone.
    }
});
const until = (cond, ms = 60_000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("waited too long");
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  }
};

// The engine check's test script: logs each run to ENGINE_TEST_LOG, waits `wait` ms, exits `exit`.
const check = (exit, n, wait = 0) =>
  `import { appendFileSync } from "node:fs";\nappendFileSync(process.env.ENGINE_TEST_LOG, "run ${n}\\n");\nsetTimeout(() => process.exit(${exit}), ${wait});\n`;

function setup({ script = "node factory/check.mjs" } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "i299-")));
  const origin = join(base, "origin.git");
  const root = join(base, "repo");
  const testLog = join(base, "tests.log");
  git(base, "init", "-q", "--bare", "-b", "main", origin);
  git(base, "clone", "-q", origin, root);
  git(root, "checkout", "-q", "-b", "main");
  git(root, "config", "user.email", "t@example.com");
  git(root, "config", "user.name", "T");
  mkdirSync(join(root, ".factory"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "i299",
  repo: "me/i299",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, "hidden"))} },
};
`,
  );
  mkdirSync(join(root, "factory"));
  for (const x of readdirSync(import.meta.dirname).filter(
    (x) =>
      (x.endsWith(".mjs") && !x.endsWith(".test.mjs")) || x === "README.md",
  ))
    cpSync(join(import.meta.dirname, x), join(root, "factory", x));
  cpSync(
    join(import.meta.dirname, "digests"),
    join(root, "factory", "digests"),
    {
      recursive: true,
    },
  );
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({
      name: "i299",
      private: true,
      scripts: { "test:factory": script },
    }),
  );
  const commit = (files, message) => {
    for (const [f, text] of Object.entries(files)) {
      mkdirSync(join(root, f, ".."), { recursive: true });
      writeFileSync(join(root, f), text);
    }
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", message);
    git(root, "push", "-q", "origin", "main");
    return git(root, "rev-parse", "HEAD");
  };
  const first = commit({ "factory/check.mjs": check(0, 0) }, "first");
  const bin = join(base, "bin");
  mkdirSync(bin);
  const ghLog = join(base, "gh.log");
  writeFileSync(
    join(bin, "gh"),
    `#!${process.execPath}
const fs = require("node:fs");
const a = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(ghLog)}, JSON.stringify(a) + "\\n");
const file = (f) => ${JSON.stringify(base)} + "/" + f;
if (a[0] === "run" && fs.existsSync(file("gh-fails"))) {
  console.error("HTTP 502: gh is down");
  process.exit(1);
}
if (a[0] === "run" && a[1] === "list") console.log(fs.existsSync(file("runs.json")) ? fs.readFileSync(file("runs.json"), "utf8") : "[]");
else if (a[0] === "run" && a[1] === "view") console.log(fs.existsSync(file("jobs.json")) ? fs.readFileSync(file("jobs.json"), "utf8") : "{}");
else if (a[0] === "api" && a[1] === "graphql") console.log(JSON.stringify({ data: { repository: { issues: { nodes: [] }, issue: { number: 1, title: "", blockedBy: { nodes: [] } } } } }));
else if (a[0] === "issue" && a[1] === "create") console.log("https://github.com/me/i299/issues/77");
else if (a[0] === "issue" && a[1] === "view") console.log(JSON.stringify({ state: "OPEN", labels: [{ name: "factory" }] }));
else console.log("[]");
`,
  );
  chmodSync(join(bin, "gh"), 0o755);
  const orcaLog = join(base, "orca.log");
  writeFileSync(
    join(bin, "orca"),
    `#!/bin/sh\necho "$@" >> ${JSON.stringify(orcaLog)}\necho '{}'\n`,
  );
  chmodSync(join(bin, "orca"), 0o755);
  mkdirSync(join(base, "state"), { recursive: true });
  const stateFile = join(base, "state", "state.json");
  writeFileSync(
    stateFile,
    JSON.stringify({
      version: 1,
      items: {},
      ranking: [],
      line: "running",
      parallel: 3,
    }),
  );
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([k]) =>
        !k.startsWith("FACTORY_") &&
        !k.startsWith("npm_") &&
        k !== "NODE_TEST_CONTEXT",
    ),
  );
  env.PATH = `${bin}:${process.env.PATH}`;
  env.FACTORY_ENGINE_HOME = join(base, "engine");
  env.FACTORY_COMMAND = join(base, "command", "factory");
  env.FACTORY_LAUNCH_AGENTS = join(base, "agents");
  env.FACTORY_NO_RETRO = "1";
  env.ENGINE_TEST_LOG = testLog;
  const run = (script, args, extra = {}) =>
    spawnSync(process.execPath, [script, ...args, "--project", root], {
      cwd: base,
      env: { ...env, ...extra },
      encoding: "utf8",
    });
  ok(run(FACTORY, ["install", "--no-agent"]));
  const engineHome = join(base, "engine");
  const factory = (...args) =>
    run(join(engineHome, "bin", "factory.mjs"), args);
  // A beat whose output goes to a file, so it returns when the reconcile ends, not when the
  // background check it started does (a pipe stays open while the check runs).
  const beat = (extra = {}) => {
    const log = join(base, `beat-${Date.now()}-${Math.random()}.log`);
    const fd = openSync(log, "w");
    const started = Date.now();
    const r = spawnSync(
      process.execPath,
      [join(engineHome, "bin", "factory.mjs"), "reconcile", "--project", root],
      { cwd: base, env: { ...env, ...extra }, stdio: ["ignore", fd, fd] },
    );
    closeSync(fd);
    return { status: r.status, ms: Date.now() - started, log };
  };
  const state = () => JSON.parse(readFileSync(stateFile, "utf8"));
  const checkRecord = () => {
    const f = join(base, "state", "engine-check.json");
    return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null;
  };
  return {
    base,
    root,
    engineHome,
    first,
    commit,
    factory,
    beat,
    state,
    checkRecord,
    runs: (runs) =>
      writeFileSync(join(base, "runs.json"), JSON.stringify(runs)),
    jobs: (jobs) =>
      writeFileSync(join(base, "jobs.json"), JSON.stringify({ jobs })),
    ghFails: () => writeFileSync(join(base, "gh-fails"), ""),
    ghCalls: () =>
      existsSync(ghLog)
        ? readFileSync(ghLog, "utf8")
            .split("\n")
            .filter(Boolean)
            .map((l) => JSON.parse(l))
            // The doctor's read of the open factory-fix issues (every beat) is not the check's.
            .filter((a) => !(a[1] === "list" && a.includes("factory-fix")))
        : [],
    record: () =>
      JSON.parse(readFileSync(join(engineHome, "engine.json"), "utf8")),
    tests: () =>
      existsSync(testLog)
        ? readFileSync(testLog, "utf8").split("\n").filter(Boolean)
        : [],
    orcaCalls: () => (existsSync(orcaLog) ? readFileSync(orcaLog, "utf8") : ""),
    place(n, station) {
      const work = join(base, `work-${n}`);
      mkdirSync(work, { recursive: true });
      git(work, "init", "-q", "-b", `factory/i${n}`);
      const s = state();
      s.items[`i${n}`] = {
        ...newItem({
          id: `i${n}`,
          kind: "bug",
          title: `Issue ${n}`,
          source: { issue: n },
        }),
        needs: [],
        station,
        worktree: work,
        branch: `factory/i${n}`,
      };
      writeFileSync(stateFile, JSON.stringify(s));
    },
  };
}

const RUN_URL = "https://github.com/me/i299/actions/runs/5";
const ciRun = (status, conclusion) => [
  { databaseId: 5, name: "CI", status, conclusion, url: RUN_URL },
];

test("1. the engine check runs in the background: the beat ends before it, and it installs main's engine after", () => {
  const p = setup();
  const main = p.commit(
    { "factory/check.mjs": check(0, 1, 4000) },
    "slow tests",
  );
  const b = p.beat();
  assert.equal(b.status, 0, readFileSync(b.log, "utf8"));
  const rec = p.checkRecord();
  assert.ok(rec, readFileSync(b.log, "utf8"));
  pids.push(rec.pid);
  assert.equal(rec.sha, main);
  assert.ok(alive(rec.pid), "the check outlives the beat");
  assert.match(readFileSync(b.log, "utf8"), /checking it in the background/);
  assert.equal(p.state().line, "running");
  // While it runs, a beat says so and starts no second check.
  const again = p.beat();
  assert.match(readFileSync(again.log, "utf8"), /still running/);
  assert.equal(p.checkRecord()?.pid, rec.pid);
  until(() => !alive(rec.pid));
  assert.equal(p.record().commit, main);
  assert.equal(p.checkRecord(), null, "the check removes its record");
  assert.match(readFileSync(b.log, "utf8"), /reinstalled the engine/);
});

test("2. main's CI passed at its commit: the engine is installed without running the tests here", () => {
  const p = setup();
  p.runs(ciRun("completed", "success"));
  const main = p.commit({ "factory/check.mjs": check(1, 1) }, "change");
  const r = p.factory("reconcile");
  ok(r);
  assert.deepEqual(p.tests(), []);
  assert.equal(p.record().commit, main);
  assert.match(r.stdout, /CI passed/);
  const list = p.ghCalls().find((a) => a[0] === "run" && a[1] === "list");
  assert.ok(list.includes(main), list.join(" "));
  assert.equal(p.state().line, "running");
});

test("3. main's CI still running: the installed engine stays, the line runs, and the check says it waits on CI", () => {
  const p = setup();
  p.runs(ciRun("in_progress", ""));
  const main = p.commit({ "factory/check.mjs": check(0, 1) }, "change");
  const before = p.record();
  const r = p.factory("reconcile");
  ok(r);
  assert.match(r.stdout, new RegExp(`waiting on CI for ${short(main)}`));
  assert.deepEqual(p.tests(), []);
  assert.deepEqual(p.record(), before);
  assert.equal(p.state().line, "running");
  assert.ok(!p.state().engineMain.failed);
  // Sessions start meanwhile, on the installed engine.
  p.place(7, "contract");
  ok(p.factory("launch", "i7"));
  assert.match(p.orcaCalls(), /agent launch/);
  // CI finishes green: the next beat installs it.
  p.runs(ciRun("completed", "success"));
  ok(p.factory("reconcile"));
  assert.equal(p.record().commit, main);
});

test("4. main's CI failed: nothing is installed and the line stops naming the failing job and the run", () => {
  const p = setup();
  p.runs(ciRun("completed", "failure"));
  p.jobs([
    { name: "lint", conclusion: "success" },
    { name: "test", conclusion: "failure" },
  ]);
  const main = p.commit({ "factory/check.mjs": check(0, 1) }, "change");
  const before = p.record();
  ok(p.factory("reconcile"));
  assert.deepEqual(p.tests(), []);
  assert.deepEqual(p.record(), before);
  const line = p.state().line;
  assert.match(line, /^stopped: the engine on main fails its tests/);
  assert.match(line, new RegExp(short(main)));
  assert.match(line, /its CI failed: test \(/);
  assert.ok(line.includes(RUN_URL), line);
  assert.doesNotMatch(line, /lint/);
  // The same commit isn't checked again.
  const n = p.ghCalls().length;
  ok(p.factory("reconcile"));
  assert.equal(p.ghCalls().length, n);
});

test("5. gh can't say: the tests run here, and a failing test file is run again alone once before it counts", () => {
  const p = setup({ script: 'node --test "checks/*.test.mjs"' });
  p.ghFails();
  const counter = join(p.base, "flaky-runs");
  const main = p.commit(
    {
      "factory/check.mjs": check(0, 1),
      "checks/flaky.test.mjs": `import { test } from "node:test";
import { appendFileSync, readFileSync } from "node:fs";
test("flaky under load", () => {
  appendFileSync(${JSON.stringify(counter)}, "x");
  if (readFileSync(${JSON.stringify(counter)}, "utf8").length === 1) throw new Error("timed out");
});
`,
    },
    "a flaky test",
  );
  const r = p.factory("reconcile");
  ok(r);
  assert.match(r.stdout, /gh failed: HTTP 502/);
  assert.equal(readFileSync(counter, "utf8").length, 2, out(r));
  assert.match(
    r.stdout,
    /checks\/flaky\.test\.mjs failed; running it again alone/,
  );
  assert.match(
    r.stdout,
    /flaky \(passed run alone\): checks\/flaky\.test\.mjs: flaky under load/,
  );
  assert.equal(p.record().commit, main);
  assert.equal(p.state().line, "running");
  const log = JSON.parse(
    readFileSync(join(p.engineHome, "changes.json"), "utf8"),
  );
  const notes = log.changes.filter((c) => /flaky/.test(c.text));
  assert.equal(notes.length, 1);
  assert.equal(notes[0].kind, "engine");
  assert.ok(notes[0].text.includes(main.slice(0, 7)), notes[0].text);
  assert.ok(
    notes[0].text.includes("checks/flaky.test.mjs: flaky under load"),
    notes[0].text,
  );
});

test("6, 7. factory engine --retest checks a failed main again and logs it; an engine installed by hand past main's clears the stop", () => {
  const p = setup();
  p.runs(ciRun("completed", "failure"));
  p.jobs([{ name: "test", conclusion: "failure" }]);
  const bad = p.commit({ "factory/check.mjs": check(0, 1) }, "change");
  ok(p.factory("reconcile"));
  assert.match(p.state().line, /^stopped: the engine on main/);
  // CI is run again and passes: --retest installs it, and the change log says so.
  p.runs(ciRun("completed", "success"));
  const r = p.factory("engine", "--retest");
  ok(r);
  assert.equal(p.record().commit, bad);
  assert.equal(p.state().line, "running");
  const log = JSON.parse(
    readFileSync(join(p.engineHome, "changes.json"), "utf8"),
  );
  const entry = log.changes.find((c) => /--retest/.test(c.text));
  assert.equal(entry?.kind, "engine");
  assert.match(entry.text, new RegExp(short(bad)));

  // Main fails again; the owner installs by hand from a branch with main's commit in it.
  p.runs(ciRun("completed", "failure"));
  const x = p.commit({ "factory/check.mjs": check(0, 2) }, "another change");
  ok(p.factory("reconcile"));
  assert.match(p.state().line, /^stopped: the engine on main/);
  assert.equal(p.state().engineMain.commit, x);
  git(p.root, "checkout", "-q", "-b", "hand");
  writeFileSync(join(p.root, "factory", "check.mjs"), check(0, 3));
  git(p.root, "commit", "-q", "-am", "past main");
  const hand = spawnSync(
    process.execPath,
    [
      join(p.root, "factory", "factory.mjs"),
      "install",
      "--no-agent",
      "--project",
      p.root,
    ],
    {
      cwd: p.root,
      env: {
        ...process.env,
        FACTORY_ENGINE_HOME: p.engineHome,
        FACTORY_COMMAND: join(p.base, "command", "factory"),
        FACTORY_LAUNCH_AGENTS: join(p.base, "agents"),
      },
      encoding: "utf8",
    },
  );
  ok(hand);
  const n = p.ghCalls().length;
  ok(p.factory("reconcile"));
  assert.equal(p.state().line, "running");
  assert.ok(!p.state().engineMain.failed);
  assert.equal(
    p.ghCalls().length,
    n,
    "no check: the installed engine is past main's",
  );
  assert.match(p.factory("status").stdout, /past origin\/main/);
});

test("8. while main's failed engine stops the line, an item with no session is not held for it", () => {
  const p = setup();
  p.runs(ciRun("completed", "failure"));
  p.jobs([{ name: "test", conclusion: "failure" }]);
  p.commit({ "factory/check.mjs": check(0, 1) }, "change");
  ok(p.factory("reconcile"));
  assert.match(p.state().line, /^stopped: the engine on main/);
  p.place(7, "build");
  ok(p.factory("reconcile"));
  ok(p.factory("reconcile"));
  ok(p.factory("reconcile"));
  const item = p.state().items.i7;
  assert.equal(item.waiting ?? null, null);
  assert.equal(item.noSession, undefined);
  assert.ok(!item.history.some((h) => h.event === "blocked"));
});

test("9. a check over its time limit is stopped and tried once more at the next beat; a second one stops the line", () => {
  const p = setup();
  const limit = { FACTORY_ENGINE_CHECK_MS: "1500" };
  p.commit({ "factory/check.mjs": check(0, 1, 60_000) }, "tests that hang");
  assert.equal(p.beat(limit).status, 0);
  const first = p.checkRecord();
  pids.push(first.pid);
  until(() => p.tests().length === 1);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1600);
  const stopped = p.beat(limit);
  assert.match(
    readFileSync(stopped.log, "utf8"),
    /timed out after .* runs again at the next beat/,
  );
  until(() => !alive(first.pid), 5000);
  assert.equal(p.state().line, "running");
  assert.equal(p.state().engineMain.timeouts, 1);
  // The next beat tries it again.
  assert.equal(p.beat(limit).status, 0);
  const second = p.checkRecord();
  pids.push(second.pid);
  assert.notEqual(second.pid, first.pid);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1600);
  const last = p.beat(limit);
  assert.match(readFileSync(last.log, "utf8"), /timed out again/);
  until(() => !alive(second.pid), 5000);
  assert.match(
    p.state().line,
    /^stopped: the engine on main fails its tests .*timed out twice/,
  );
});
