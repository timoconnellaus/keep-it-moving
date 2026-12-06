// Issue #301: contract-ok proves the hidden scenarios on main before the builder starts
// (prove.mjs). Each scenario must lint, typecheck, and fail on main on its behaviour, not in its
// set-up, with at least one test run; one marked "guards-existing" may pass there.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  buildsYet,
  judgeRun,
  proofRefusal,
  proofRuns,
  readRun,
} from "./prove.mjs";
import { itemAt } from "./test-helpers.mjs";

const TO = "tests/factory-i1.test.js";
const OTHER = "tests/factory-i1-more.test.js";
const passing = `import { test } from "node:test";\n\ntest("the agreed example", () => {});\n`;
const failing = `import assert from "node:assert/strict";\nimport { test } from "node:test";\n\ntest("the agreed example", () => {\n  assert.equal(1, 2);\n});\n`;

const contractOk = (p, cwd = p.work, ...more) =>
  p.run(
    cwd,
    "event",
    p.id,
    "contract-ok",
    "--kind",
    "routine",
    "--size",
    "normal",
    "--no-launch",
    ...more,
  );

// The item at the contract, with the proof on, its scenarios `files`.
const atContract = (files, opts = {}) =>
  itemAt("contract", { proof: true, files, ...opts });

const setManifest = (p, entries, commands) =>
  writeFileSync(
    join(p.hidden, "manifest.json"),
    `${JSON.stringify(
      {
        files: entries.map((e) =>
          typeof e === "string"
            ? { from: e.split("/").at(-1), to: e }
            : { from: e.to.split("/").at(-1), ...e },
        ),
        commands: commands ?? [
          `node --test ${entries.map((e) => e.to ?? e).join(" ")}`,
        ],
      },
      null,
      2,
    )}\n`,
  );

test("example 1: a scenario that passes on main is refused, naming it, and the item stays at the contract", () => {
  const p = atContract({ [TO]: passing });
  const r = contractOk(p);
  assert.notEqual(r.status, 0, r.stdout);
  assert.match(r.stderr, /aren't proven on main/);
  assert.match(r.stderr, /passes on main already: tests\/factory-i1\.test\.js/);
  assert.match(r.stderr, /"guards-existing": true/);
  assert.equal(p.state().station, "contract");
});

test("example 1: a scenario that fails on main on its assertion is accepted, and the history says it was proved", () => {
  const p = atContract({ [TO]: failing });
  const r = contractOk(p);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /proving i1's scenarios on main/);
  const i = p.state();
  assert.equal(i.station, "build");
  const last = i.history.at(-1);
  assert.equal(last.event, "contract-ok");
  assert.match(last.proved, /^[0-9a-f]{12}$/);
});

test("example 2: a scenario marked guards-existing may pass on main", () => {
  const p = atContract({ [TO]: passing });
  setManifest(p, [{ to: TO, "guards-existing": true }]);
  const r = contractOk(p);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(p.state().station, "build");
});

test("each file named by one command is judged on its own: only the passing one is refused", () => {
  const p = atContract({ [TO]: failing, [OTHER]: passing });
  const r = contractOk(p);
  assert.notEqual(r.status, 0);
  assert.match(
    r.stderr,
    /passes on main already: tests\/factory-i1-more\.test\.js/,
  );
  assert.doesNotMatch(
    r.stderr,
    /passes on main already: tests\/factory-i1\.test\.js/,
  );
});

test("example 3: a scenario that fails in its set-up (a hook) is refused as a set-up failure", () => {
  const p = atContract({
    [TO]: `import { before, describe, test } from "node:test";\n\ndescribe("the agreed examples", () => {\n  before(() => {\n    throw new Error("no fixture");\n  });\n  test("the agreed example", () => {});\n});\n`,
  });
  const r = contractOk(p);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /fails in set-up, not on the behaviour/);
  assert.equal(p.state().station, "contract");
});

