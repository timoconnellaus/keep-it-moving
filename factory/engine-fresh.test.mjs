// The heartbeat keeps the installed engine up to date with origin/main's factory/ (issue #98):
// install records what it installed; reconcile tests a newer engine in its checkout of main and
// installs it when the tests pass, stops the line when they fail, and does nothing when factory/
// didn't change; while the engine is behind, no session starts. A project whose main has no
// factory/ is none of this.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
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
import { test } from "node:test";
import { newItem } from "./machine.mjs";
import { withExamples } from "./test-helpers.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();

const queued = (n) => ({
  ...newItem({
    id: `i${n}`,
    kind: "bug",
    title: `Issue ${n}`,
    source: { issue: n },
  }),
  needs: [],
});

// A project with a bare origin. With `engine`, its main has a factory/ folder: this engine's
// files and a `check.mjs` that `npm run test:factory` runs (logging each run, exiting `exit`).
function setup({ engine = true } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "engine-fresh-")));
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
  name: "enginefresh",
  repo: "me/enginefresh",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, "hidden"))} },
};
`,
  );
  writeFileSync(join(root, "README.md"), "a project\n");
  if (engine) {
    mkdirSync(join(root, "factory"));
    for (const x of readdirSync(import.meta.dirname).filter(
      (x) =>
        (x.endsWith(".mjs") && !x.endsWith(".test.mjs")) || x === "README.md",
    ))
      cpSync(join(import.meta.dirname, x), join(root, "factory", x));
    cpSync(
      join(import.meta.dirname, "digests"),
      join(root, "factory", "digests"),
      { recursive: true },
    );
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({
        name: "enginefresh",
        private: true,
        scripts: { "test:factory": "node factory/check.mjs" },
      }),
    );
  }
  const commit = (files, message) => {
    for (const [f, text] of Object.entries(files))
      writeFileSync(join(root, f), text);
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", message);
    git(root, "push", "-q", "origin", "main");
    return git(root, "rev-parse", "HEAD");
  };
  const check = (exit, n) =>
    `import { appendFileSync } from "node:fs";\nappendFileSync(process.env.ENGINE_TEST_LOG, "run ${n}\\n");\nprocess.exit(${exit});\n`;
  const first = commit(
    engine ? { "factory/check.mjs": check(0, 0) } : {},
    "first",
  );
  const bin = join(base, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "gh"),
    `#!${process.execPath}
const a = process.argv.slice(2);
if (a[0] === "api" && a[1] === "graphql") {
  console.log(JSON.stringify({ data: { repository: { issues: { nodes: [] }, issue: { number: 1, title: "", blockedBy: { nodes: [] } } } } }));
} else if (a[0] === "issue" && a[1] === "view") {
  const n = a.slice(2).find((x, k, all) => String(Number(x)) === x && all[k - 1] !== "--repo");
  console.log(JSON.stringify({ number: Number(n), state: "OPEN", title: "Issue " + n, body: ${JSON.stringify(withExamples(""))}, labels: [{ name: "factory" }] }));
} else console.log("[]");
`,
  );
  chmodSync(join(bin, "gh"), 0o755);
  const orcaLog = join(base, "orca.log");
  const worktree = join(base, "workspace");
  mkdirSync(worktree, { recursive: true });
  git(worktree, "init", "-q", "-b", "factory/work");
  writeFileSync(
    join(bin, "orca"),
    `#!/bin/sh\necho "$@" >> ${JSON.stringify(orcaLog)}\necho '{"path": ${JSON.stringify(worktree)}}'\n`,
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
      ([k]) => !k.startsWith("FACTORY_") && !k.startsWith("npm_"),
    ),
  );
  env.PATH = `${bin}:${process.env.PATH}`;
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
  // This checkout's engine installs first; then the command runs whichever engine is installed.
  const installed = run(FACTORY, "install", "--no-agent");
  assert.equal(installed.status, 0, out(installed));
  const engineHome = join(base, "engine");
  const factory = (...args) =>
    run(join(engineHome, "bin", "factory.mjs"), ...args);
  const state = () => JSON.parse(readFileSync(stateFile, "utf8"));
  const queue = (...ns) => {
    const s = state();
    for (const n of ns) s.items[`i${n}`] = queued(n);
    writeFileSync(stateFile, JSON.stringify(s));
  };
  // An item at `station`, with its own workspace (a session station's item, mid-flight).
  const place = (n, station) => {
    const work = join(base, `work-${n}`);
    mkdirSync(work, { recursive: true });
    git(work, "init", "-q", "-b", `factory/i${n}`);
    const s = state();
    s.items[`i${n}`] = {
      ...queued(n),
      station,
      worktree: work,
      branch: `factory/i${n}`,
    };
    writeFileSync(stateFile, JSON.stringify(s));
  };
  const record = () =>
    JSON.parse(readFileSync(join(engineHome, "engine.json"), "utf8"));
  const tests = () =>
    existsSync(testLog)
      ? readFileSync(testLog, "utf8").split("\n").filter(Boolean)
      : [];
  const orcaCalls = () =>
    existsSync(orcaLog) ? readFileSync(orcaLog, "utf8") : "";
  return {
    root,
    engineHome,
    first,
    commit,
    check,
    factory,
    state,
    queue,
    place,
    record,
    tests,
    orcaCalls,
  };
}

