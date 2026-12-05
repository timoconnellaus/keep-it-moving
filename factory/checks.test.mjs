import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { profile } from "./browser.mjs";
import {
  changedFiles,
  checkCommand,
  checkRefusal,
  runChecks,
} from "./checks.mjs";

const home = "/Users/x/.my-app-factory";

test("a check runs through the shell, in the sandbox that hides the factory's home", () => {
  assert.deepEqual(checkCommand("npm run api -- --check", { home }), {
    command: "sandbox-exec",
    args: ["-p", profile(home), "/bin/sh", "-c", "npm run api -- --check"],
  });
});

test("checks run in order in the workspace and stop at the first failure", () => {
  const ran = [];
  const spawn = (command, args, o) => {
    ran.push({ run: args.at(-1), cwd: o.cwd });
    return args.at(-1) === "two"
      ? { status: 2, stdout: "out of date\n", stderr: "2 failed\n" }
      : { status: 0, stdout: "", stderr: "" };
  };
  const checks = [
    { run: "one", fix: null },
    { run: "two", fix: "regen" },
    { run: "three", fix: null },
  ];
  const failed = runChecks(checks, { cwd: "/w", home, spawn });
  assert.deepEqual(
    ran.map((r) => r.run),
    ["one", "two"],
  );
  assert.ok(ran.every((r) => r.cwd === "/w"));
  assert.equal(failed.check.run, "two");
  assert.equal(failed.status, 2);
  assert.match(failed.output, /out of date/);
  assert.match(failed.output, /2 failed/);
});

test("all passing, or none, is no failure", () => {
  const spawn = () => ({ status: 0 });
  assert.equal(runChecks([{ run: "a" }], { cwd: "/w", home, spawn }), null);
  assert.equal(runChecks([], { cwd: "/w", home, spawn }), null);
});

test("a check that can't start is a failure, not a pass", () => {
  const spawn = () => ({ status: null, error: new Error("spawn ENOENT") });
  const failed = runChecks([{ run: "a" }], { cwd: "/nowhere", home, spawn });
  assert.equal(failed.status, null);
  assert.match(checkRefusal("built", failed), /couldn't start/);
  assert.match(checkRefusal("built", failed), /ENOENT/);
});

test("the refusal names the run, the fix and the output", () => {
  const r = checkRefusal("fixed", {
    check: { run: "vitest run api.test.ts", fix: "npm run api" },
    status: 1,
    output: "FAIL api.test.ts\n",
  });
  assert.match(r, /run: vitest run api\.test\.ts/);
  assert.match(r, /fix: npm run api/);
  assert.match(r, /send fixed again/);
  assert.match(r, /FAIL api\.test\.ts/);
  const long = checkRefusal("built", {
    check: { run: "x", fix: null },
    status: 1,
    output: Array.from({ length: 200 }, (_, n) => `line ${n}`).join("\n"),
  });
  assert.match(long, /line 199/);
  assert.doesNotMatch(long, /line 100\n/);
});

// Issue #218: a check with `paths` runs only when the branch changes a file they match.
const engineTests = { run: "npm run test:factory", paths: /^factory\// };
const vitest = { run: "npx vitest run", paths: /^(src|tests)\// };
const lint = { run: "npm run lint" };
const ranWith = (changed) => {
  const ran = [];
  const said = [];
  const failed = runChecks([lint, engineTests, vitest], {
    cwd: "/w",
    home,
    changed,
    say: (line) => said.push(line),
    spawn: (_c, args) => {
      ran.push(args.at(-1));
      return { status: 0 };
    },
  });
  assert.equal(failed, null);
  return { ran, said };
};

test("a check with paths is skipped, saying why, when the branch changes none of them; one with no paths always runs", () => {
  const { ran, said } = ranWith(["factory/checks.mjs", "README.md"]);
  assert.deepEqual(ran, ["npm run lint", "npm run test:factory"]);
  assert.equal(said.length, 1);
  assert.match(
    said[0],
    /skipped check npx vitest run: the branch changes no file it covers/,
  );
  assert.match(said[0], /src\|tests/);
  const docs = ranWith(["README.md"]);
  assert.deepEqual(docs.ran, ["npm run lint"]);
  assert.equal(docs.said.length, 2);
});

test("a check with paths runs when the branch changes one of them", () => {
  assert.deepEqual(ranWith(["src/cli.ts"]).ran, [
    "npm run lint",
    "npx vitest run",
  ]);
  assert.deepEqual(ranWith(() => ["factory/a.mjs", "tests/b.test.ts"]).ran, [
    "npm run lint",
    "npm run test:factory",
    "npx vitest run",
  ]);
});

test("when what changed can't be computed, every check runs", () => {
  for (const changed of [null, () => null])
    assert.deepEqual(ranWith(changed).ran, [
      "npm run lint",
      "npm run test:factory",
      "npx vitest run",
    ]);
  // A folder that isn't a repository: git can't say, so nothing is skipped.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "checks-nogit-")));
  assert.equal(changedFiles(dir), null);
});

test("the branch's changed files: committed since it left origin/main, uncommitted and untracked", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "checks-git-")));
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: dir,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "t",
        GIT_AUTHOR_EMAIL: "t@example.com",
        GIT_COMMITTER_NAME: "t",
        GIT_COMMITTER_EMAIL: "t@example.com",
      },
    });
  git("init", "-q", "-b", "main");
  writeFileSync(join(dir, "README.md"), "a\n");
  writeFileSync(join(dir, "old.ts"), "a\n");
  git("add", ".");
  git("commit", "-qm", "main");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("checkout", "-qb", "item");
  writeFileSync(join(dir, "README.md"), "b\n");
  git("mv", "old.ts", "new.ts");
  git("commit", "-qam", "item");
  // main moves on after the branch left it: its changes aren't the branch's.
  git("checkout", "-q", "main");
  writeFileSync(join(dir, "main-only.ts"), "m\n");
  git("add", ".");
  git("commit", "-qm", "main moves on");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("checkout", "-q", "item");
  writeFileSync(join(dir, "loose.ts"), "u\n");
  assert.deepEqual(changedFiles(dir).sort(), [
    "README.md",
    "loose.ts",
    "new.ts",
    "old.ts",
  ]);
  // No such main branch: git can't say.
  assert.equal(changedFiles(dir, { main: "trunk" }), null);
});

test("a failing check's refusal names the failed tests even when the tail is only warnings (#221)", () => {
  const output = [
    "✔ passes",
    "not ok 4 - 7. Given the engine was offline",
    "✖ 4. Given the line stopped (52000ms)",
    " FAIL  tests/cli.test.ts > prints usage",
    ...Array.from({ length: 120 }, (_, i) => `warning ${i}`),
  ].join("\n");
  const refusal = checkRefusal("fixed", {
    check: { run: "npm test" },
    status: 1,
    output,
  });
  assert.match(
    refusal,
    /failing:\nnot ok 4 - 7\. Given the engine was offline\n✖ 4\. Given the line stopped/,
  );
  assert.match(refusal, /FAIL {2}tests\/cli\.test\.ts > prints usage/);
  assert.doesNotMatch(refusal, /✔ passes/);
});