test("example 3: an import of a module main hasn't and the interface doesn't name is a set-up failure", () => {
  const p = atContract({
    [TO]: `import { test } from "node:test";\nimport { data } from "../fixtures/data.js";\n\ntest("the agreed example", () => {\n  if (!data) throw new Error("x");\n});\n`,
  });
  const r = contractOk(p);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /fails in set-up, not on the behaviour/);
});

test("an import of the module the interface says the build adds is the build's to make, and passes", () => {
  // itemAt's interface.md names `app.run(input)`.
  const p = atContract({
    [TO]: `import { test } from "node:test";\nimport { run } from "../app/run.js";\n\ntest("the agreed example", () => {\n  run();\n});\n`,
  });
  const r = contractOk(p);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(p.state().station, "build");
});

test("example 4: a scenario file where no test runs is refused with 0 tests ran", () => {
  const p = atContract({
    [TO]: `import { test } from "node:test";\n\ntest.skip("the agreed example", () => {});\n`,
  });
  const r = contractOk(p);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /0 tests ran in tests\/factory-i1\.test\.js/);
});

test("a lint failing on a scenario file refuses it, with every other problem; one failing only on main's own files doesn't", () => {
  const own = atContract(
    { [TO]: passing },
    {
      config: `commands: { lint: "echo 'tests/factory-i1.test.js:3:1 unused import' && exit 1" },`,
    },
  );
  const r = contractOk(own);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /the lint fails on the scenarios/);
  assert.match(r.stderr, /factory-i1\.test\.js:3:1 unused import/);
  assert.match(r.stderr, /passes on main already/, "every problem at once");

  const mains = atContract(
    { [TO]: failing },
    { config: `commands: { lint: "echo 'src/old.js:1:1 bad' && exit 1" },` },
  );
  const ok = contractOk(mains);
  assert.equal(ok.status, 0, ok.stderr);
});

test("a typecheck error in a scenario refuses it; one saying only that a name the interface adds is missing doesn't", () => {
  const bad = atContract(
    { [TO]: failing },
    {
      config: `commands: { typecheck: "echo 'tests/factory-i1.test.js(3,7): error TS2322: Type string is not assignable to type number.' && exit 2" },`,
    },
  );
  const r = contractOk(bad);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /the typecheck fails on the scenarios/);
  assert.match(r.stderr, /TS2322/);

  const yet = atContract(
    { [TO]: failing },
    {
      config: `commands: { typecheck: "echo \\"tests/factory-i1.test.js(2,10): error TS2305: Module '../app' has no exported member 'run'.\\" && exit 2" },`,
    },
  );
  const ok = contractOk(yet);
  assert.equal(ok.status, 0, ok.stderr);
});

test("--skip-proof is the coordinator's: refused from the workspace, taken from outside and kept in the history", () => {
  const p = atContract({ [TO]: passing });
  const inside = contractOk(p, p.work, "--skip-proof");
  assert.notEqual(inside.status, 0);
  assert.match(inside.stderr, /--skip-proof may be sent only from outside/);
  const outside = contractOk(p, p.dir, "--skip-proof");
  assert.equal(outside.status, 0, outside.stderr);
  assert.equal(p.state().station, "build");
  assert.equal(p.state().history.at(-1).skipProof, true);
});

test("example 7: after scenarios-wrong, the contract's contract-ok is proved again", () => {
  const p = itemAt("verify", { proof: true });
  const wrong = p.run(
    p.work,
    "event",
    p.id,
    "scenarios-wrong",
    "--detail",
    "scenario 1 asserts nothing the examples agreed",
    "--no-launch",
  );
  assert.equal(wrong.status, 0, wrong.stderr);
  assert.equal(p.state().station, "contract");
  // The default scenario passes on main: proved again, it is refused.
  const r = contractOk(p);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /passes on main already/);
  p.writeScenario(TO, failing);
  const ok = contractOk(p);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(p.state().station, "verify");
});

test("the proof leaves no worktree behind and keeps the scenarios out of main's checkout", () => {
  const p = atContract({ [TO]: failing });
  contractOk(p);
  const list = execGit(p.root, "worktree", "list");
  assert.doesNotMatch(list, /-proof/);
  assert.throws(() => readFileSync(join(p.root, TO)));
});

