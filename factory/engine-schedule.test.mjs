// A new engine on main installs on a schedule (issue #271): 3 hours after the last install, at
// once while no item's session is live, or at once for the commit `factory install-now` named.
// While it waits, the installed engine stays, the line runs, and status says when it installs.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { coordinatorRefusal } from "./chat.mjs";
import { newItem } from "./machine.mjs";
import { writeRecord } from "./sessions.mjs";
import { fakeTools } from "./test-fakes.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
const out = (r) => `${r.stdout}\n${r.stderr}`;
const ok = (r) => assert.equal(r.status, 0, out(r));
const HOUR = 60 * 60_000;

// A process that reads as a live session (sessions.mjs, isLive: its command names relay.mjs).
const children = [];
function relay() {
  const dir = mkdtempSync(join(tmpdir(), "schedule-relay-"));
  const file = join(dir, "relay.mjs");
  writeFileSync(file, "setInterval(() => {}, 1000);\n");
  const child = spawn(process.execPath, [file], { stdio: "ignore" });
  children.push(child);
  return child.pid;
}
after(() => {
  for (const c of children) c.kill();
});

// A project with a bare origin whose main has this engine's files in factory/ and a check.mjs
// that `npm run test:factory` runs (logging each run). This checkout's engine installs, then the
// first reconcile installs main's (no session is live yet).
function setup() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "engine-schedule-")));
  const origin = join(base, "origin.git");
  const root = join(base, "repo");
  const stateDir = join(base, "state");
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
  name: "engineschedule",
  repo: "me/engineschedule",
  paths: { state: ${JSON.stringify(stateDir)}, home: ${JSON.stringify(join(base, "hidden"))} },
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
      name: "engineschedule",
      private: true,
      scripts: { "test:factory": "node factory/check.mjs" },
    }),
  );
  const check = (n) =>
    `import { appendFileSync } from "node:fs";\nappendFileSync(process.env.ENGINE_TEST_LOG, "run ${n}\\n");\n`;
  const commit = (files, message) => {
    for (const [f, text] of Object.entries(files))
      writeFileSync(join(root, f), text);
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", message);
    git(root, "push", "-q", "origin", "main");
    return git(root, "rev-parse", "HEAD");
  };
  const first = commit({ "factory/check.mjs": check(0) }, "first");
  const fakes = fakeTools(base);
  mkdirSync(stateDir, { recursive: true });
  const stateFile = join(stateDir, "state.json");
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
      ([k]) => !k.startsWith("FACTORY_") && !k.startsWith("npm_"),
    ),
  );
  env.PATH = `${fakes.bin}:${process.env.PATH}`;
  env.FACTORY_ENGINE_HOME = join(base, "engine");
  env.FACTORY_COMMAND = join(base, "command", "factory");
  env.FACTORY_LAUNCH_AGENTS = join(base, "agents");
  env.FACTORY_NO_RETRO = "1";
  env.ENGINE_TEST_LOG = testLog;
  const run = (script, ...args) =>
    spawnSync(process.execPath, [script, ...args, "--project", root], {
      cwd: base,
      env,
      encoding: "utf8",
    });
  ok(run(FACTORY, "install", "--no-agent"));
  const engineHome = join(base, "engine");
  const factory = (...args) =>
    run(join(engineHome, "bin", "factory.mjs"), ...args);
  const engineFile = join(engineHome, "engine.json");
  const record = () => JSON.parse(readFileSync(engineFile, "utf8"));
  // The last install `hours` ago.
  const installedAgo = (hours) =>
    writeFileSync(
      engineFile,
      JSON.stringify({
        ...record(),
        at: new Date(Date.now() - hours * HOUR).toISOString(),
      }),
    );
  const state = () => JSON.parse(readFileSync(stateFile, "utf8"));
  // An item at `station` with a live session (a relay that runs), as launch records it.
  const live = (n, station = "build", role = "builder") => {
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
    const pid = relay();
    writeRecord(stateDir, {
      item: `i${n}`,
      role,
      station,
      pid,
      startedAt: new Date().toISOString(),
    });
    return pid;
  };
  // The coordinator's chat, live.
  const chat = () =>
    writeRecord(stateDir, {
      item: "coordinator",
      role: "coordinator",
      pid: relay(),
      startedAt: new Date().toISOString(),
    });
  const tests = () =>
    existsSync(testLog)
      ? readFileSync(testLog, "utf8").split("\n").filter(Boolean)
      : [];
  ok(factory("reconcile"));
  assert.equal(record().commit, first);
  let n = 0;
  const change = () =>
    commit({ "factory/check.mjs": check(++n) }, `engine ${n}`);
  return {
    first,
    factory,
    record,
    installedAgo,
    state,
    live,
    chat,
    tests,
    change,
  };
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test("within 3 hours of the last install, a live session makes main's new engine wait, and status says when it installs", () => {
  const p = setup();
  p.installedAgo(1);
  const at = p.record().at;
  const pid = p.live(5);
  const next = p.change();
  const ran = p.tests().length;
  const r = p.factory("reconcile");
  ok(r);
  assert.doesNotMatch(r.stdout, /reinstalled the engine/, out(r));
  assert.equal(p.record().commit, p.first, "the installed engine stays");
  assert.equal(p.tests().length, ran, "nothing is checked");
  assert.equal(p.state().line, "running");
  assert.equal(p.state().engineMain.waiting, true);
  assert.equal(p.state().engineMain.failed, undefined);
  assert.equal(p.state().engineMain.barred, undefined);
  const until = new Date(Date.parse(at) + 3 * HOUR).toISOString();
  for (const cmd of ["status", "engine"]) {
    const s = p.factory(cmd);
    ok(s);
    assert.match(
      s.stdout,
      new RegExp(
        `engine: installed from ${p.first.slice(0, 7)}, behind origin/main \\(${next.slice(0, 7)}\\): waits to install at ${until.replace(/\./g, "\\.")}`,
      ),
      out(s),
    );
  }
  assert.ok(alive(pid), "the session still runs");
  // The next beat asks again: still waiting.
  ok(p.factory("reconcile"));
  assert.equal(p.record().commit, p.first);
});