const out = (r) => `${r.stdout}\n${r.stderr}`;
const ok = (r) => assert.equal(r.status, 0, out(r));
const treeOf = (root, sha) =>
  execFileSync("git", ["rev-parse", `${sha}:factory`], {
    cwd: root,
    encoding: "utf8",
  }).trim();

test("install records the commit it installed from and that commit's factory/ tree", () => {
  const p = setup();
  const head = git(import.meta.dirname, "rev-parse", "HEAD");
  assert.deepEqual(
    { commit: p.record().commit, tree: p.record().tree },
    { commit: head, tree: treeOf(import.meta.dirname, head) },
  );
});

test("reconcile installs a newer engine whose tests pass, and does nothing when only other files move", () => {
  const p = setup();
  const r = p.factory("reconcile");
  ok(r);
  assert.match(
    r.stdout,
    new RegExp(`reinstalled the engine.*${p.first.slice(0, 7)}`),
    out(r),
  );
  assert.equal(p.tests().length, 1);
  assert.deepEqual(
    { commit: p.record().commit, tree: p.record().tree },
    { commit: p.first, tree: treeOf(p.root, p.first) },
  );
  assert.equal(
    readFileSync(join(p.engineHome, "bin", "check.mjs"), "utf8"),
    p.check(0, 0),
  );
  assert.equal(p.state().line, "running");
  let status = p.factory("status");
  assert.match(
    status.stdout,
    new RegExp(
      `engine: installed from ${p.first.slice(0, 7)}, up to date with origin/main`,
    ),
  );
  // Main moves, but not its factory/: no tests, no install.
  p.commit({ "README.md": "changed\n" }, "docs");
  const again = p.factory("reconcile");
  ok(again);
  assert.doesNotMatch(again.stdout, /reinstalled the engine/);
  assert.equal(p.tests().length, 1);
  assert.equal(p.record().commit, p.first);
  status = p.factory("status");
  assert.match(status.stdout, /up to date with origin\/main/);
});

test("failing tests on main install nothing, stop the line, and start no session until a fixed main is installed", () => {
  const p = setup();
  ok(p.factory("reconcile"));
  const good = p.record();
  const bad = p.commit({ "factory/check.mjs": p.check(1, 1) }, "breaks");
  const r = p.factory("reconcile");
  ok(r);
  assert.doesNotMatch(r.stdout, /reinstalled the engine/);
  assert.equal(p.tests().length, 2);
  assert.deepEqual(p.record(), good);
  assert.equal(
    readFileSync(join(p.engineHome, "bin", "check.mjs"), "utf8"),
    p.check(0, 0),
  );
  assert.match(p.state().line, /^stopped: the engine on main fails its tests/);
  assert.match(
    p.factory("status").stdout,
    new RegExp(
      `engine: installed from ${p.first.slice(0, 7)}, behind origin/main \\(${bad.slice(0, 7)}\\)`,
    ),
  );
  // The owner runs the line again: still no session.
  ok(p.factory("line", "run"));
  p.queue(7);
  const fed = p.factory("feed");
  ok(fed);
  assert.match(fed.stdout, /installed engine.*behind/);
  assert.equal(p.state().items.i7.station, "queued");
  assert.doesNotMatch(p.orcaCalls(), /worktree create|agent launch/);
  const started = p.factory("start", "i7");
  assert.notEqual(started.status, 0);
  assert.match(out(started), /installed engine.*behind/);
  assert.equal(p.state().items.i7.station, "queued");
  // The same main isn't tested again; a fixed one is installed, and feed starts again.
  ok(p.factory("reconcile"));
  assert.equal(p.tests().length, 2);
  const fixed = p.commit({ "factory/check.mjs": p.check(0, 2) }, "fixes");
  const again = p.factory("reconcile");
  ok(again);
  assert.match(
    again.stdout,
    new RegExp(`reinstalled the engine.*${fixed.slice(0, 7)}`),
  );
  assert.equal(p.record().commit, fixed);
  assert.match(p.factory("status").stdout, /up to date with origin\/main/);
  const fedAgain = p.factory("feed");
  ok(fedAgain);
  assert.notEqual(p.state().items.i7.station, "queued");
  assert.match(p.orcaCalls(), /worktree create/);
});