const execGit = (cwd, ...a) =>
  execFileSync("git", a, { cwd, encoding: "utf8" });

// The parts, without a project.

test("readRun reads node:test's TAP and spec counts", () => {
  assert.equal(readRun("# tests 2\n# pass 1\n# fail 1\n").ran, 2);
  assert.equal(readRun("ℹ tests 0\nℹ pass 0\nℹ fail 0\n").ran, 0);
});

test("readRun reads vitest's counts, its failed suites and its missing files", () => {
  const out = readRun(
    " FAIL  tests/factory-i1.test.ts [ tests/factory-i1.test.ts ]\nError: Failed to load url ../src/new-thing (resolved id: ../src/new-thing)\n\n Failed Suites 1 \n\n Test Files  1 failed (1)\n      Tests  no tests\n",
  );
  assert.equal(out.ran, 0);
  assert.deepEqual(out.setUp, ["tests/factory-i1.test.ts"]);
  assert.deepEqual(out.missing, ["../src/new-thing"]);
  assert.equal(readRun("      Tests  1 failed | 2 passed (3)\n").ran, 3);
  assert.equal(
    readRun("No test files found, exiting with code 1\n").noFiles,
    true,
  );
});

test("readRun reads Playwright's counts and its failed hooks", () => {
  const out = readRun(
    '  1) [chromium] › e2e/factory-i1.spec.ts:3:1 › "beforeAll" hook for "books"\n\n  1 failed\n  2 passed (4.1s)\n',
  );
  assert.equal(out.ran, 3);
  assert.equal(out.setUp.length, 1);
});

test("judgeRun: an assertion failure on main is what's wanted", () => {
  assert.equal(
    judgeRun({
      command: `node --test ${TO}`,
      files: [TO],
      exit: 1,
      output:
        "not ok 1 - the agreed example\n  failureType: 'testCodeFailure'\n# tests 1\n# pass 0\n# fail 1\n",
      guards: new Set(),
      iface: "",
    }),
    null,
  );
});

test("proofRuns runs a command naming several scenario files once per file", () => {
  const runs = proofRuns({
    files: [
      { from: "a", to: TO },
      { from: "b", to: OTHER },
    ],
    commands: [`npx vitest run ${TO} ${OTHER} --reporter dot`, "npm run e2e"],
  });
  assert.deepEqual(runs, [
    { command: `npx vitest run ${TO} --reporter dot`, files: [TO] },
    { command: `npx vitest run ${OTHER} --reporter dot`, files: [OTHER] },
    { command: "npm run e2e", files: [] },
  ]);
});

test("buildsYet excuses only a missing name the interface gives", () => {
  const iface = "- `bookJob(input)` in `src/jobs/book.ts`";
  assert.equal(
    buildsYet(
      "tests/factory-i1.test.ts(1,10): error TS2305: Module '\"../src/jobs\"' has no exported member 'bookJob'.",
      iface,
    ),
    true,
  );
  assert.equal(
    buildsYet(
      "tests/factory-i1.test.ts(1,20): error TS2307: Cannot find module '../src/jobs/book' or its corresponding type declarations.",
      iface,
    ),
    true,
  );
  assert.equal(
    buildsYet(
      "tests/factory-i1.test.ts(1,10): error TS2305: Module '\"../src/jobs\"' has no exported member 'cancelJob'.",
      iface,
    ),
    false,
  );
  assert.equal(
    buildsYet(
      "tests/factory-i1.test.ts(3,7): error TS2322: Type 'string' is not assignable to type 'number'.",
      iface,
    ),
    false,
  );
});

test("the refusal names main's commit and lists every problem", () => {
  const text = proofRefusal("0123456789abcdef", ["one\nmore", "two"]);
  assert.match(
    text,
    /^not yet: the scenarios aren't proven on main \(0123456789ab\)/,
  );
  assert.match(text, /- one\n {2}more\n\n- two$/);
});
