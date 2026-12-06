// i298 (issue #298): the local check never holds an item for tests its change doesn't touch. A
// check runs with CI=1 and a time limit; a failing test file is run again alone, once, before it
// counts: one that passes alone is flaky, listed on the history entry, and fails nothing. A
// refusal names each test that failed again by file and name, says when a check named no failing
// test or didn't finish in time, and gives the full output's file.
//
// The unit tests pass their own spawn (the check's words are its last argument); the end-to-end
// ones run real node:test files under the checks' sandbox, through `factory event`.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runningTestFiles, TIMED_OUT } from "./check-timer.mjs";
import {
  checkRefusal,
  failedTests,
  rerunCommand,
  runChecks,
} from "./checks.mjs";
import { newItem } from "./machine.mjs";

const tmp = (name) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)));
const home = "/Users/x/.my-app-factory";
const sandboxed =
  process.platform === "darwin" &&
  spawnSync("sandbox-exec", [
    "-p",
    "(version 1)(allow default)",
    "/usr/bin/true",
  ]).status === 0;
const skip = sandboxed ? false : "sandbox-exec can't run here";

// node:test's TAP for a run where `fails` failed, each in `file` (under the workspace `cwd`).
let cwd = "/w";
const tap = (fails) =>
  [
    "TAP version 13",
    ...fails.flatMap(([file, name], n) => [
      `not ok ${n + 1} - ${name}`,
      "  ---",
      `  location: '${cwd}/${file}:3:1'`,
      "  failureType: 'testCodeFailure'",
      "  ...",
    ]),
    `# fail ${fails.length}`,
  ].join("\n");

// A workspace whose package.json runs node:test on factory/*.test.mjs.
function workspace() {
  const dir = tmp("i298-w");
  cwd = dir;
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({
      scripts: {
        "test:factory":
          'node --import ./factory/test-env.mjs --test "factory/*.test.mjs"',
      },
    }),
  );
  return dir;
}

// A spawn that answers the check's run with `first`, and each run of one file alone with
// `alone[file]` (a status, and output), logging every run and its CI variable.
function spawner(first, alone = {}) {
  const ran = [];
  const spawn = (_c, args, o) => {
    const run = args.at(-1);
    ran.push({ run, ci: o.env.CI });
    const file = Object.keys(alone).find((f) => run.endsWith(`'${f}'`));
    if (file) return alone[file];
    return first;
  };
  return { spawn, ran };
}

const check = { run: "npm run test:factory", fix: null };

test("1, 2. a failing test file is run again alone, once; passing alone, it is flaky and the check passes", () => {
  const cwd = workspace();
  const { spawn, ran } = spawner(
    { status: 1, stdout: tap([["factory/a.test.mjs", "a times out"]]) },
    { "factory/a.test.mjs": { status: 0, stdout: "# fail 0" } },
  );
  const flaky = [];
  const said = [];
  const failed = runChecks([check], {
    cwd,
    home,
    spawn,
    flaky,
    say: (l) => said.push(l),
  });
  assert.equal(failed, null, "the check passes");
  assert.deepEqual(
    ran.map((r) => r.run),
    [
      "npm run test:factory",
      "node --import ./factory/test-env.mjs --test 'factory/a.test.mjs'",
    ],
  );
  assert.ok(
    ran.every((r) => r.ci === (process.env.CI || "1")),
    "both run with CI set (1 unless it already is), so the tests' time limits are CI's",
  );
  assert.deepEqual(
    flaky.map(({ check: c, file, name }) => ({ c, file, name })),
    [{ c: check.run, file: "factory/a.test.mjs", name: "a times out" }],
  );
  assert.ok(said.some((l) => /a\.test\.mjs passes alone: flaky/.test(l)));
});