test("a project whose main has no factory/ reconciles and feeds as before", () => {
  const p = setup({ engine: false });
  const before = p.record();
  const r = p.factory("reconcile");
  ok(r);
  assert.equal(p.tests().length, 0);
  assert.deepEqual(p.record(), before);
  assert.equal(p.state().line, "running");
  assert.doesNotMatch(p.factory("status").stdout, /origin\/main/);
  p.queue(8);
  ok(p.factory("feed"));
  assert.notEqual(p.state().items.i8.station, "queued");
  assert.match(p.orcaCalls(), /worktree create/);
});

test("while main's engine fails, launch and event start no session, and the beat after a fixed main is installed launches them", () => {
  const p = setup();
  ok(p.factory("reconcile"));
  p.commit({ "factory/check.mjs": p.check(1, 1) }, "breaks");
  ok(p.factory("reconcile"));
  assert.match(p.state().line, /^stopped: the engine on main fails its tests/);
  p.place(7, "contract");
  p.place(8, "verify");

  const launched = p.factory("launch", "i7");
  assert.notEqual(launched.status, 0, out(launched));
  assert.match(out(launched), /installed engine.*behind/);
  assert.doesNotMatch(p.orcaCalls(), /agent launch/);

  // The event stands (the item moves), but the next station's session doesn't start.
  const moved = p.factory(
    "event",
    "i8",
    "verify-fail",
    "--summary",
    "It misses a case.",
    "--detail",
    "the case",
  );
  ok(moved);
  assert.equal(p.state().items.i8.station, "build");
  assert.match(out(moved), /installed engine.*behind/);
  assert.doesNotMatch(p.orcaCalls(), /agent launch/);

  // A fixed main: its check installs it in the background (issue #299), so its own beat still
  // starts no session; the next beat finds the engine up to date and starts both held sessions.
  p.commit({ "factory/check.mjs": p.check(0, 2) }, "fixes");
  const again = p.factory("reconcile");
  ok(again);
  assert.match(again.stdout, /reinstalled the engine/);
  assert.doesNotMatch(p.orcaCalls(), /agent launch/);
  ok(p.factory("reconcile"));
  const launches = p
    .orcaCalls()
    .split("\n")
    .filter((l) => /agent launch/.test(l));
  assert.equal(launches.length, 2, p.orcaCalls());
  assert.ok(
    launches.some((l) => l.includes("work-7")),
    launches.join("\n"),
  );
  assert.ok(
    launches.some((l) => l.includes("work-8")),
    launches.join("\n"),
  );
});

test("a line the engine's failure stopped runs again once a fixed main is installed; a line the owner stopped stays stopped", () => {
  const p = setup();
  ok(p.factory("reconcile"));
  p.commit({ "factory/check.mjs": p.check(1, 1) }, "breaks");
  ok(p.factory("reconcile"));
  assert.match(p.state().line, /^stopped: the engine on main fails its tests/);
  p.commit({ "factory/check.mjs": p.check(0, 2) }, "fixes");
  const fixed = p.factory("reconcile");
  ok(fixed);
  assert.match(fixed.stdout, /reinstalled the engine/);
  assert.equal(p.state().line, "running");

  ok(p.factory("line", "stop", "--detail", "the owner's pause"));
  const stopped = p.state().line;
  assert.match(stopped, /^stopped/);
  assert.doesNotMatch(stopped, /the engine on main/);
  p.commit({ "factory/check.mjs": p.check(0, 3) }, "another engine change");
  const next = p.factory("reconcile");
  ok(next);
  assert.match(next.stdout, /reinstalled the engine/);
  assert.equal(p.state().line, stopped);
});
