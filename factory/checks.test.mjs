import assert from "node:assert/strict";
import { test } from "node:test";
import { profile } from "./browser.mjs";
import { checkCommand, checkRefusal, runChecks } from "./checks.mjs";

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
