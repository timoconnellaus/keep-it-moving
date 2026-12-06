// i268 (issue #268): an engine install reruns failing tests once before refusing main's engine.
// When main's CI can't say and the engine's tests run here, each failing test file is run again
// alone, once. Passing alone, main's engine is installed and the change log gets a flaky note:
// an "engine" change naming the commit tested and each test that failed first, as
// "<file>: <name>". Failing again, the engine is refused and the line stops naming the test.
//
// Each test makes a throwaway project whose main has a copy of this engine in factory/, pushed to
// a bare origin, installs this checkout's engine into a temporary engine home, and has a stub gh
// that fails (so the check runs the tests here). The project's test:factory runs
// checks/*.test.mjs with node --test.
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

const FACTORY = join(import.meta.dirname, "factory.mjs");
const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
const short = (sha) => sha.slice(0, 7);
const out = (r) => `${r.stdout}\n${r.stderr}`;
const ok = (r) => assert.equal(r.status, 0, out(r));

function setup() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "i268-")));
  const origin = join(base, "origin.git");
  const root = join(base, "repo");
  git(base, "init", "-q", "--bare", "-b", "main", origin);
  git(base, "clone", "-q", origin, root);
  git(root, "checkout", "-q", "-b", "main");
  git(root, "config", "user.email", "t@example.com");
  git(root, "config", "user.name", "T");
  mkdirSync(join(root, ".factory"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "i268",
  repo: "me/i268",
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
    { recursive: true },
  );
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({
      name: "i268",
      private: true,
      scripts: { "test:factory": 'node --test "checks/*.test.mjs"' },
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
  const first = commit(
    {
      "factory/marker.mjs": "export const n = 0;\n",
      "checks/ok.test.mjs": passing("always passes"),
    },
    "first",
  );
  const bin = join(base, "bin");
  mkdirSync(bin);
  // gh fails every run query, so the engine check runs the tests here.
  writeFileSync(
    join(bin, "gh"),
    `#!${process.execPath}
const a = process.argv.slice(2);
if (a[0] === "run") {
  console.error("HTTP 502: gh is down");
  process.exit(1);
}
if (a[0] === "api" && a[1] === "graphql") console.log(JSON.stringify({ data: { repository: { issues: { nodes: [] }, issue: { number: 1, title: "", blockedBy: { nodes: [] } } } } }));
else if (a[0] === "issue" && a[1] === "create") console.log("https://github.com/me/i268/issues/77");
else if (a[0] === "issue" && a[1] === "view") console.log(JSON.stringify({ state: "OPEN", labels: [{ name: "factory" }] }));
else console.log("[]");
`,
  );
  chmodSync(join(bin, "gh"), 0o755);
  writeFileSync(join(bin, "orca"), `#!/bin/sh\necho '{}'\n`);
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
  const run = (script, args) =>
    spawnSync(process.execPath, [script, ...args, "--project", root], {
      cwd: base,
      env,
      encoding: "utf8",
    });
  ok(run(FACTORY, ["install", "--no-agent"]));
  const engineHome = join(base, "engine");
  const factory = (...args) =>
    run(join(engineHome, "bin", "factory.mjs"), args);
  const changes = () => {
    const f = join(engineHome, "changes.json");
    return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")).changes : [];
  };
  return {
    base,
    root,
    first,
    commit,
    factory,
    changes,
    state: () => JSON.parse(readFileSync(stateFile, "utf8")),
    record: () =>
      JSON.parse(readFileSync(join(engineHome, "engine.json"), "utf8")),
    runs: (name) => {
      const f = join(base, `runs-${name}`);
      return existsSync(f) ? readFileSync(f, "utf8").length : 0;
    },
  };
}

// A test file that counts its runs in <base>/runs-<name> and passes.
function passing(name, base = null) {
  const count = base
    ? `appendFileSync(${JSON.stringify(join(base, `runs-${name}`))}, "x");`
    : "";
  return `import { test } from "node:test";
import { appendFileSync } from "node:fs";
test(${JSON.stringify(name)}, () => {
  ${count}
});
`;
}

// A test file that counts its runs in <base>/runs-<counter> and fails on the runs named in
// `failOn` (1 is the first run). `onFirst` is code run on the first run, before it fails.
function counted(base, counter, name, failOn, onFirst = "") {
  const f = JSON.stringify(join(base, `runs-${counter}`));
  return `import { test } from "node:test";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
test(${JSON.stringify(name)}, () => {
  appendFileSync(${f}, "x");
  const n = readFileSync(${f}, "utf8").length;
  if (n === 1) {
    ${onFirst}
  }
  if (${JSON.stringify(failOn)}.includes(n)) throw new Error("timed out under load");
});
`;
}

const flakyNotes = (p) =>
  p.changes().filter((c) => c.kind === "engine" && /flaky/i.test(c.text));

test("1. a test that fails under load and passes alone: main's engine is installed and the change log notes it as flaky", () => {
  const p = setup();
  const main = p.commit(
    {
      "factory/marker.mjs": "export const n = 1;\n",
      "checks/flaky.test.mjs": counted(
        p.base,
        "flaky",
        "flaky under load",
        [1],
      ),
    },
    "a flaky test",
  );
  const r = p.factory("reconcile");
  ok(r);
  assert.equal(p.runs("flaky"), 2, `run with the rest, then alone\n${out(r)}`);
  assert.equal(p.record().commit, main, "main's engine is installed");
  assert.equal(p.state().line, "running");
  const notes = flakyNotes(p);
  assert.equal(notes.length, 1, JSON.stringify(p.changes(), null, 2));
  assert.ok(
    notes[0].text.includes("checks/flaky.test.mjs: flaky under load"),
    notes[0].text,
  );
  assert.ok(notes[0].text.includes(short(main)), notes[0].text);
  // factory changes shows it.
  const c = p.factory("changes");
  ok(c);
  assert.match(c.stdout, /flaky/i);
  assert.match(c.stdout, /checks\/flaky\.test\.mjs: flaky under load/);
});

test("2. a test that fails both times: the engine is not installed and the line stops, naming the test", () => {
  const p = setup();
  const before = p.record();
  const main = p.commit(
    {
      "factory/marker.mjs": "export const n = 1;\n",
      "checks/broken.test.mjs": counted(
        p.base,
        "broken",
        "really broken",
        [1, 2],
      ),
    },
    "a broken test",
  );
  ok(p.factory("reconcile"));
  assert.equal(p.runs("broken"), 2, "run with the rest, then alone");
  assert.deepEqual(p.record(), before, "the installed engine stays");
  const line = p.state().line;
  assert.match(line, /^stopped: the engine on main fails its tests/);
  assert.ok(line.includes(short(main)), line);
  assert.ok(
    line.includes("checks/broken.test.mjs: really broken"),
    `names the test: ${line}`,
  );
  assert.equal(p.state().engineMain.failed, true);
});

test("3. all tests pass the first time: nothing is run again and no flaky note is logged", () => {
  const p = setup();
  const main = p.commit(
    {
      "factory/marker.mjs": "export const n = 1;\n",
      "checks/fine.test.mjs": passing("fine", p.base),
    },
    "passing tests",
  );
  const r = p.factory("reconcile");
  ok(r);
  assert.equal(p.runs("fine"), 1, "run once");
  assert.doesNotMatch(r.stdout, /running it again alone/);
  assert.equal(p.record().commit, main, "main's engine is installed");
  assert.equal(p.state().line, "running");
  assert.deepEqual(flakyNotes(p), []);
});

test("4. three test files fail and one fails again alone: the engine is refused, naming that one", () => {
  const p = setup();
  const before = p.record();
  p.commit(
    {
      "factory/marker.mjs": "export const n = 1;\n",
      "checks/a.test.mjs": counted(p.base, "a", "a under load", [1]),
      "checks/b.test.mjs": counted(p.base, "b", "b under load", [1]),
      "checks/c.test.mjs": counted(p.base, "c", "c is broken", [1, 2]),
    },
    "three failing tests",
  );
  ok(p.factory("reconcile"));
  assert.equal(p.runs("a"), 2);
  assert.equal(p.runs("b"), 2);
  assert.equal(p.runs("c"), 2);
  assert.deepEqual(p.record(), before, "the installed engine stays");
  const line = p.state().line;
  assert.match(line, /^stopped: the engine on main fails its tests/);
  assert.ok(line.includes("checks/c.test.mjs: c is broken"), line);
  assert.deepEqual(flakyNotes(p), [], "a refused engine logs no flaky note");
});

test("5. a test flaky on the last two installs: factory changes shows both flaky notes with its name", () => {
  const p = setup();
  const one = p.commit(
    {
      "factory/marker.mjs": "export const n = 1;\n",
      "checks/flaky.test.mjs": counted(p.base, "one", "flaky under load", [1]),
    },
    "flaky once",
  );
  ok(p.factory("reconcile"));
  assert.equal(p.record().commit, one);
  const two = p.commit(
    {
      "factory/marker.mjs": "export const n = 2;\n",
      "checks/flaky.test.mjs": counted(p.base, "two", "flaky under load", [1]),
    },
    "flaky again",
  );
  ok(p.factory("reconcile"));
  assert.equal(p.record().commit, two);
  const notes = flakyNotes(p);
  assert.equal(notes.length, 2, JSON.stringify(p.changes(), null, 2));
  assert.ok(notes[0].text.includes(short(one)), notes[0].text);
  assert.ok(notes[1].text.includes(short(two)), notes[1].text);
  const c = p.factory("changes");
  ok(c);
  const lines = c.stdout
    .split("\n")
    .filter((l) => l.includes("checks/flaky.test.mjs: flaky under load"));
  assert.equal(lines.length, 2, c.stdout);
  assert.ok(lines[0].includes(short(one)), lines[0]);
  assert.ok(lines[1].includes(short(two)), lines[1]);
});

test("6. main moves on during the rerun: the engine of the commit tested is installed, and its flaky note names that commit", () => {
  const p = setup();
  // On its first run the flaky test pushes a newer engine to main, then fails.
  const marker = join(p.root, "factory", "marker.mjs");
  const tested = p.commit(
    {
      "factory/marker.mjs": "export const n = 1;\n",
      "checks/flaky.test.mjs": counted(
        p.base,
        "flaky",
        "flaky under load",
        [1],
        `writeFileSync(${JSON.stringify(marker)}, "export const n = 9;\\n");
    execFileSync("git", ["-C", ${JSON.stringify(p.root)}, "commit", "-q", "-am", "newer"], { stdio: "ignore" });
    execFileSync("git", ["-C", ${JSON.stringify(p.root)}, "push", "-q", "origin", "main"], { stdio: "ignore" });`,
      ),
    },
    "a flaky test",
  );
  const r = p.factory("reconcile");
  ok(r);
  assert.equal(p.runs("flaky"), 2, out(r));
  const newer = git(p.root, "rev-parse", "HEAD");
  assert.notEqual(newer, tested, "main moved on during the check");
  assert.equal(
    git(p.root, "ls-remote", "origin", "main").split(/\s/)[0],
    newer,
  );
  assert.equal(p.record().commit, tested, "the commit tested is installed");
  assert.equal(p.state().engineMain.commit, tested);
  const notes = flakyNotes(p);
  assert.equal(notes.length, 1, JSON.stringify(p.changes(), null, 2));
  assert.ok(notes[0].text.includes(short(tested)), notes[0].text);
  assert.ok(
    notes[0].text.includes("checks/flaky.test.mjs: flaky under load"),
    notes[0].text,
  );
});