test("4. a test that fails again alone fails the check, and the refusal names it by file and name", () => {
  const cwd = workspace();
  const { spawn, ran } = spawner(
    {
      status: 1,
      stdout: tap([
        ["factory/a.test.mjs", "a is flaky"],
        ["factory/b.test.mjs", "b is broken"],
      ]),
    },
    {
      "factory/a.test.mjs": { status: 0, stdout: "" },
      "factory/b.test.mjs": {
        status: 1,
        stdout: tap([["factory/b.test.mjs", "b is broken"]]),
      },
    },
  );
  const flaky = [];
  const failed = runChecks([check], {
    cwd,
    home,
    spawn,
    flaky,
    say: () => {},
    logDir: tmp("i298-logs"),
  });
  assert.equal(ran.length, 3, "each failing file ran again once");
  assert.deepEqual(
    failed.failing.map((t) => [t.file, t.name]),
    [["factory/b.test.mjs", "b is broken"]],
  );
  assert.deepEqual(
    flaky.map((t) => t.name),
    ["a is flaky"],
  );
  const refusal = checkRefusal("built", failed);
  assert.match(
    refusal,
    /failing \(again, run alone\):\nfactory\/b\.test\.mjs: b is broken/,
  );
  assert.match(
    refusal,
    /flaky \(passed run alone\):\nfactory\/a\.test\.mjs: a is flaky/,
  );
  assert.match(refusal, /full output: .*\.log/);
  assert.ok(existsSync(failed.outputFile));
  assert.match(readFileSync(failed.outputFile, "utf8"), /b is broken/);
});

test("a failure the runner names no file for, or one it can't run alone, isn't run again", () => {
  const cwd = workspace();
  for (const [run, stdout] of [
    // A TAP line with no location (a hand-written check).
    ["npm run test:factory", "not ok 1 - something\n# fail 1"],
    // A command the engine can't run one file of.
    ["sh check.sh", tap([["factory/a.test.mjs", "a"]])],
    // Fewer tests named than the run says failed.
    [
      "npm run test:factory",
      tap([["factory/a.test.mjs", "a"]]).replace("# fail 1", "# fail 3"),
    ],
  ]) {
    const { spawn, ran } = spawner({ status: 1, stdout });
    const failed = runChecks([{ run }], {
      cwd,
      home,
      spawn,
      say: () => {},
      logDir: tmp("i298-logs"),
    });
    assert.ok(failed, run);
    assert.equal(ran.length, 1, `${run}: not run again`);
  }
});

test("5. a check that exits non-zero naming no failing test says so, and gives the full output's file", () => {
  const { spawn } = spawner({ status: 2, stdout: "", stderr: "Killed\n" });
  const failed = runChecks([check], {
    cwd: workspace(),
    home,
    spawn,
    say: () => {},
    logDir: tmp("i298-logs"),
  });
  const refusal = checkRefusal("built", failed);
  assert.match(refusal, /exit 2, no failing test named/);
  assert.match(refusal, new RegExp(`full output: ${failed.outputFile}`));
  assert.match(readFileSync(failed.outputFile, "utf8"), /Killed/);
});

