import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { failureReport, runScenarios } from "./scenarios.mjs";
import { useProject } from "./store.mjs";

const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

// A project with an origin, one commit, and a hidden home to hold an item's scenarios.
function project() {
  const root = mkdtempSync(join(tmpdir(), "factory-scenarios-"));
  const origin = join(root, "origin");
  mkdirSync(origin);
  git(origin, "init", "-q", "-b", "main");
  git(origin, "config", "user.email", "test@example.com");
  git(origin, "config", "user.name", "test");
  writeFileSync(join(origin, "README.md"), "hello\n");
  git(origin, "add", ".");
  git(origin, "commit", "-q", "-m", "first");
  const repo = join(root, "repo");
  git(root, "clone", "-q", origin, repo);
  const sha = git(repo, "rev-parse", "HEAD");
  const home = join(root, "home");
  useProject({ home, state: join(root, "state") });
  return { root, repo, sha, home };
}

// An item whose scenarios fail `n` tests, each with its own name and message, and pass one.
function failing(home, id, n) {
  const dir = join(home, "scenarios", id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "many.test.mjs"),
    [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      `for (let i = 1; i <= ${n}; i++)`,
      "  test(`example ${i} holds`, () => assert.equal(i, 0, `example ${i} was broken`));",
      'test("the passing one", () => {});',
    ].join("\n"),
  );
  writeFileSync(
    join(dir, "manifest.json"),
    JSON.stringify({
      files: [{ from: "many.test.mjs", to: "checks/many.test.mjs" }],
      // Unset, or this test's own runner would take over the child's report.
      commands: ["env -u NODE_TEST_CONTEXT node --test checks/many.test.mjs"],
    }),
  );
}

describe("a scenario run's failing output", () => {
  let p;
  const engine = process.env.FACTORY_ENGINE_HOME;
  before(() => {
    p = project();
    process.env.FACTORY_ENGINE_HOME = join(p.root, "engine");
  });
  after(() => {
    if (engine === undefined) delete process.env.FACTORY_ENGINE_HOME;
    else process.env.FACTORY_ENGINE_HOME = engine;
  });

  test("names every failing test and its message, however many fail", () => {
    failing(p.home, "i1", 12);
    const r = runScenarios({ id: "i1", sha: p.sha, repoRoot: p.repo });
    assert.equal(r.passed, false);
    const report = failureReport(r.failure);
    for (let i = 1; i <= 12; i++) {
      assert.match(report, new RegExp(`example ${i} holds`));
      assert.match(report, new RegExp(`example ${i} was broken`));
    }
    assert.match(
      report,
      /^The step that failed: env -u NODE_TEST_CONTEXT node --test checks\/many\.test\.mjs \(exit 1\)/,
    );
    // Node's own frames are noise; the scenario's frame stays.
    assert.doesNotMatch(report, /node:internal/);
    assert.match(report, /many\.test\.mjs:\d+/);
    // The whole run is still logged, in the home.
    assert.match(readFileSync(r.log, "utf8"), /example 1 was broken/);
  });

  test("names the setup when it is the step that failed", () => {
    failing(p.home, "i2", 1);
    const r = runScenarios({
      id: "i2",
      sha: p.sha,
      repoRoot: p.repo,
      setup: "echo cannot install >&2; exit 3",
    });
    assert.equal(r.passed, false);
    const report = failureReport(r.failure);
    assert.match(report, /step that failed: echo cannot install .*\(exit 3\)/);
    assert.match(report, /cannot install/);
    // The commands after a failed setup never ran.
    assert.doesNotMatch(report, /example 1/);
  });

  test("a passing run has no failure to report", () => {
    const dir = join(p.home, "scenarios", "i3");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "ok.txt"), "ok\n");
    writeFileSync(
      join(dir, "manifest.json"),
      JSON.stringify({
        files: [{ from: "ok.txt", to: "ok.txt" }],
        commands: ["cat ok.txt"],
      }),
    );
    const r = runScenarios({ id: "i3", sha: p.sha, repoRoot: p.repo });
    assert.equal(r.passed, true);
    assert.equal(r.failure, null);
    assert.equal(failureReport(r.failure), "");
  });
});

describe("failureReport", () => {
  test("keeps every line but Node's own stack frames", () => {
    const report = failureReport({
      command: "npx vitest run",
      exit: 1,
      output: [
        "FAIL tests/a.test.ts > one",
        "AssertionError: expected 1 to be 2",
        "    at tests/a.test.ts:4:7",
        "    at Test.run (node:internal/test_runner/test:1109:25)",
        "    at node:internal/process/task_queues:105:5",
        "    at async Suite.run (node:internal/test_runner/test:1524:7) {",
        "  code: 'ERR_ASSERTION'",
        "}",
        "FAIL tests/a.test.ts > two",
        "",
      ].join("\n"),
    });
    assert.equal(
      report,
      [
        "The step that failed: npx vitest run (exit 1)",
        "Its whole output:",
        "",
        "FAIL tests/a.test.ts > one",
        "AssertionError: expected 1 to be 2",
        "    at tests/a.test.ts:4:7",
        "    {",
        "  code: 'ERR_ASSERTION'",
        "}",
        "FAIL tests/a.test.ts > two",
      ].join("\n"),
    );
  });

  test("tells Node's frames, with or without their `at`, from lines that mention node:", () => {
    const kept = [
      " FAIL  a.test.ts > reads a file (node:fs)",
      "Error: Cannot find module (node:fs)",
      "node:internal/modules/cjs/loader:1228",
      "  throw err;",
    ];
    const dropped = [
      "Test.run (node:internal/test_runner/test:1109:25)",
      "    Test.run (node:internal/test_runner/test:1109:25)",
      "    async Suite.run (node:internal/test_runner/test:1524:7)",
      "    node:internal/process/task_queues:105:5",
      "    at Module._load (node:internal/modules/cjs/loader:1051:27)",
      "    at node:internal/main/run_main_module:28:49",
    ];
    const report = failureReport({
      command: "npm test",
      exit: 1,
      output: [...kept, ...dropped].join("\n"),
    });
    assert.equal(
      report,
      [
        "The step that failed: npm test (exit 1)",
        "Its whole output:",
        "",
        ...kept,
      ].join("\n"),
    );
  });

  test("says so when the step printed nothing", () => {
    assert.match(
      failureReport({ command: "false", exit: 1, output: "" }),
      /\(it printed nothing\)$/,
    );
  });
});