test("3 hours after the last install, main's engine installs with a session live, and the session goes on", () => {
  const p = setup();
  const one = p.live(5);
  const two = p.live(6, "verify", "verifier");
  const next = p.change();
  p.installedAgo(3.1);
  const r = p.factory("reconcile");
  ok(r);
  assert.match(
    r.stdout,
    new RegExp(`reinstalled the engine.*${next.slice(0, 7)}`),
    out(r),
  );
  assert.equal(p.record().commit, next);
  assert.ok(alive(one) && alive(two), "an install stops no session");
  assert.equal(p.state().items.i5.station, "build");
  assert.equal(p.state().items.i6.station, "verify");
  // The heartbeat's own install resets the 3 hours: the next engine waits.
  const third = p.change();
  ok(p.factory("reconcile"));
  assert.equal(p.record().commit, next);
  assert.match(
    p.factory("status").stdout,
    new RegExp(
      `behind origin/main \\(${third.slice(0, 7)}\\): waits to install at`,
    ),
  );
});

test("with no item's session live, main's engine installs at once; the coordinator's chat doesn't count", () => {
  const p = setup();
  p.installedAgo(0.5);
  p.chat();
  const next = p.change();
  const r = p.factory("reconcile");
  ok(r);
  assert.match(r.stdout, /reinstalled the engine/, out(r));
  assert.equal(p.record().commit, next);
});

test("factory install-now names main's commit: the next beat installs it at once, with a session live", () => {
  const p = setup();
  p.installedAgo(0.5);
  p.live(5);
  const next = p.change();
  ok(p.factory("reconcile"));
  assert.equal(p.record().commit, p.first, "it waits first");
  const now = p.factory("install-now", next.slice(0, 7));
  ok(now);
  assert.match(now.stdout, new RegExp(`${next.slice(0, 7)}.*next beat`));
  const r = p.factory("reconcile");
  ok(r);
  assert.match(r.stdout, /reinstalled the engine/, out(r));
  assert.equal(p.record().commit, next);
  // Spent: a later main waits again.
  const later = p.change();
  ok(p.factory("reconcile"));
  assert.equal(p.record().commit, next);
  assert.match(
    p.factory("status").stdout,
    new RegExp(`behind origin/main \\(${later.slice(0, 7)}\\): waits`),
  );
});

test("factory install-now without a commit, or with one that doesn't exist, fails", () => {
  const p = setup();
  const none = p.factory("install-now");
  assert.notEqual(none.status, 0);
  assert.match(none.stderr, /needs the commit/);
  const bad = p.factory("install-now", "deadbeef");
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /no commit deadbeef/);
});

test("the coordinator may run factory install-now", () => {
  assert.equal(coordinatorRefusal("install-now", ["abc1234"]), null);
});