test("6. a check cut off by its time limit says which check, after how long, and which test files hadn't finished", () => {
  const spawn = (_c, args) => {
    assert.equal(args[1], String(90_000), "the time limit goes to the timer");
    return {
      status: 124,
      stdout: "ok 1 - quick\n",
      stderr: `\n${TIMED_OUT} ${JSON.stringify({ ms: 90_000, unfinished: ["factory/slow.test.mjs"] })}\n`,
    };
  };
  const failed = runChecks([check], {
    cwd: workspace(),
    home,
    spawn,
    say: () => {},
    timeoutMs: 90_000,
    logDir: tmp("i298-logs"),
  });
  assert.deepEqual(failed.timedOut, {
    ms: 90_000,
    unfinished: ["factory/slow.test.mjs"],
  });
  const refusal = checkRefusal("fixed", failed);
  assert.match(refusal, /this one didn't finish \(it timed out after 2 min\)/);
  assert.match(refusal, /run: npm run test:factory/);
  assert.match(
    refusal,
    /test files not finished after 2 min:\nfactory\/slow\.test\.mjs/,
  );
  assert.doesNotMatch(refusal, new RegExp(TIMED_OUT));
});

test("the timer names the test files its processes were still running, relative to the workspace", () => {
  const table = [
    "  10     1 node timer.mjs",
    "  11    10 sandbox-exec -p x /bin/sh -c npm run test:factory",
    "  12    11 node --test factory/*.test.mjs",
    "  13    12 node --import ./factory/test-env.mjs /w/factory/slow.test.mjs",
    "  14    12 node /w/factory/stuck.test.mjs",
    "  20     1 node /w/factory/other.test.mjs",
  ].join("\n");
  assert.deepEqual(runningTestFiles(11, table, "/w"), [
    "factory/slow.test.mjs",
    "factory/stuck.test.mjs",
  ]);
});

test(
  "6. a real check that outlasts its limit is stopped, with its test processes",
  { skip },
  () => {
    const cwd = workspace();
    mkdirSync(join(cwd, "factory"));
    writeFileSync(join(cwd, "factory", "test-env.mjs"), "");
    writeFileSync(
      join(cwd, "factory", "slow.test.mjs"),
      'import { test } from "node:test";\ntest("waits", () => new Promise((r) => setTimeout(r, 60_000)));\n',
    );
    const started = Date.now();
    const failed = runChecks([check], {
      cwd,
      home: tmp("i298-home"),
      say: () => {},
      timeoutMs: 8_000,
      logDir: tmp("i298-logs"),
    });
    assert.ok(Date.now() - started < 45_000, "it doesn't wait for the test");
    assert.equal(failed.timedOut?.ms, 8_000);
    assert.deepEqual(failed.timedOut.unfinished, ["factory/slow.test.mjs"]);
  },
);

test("the failing tests' files, from node:test's spec and TAP reporters and from vitest", () => {
  const spec = [
    "✖ failing tests:",
    "",
    "test at factory/a.test.mjs:3:1",
    "✖ a fails (0.25ms)",
    "  AssertionError",
    "test at factory/a.test.mjs:9:3",
    "✖ inner fails (3ms)",
  ].join("\n");
  assert.deepEqual(
    failedTests(spec).map((t) => [t.file, t.name]),
    [
      ["factory/a.test.mjs", "a fails"],
      ["factory/a.test.mjs", "inner fails"],
    ],
  );
  const suite = [
    "not ok 1 - group",
    "  ---",
    "  location: '/w/factory/a.test.mjs:4:6'",
    "  failureType: 'subtestsFailed'",
  ].join("\n");
  assert.deepEqual(failedTests(suite, "/w"), [], "a suite isn't a test");
  const vitest = [
    " FAIL  tests/a.test.ts > a fails",
    " FAIL  tests/a.test.ts > group > inner fails",
    " FAIL  tests/b.test.ts [ tests/b.test.ts ]",
  ].join("\n");
  assert.deepEqual(
    failedTests(vitest).map((t) => [t.file, t.name, t.key]),
    [
      ["tests/a.test.ts", "a fails", "tests/a.test.ts > a fails"],
      [
        "tests/a.test.ts",
        "group > inner fails",
        "tests/a.test.ts > group > inner fails",
      ],
      ["tests/b.test.ts", "(the file)", "tests/b.test.ts [ tests/b.test.ts ]"],
    ],
  );
});

test("one file alone: node:test's files swapped for it, vitest's filter, nothing for other commands", () => {
  const cwd = workspace();
  writeFileSync(
    join(cwd, "package.json"),
    JSON.stringify({
      scripts: {
        "test:factory":
          'node --import ./factory/test-env.mjs --test --test-concurrency=2 "factory/*.test.mjs"',
        unit: "vitest run",
        both: "vitest run && npm run test:factory",
      },
    }),
  );
  assert.equal(
    rerunCommand("npm run test:factory", "factory/a.test.mjs", { cwd }),
    "node --import ./factory/test-env.mjs --test --test-concurrency=2 'factory/a.test.mjs'",
  );
  assert.equal(
    rerunCommand("npx vitest run", "tests/a.test.ts", { cwd }),
    "npx vitest run 'tests/a.test.ts'",
  );
  assert.equal(
    rerunCommand("npm run unit", "tests/a.test.ts", { cwd }),
    "npm run unit -- 'tests/a.test.ts'",
  );
  assert.equal(rerunCommand("npm run both", "tests/a.test.ts", { cwd }), null);
  assert.equal(rerunCommand("npm run typecheck", "x", { cwd }), null);
  assert.equal(rerunCommand("sh check.sh", "x", { cwd }), null);
});

// ------------------------------------------------------------------------------ end to end
const git = (cwd, ...a) =>
  execFileSync(
    "git",
    ["-c", "user.email=f@example.com", "-c", "user.name=f", ...a],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  ).trim();
const FACTORY = join(import.meta.dirname, "factory.mjs");

// A project whose check is `npm run test:x` (node:test on t/*.test.mjs). t/flaky.test.mjs fails
// on its first run and passes after (a counter outside the checkout); t/broken.test.mjs fails
// when the checkout has a `broken` file.
function project({ brokenOnMain = false } = {}) {
  const base = tmp("i298-p");
  const stateDir = join(base, "state");
  const fake = join(base, "fake");
  for (const d of [
    stateDir,
    fake,
    join(base, "hidden"),
    join(base, "engine", "bin"),
  ])
    mkdirSync(d, { recursive: true });
  writeFileSync(join(base, "engine", "bin", "guard.mjs"), "");
  writeFileSync(
    join(fake, "gh"),
    `#!/bin/sh\nif [ "$1 $2" = "issue create" ]; then echo https://github.com/me/p/issues/901; elif [ "$1 $2" = "issue view" ]; then echo '{"state":"OPEN"}'; else echo '[]'; fi\n`,
    { mode: 0o755 },
  );
  const counter = join(base, "flaky-runs");
  const root = join(base, "repo");
  mkdirSync(join(root, ".factory"), { recursive: true });
  mkdirSync(join(root, "t"));
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "p298",
  repo: "me/p298",
  paths: { state: ${JSON.stringify(stateDir)}, home: ${JSON.stringify(join(base, "hidden"))} },
  commands: { install: "true" },
  checks: { built: [{ run: "npm run test:x" }] },
};
`,
  );
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({
      name: "p298",
      scripts: { "test:x": 'node --test "t/*.test.mjs"' },
    }),
  );
  writeFileSync(
    join(root, "t", "flaky.test.mjs"),
    `import { test } from "node:test";
import { appendFileSync, readFileSync } from "node:fs";
test("flaky under load", () => {
  appendFileSync(${JSON.stringify(counter)}, "x");
  if (readFileSync(${JSON.stringify(counter)}, "utf8").length === 1) throw new Error("timed out");
});
`,
  );
  writeFileSync(
    join(root, "t", "broken.test.mjs"),
    `import { test } from "node:test";
import { existsSync } from "node:fs";
test("broken by the change", () => {
  if (existsSync("broken")) throw new Error("broken");
});
`,
  );
  if (brokenOnMain) writeFileSync(join(root, "broken"), "");
  const origin = join(base, "origin.git");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  git(root, "init", "-q", "-b", "main");
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "start");
  git(root, "remote", "add", "origin", origin);
  git(root, "push", "-q", "origin", "main");
  const stateFile = join(stateDir, "state.json");
  const item = (id, { station = "build", broken = false } = {}) => {
    const work = join(base, `work-${id}`);
    git(base, "clone", "-q", origin, work);
    git(work, "checkout", "-q", "-b", `factory/${id}`);
    writeFileSync(join(work, "change.txt"), id);
    if (broken) writeFileSync(join(work, "broken"), "");
    git(work, "add", ".");
    git(work, "commit", "-q", "-m", `${id}: the build`);
    writeFileSync(
      stateFile,
      JSON.stringify({
        version: 1,
        items: {
          [id]: {
            ...newItem({
              id,
              kind: "factory",
              title: id,
              source: { issue: 1 },
            }),
            station,
            branch: `factory/${id}`,
            worktree: work,
            ...(station === "ci-fix" ? { ciFixes: 1 } : {}),
          },
        },
        ranking: [],
        line: "running",
        parallel: 1,
      }),
    );
    return work;
  };
  const env = { ...process.env };
  for (const k of Object.keys(env))
    if (k.startsWith("FACTORY_") || k.startsWith("npm_") || k === "CI")
      delete env[k];
  env.FACTORY_ENGINE_HOME = join(base, "engine");
  env.FACTORY_NO_RETRO = "1";
  env.PATH = `${fake}:${env.PATH}`;
  const factory = (cwd, ...args) => {
    const r = spawnSync(
      process.execPath,
      [FACTORY, ...args, "--no-launch", "--project", root],
      { cwd, env, encoding: "utf8" },
    );
    return {
      status: r.status,
      out: `${r.stdout}\n${r.stderr}`,
      stderr: r.stderr,
    };
  };
  const state = (id) => JSON.parse(readFileSync(stateFile, "utf8")).items[id];
  const runs = () =>
    existsSync(counter) ? readFileSync(counter, "utf8").length : 0;
  return { item, factory, state, runs, base };
}

test(
  "1, 2. end to end: built with a flaky test is accepted, and the history entry lists it under flaky:",
  { skip },
  () => {
    const p = project();
    const work = p.item("i1");
    const r = p.factory(work, "event", "i1", "built");
    assert.equal(r.status, 0, r.out);
    assert.equal(
      p.runs(),
      2,
      "the flaky file ran twice: with the rest, then alone",
    );
    const i = p.state("i1");
    assert.equal(i.station, "verify");
    assert.ok(!i.waiting, "no hold");
    const entry = i.history.at(-1);
    assert.equal(entry.event, "built");
    assert.deepEqual(entry.flaky, [
      {
        check: "npm run test:x",
        file: "t/flaky.test.mjs",
        name: "flaky under load",
      },
    ]);
    const status = p.factory(p.base, "status", "i1");
    assert.match(
      status.out,
      /flaky:\n\s+t\/flaky\.test\.mjs: flaky under load/,
    );
  },
);

test(
  "4, 7. end to end: fixed with a test that fails again alone and passes on main is refused, naming it",
  { skip },
  () => {
    const p = project();
    const work = p.item("i7", { station: "ci-fix", broken: true });
    const before = p.state("i7");
    const r = p.factory(work, "event", "i7", "fixed");
    assert.notEqual(r.status, 0, r.out);
    assert.match(r.stderr, /fixed needs the project's checks to pass/);
    assert.match(r.stderr, /t\/broken\.test\.mjs: broken by the change/);
    assert.match(
      r.stderr,
      /flaky \(passed run alone\):\nt\/flaky\.test\.mjs: flaky under load/,
    );
    assert.match(r.stderr, /full output: /);
    assert.deepEqual(p.state("i7"), before, "nothing is saved");
  },
);

test(
  "3. end to end: a test failing again alone and on main too is accepted, listed as also failing on main",
  { skip },
  () => {
    const p = project({ brokenOnMain: true });
    const work = p.item("i3");
    const r = p.factory(work, "event", "i3", "built");
    assert.equal(r.status, 0, r.out);
    const i = p.state("i3");
    assert.equal(i.station, "verify");
    assert.ok(!i.waiting, "no hold of class factory");
    const [m] = i.history.at(-1).alsoOnMain;
    assert.deepEqual(m.tests, ["broken by the change"]);
    assert.match(m.sha, /^[0-9a-f]{40}$/);
  },
);
