// A check that fails on the branch, run on main too (#237): the failed tests' names, the
// comparison, the refusal's parts, and the run on a clean checkout of main (with a stand-in
// spawn; the whole command is in main-checks.test.mjs).
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  checkOnMain,
  checkRefusal,
  compareWithMain,
  failedNames,
  fetchMain,
  mainHoldWords,
  testName,
} from "./checks.mjs";

const home = "/Users/x/.my-app-factory";

test("a failing line's test name has its marker, number and duration taken off", () => {
  assert.equal(testName("not ok 3 - adds two numbers"), "adds two numbers");
  assert.equal(testName("  ✖ adds two numbers (12.5ms)"), "adds two numbers");
  assert.equal(
    testName(" FAIL  src/a.test.ts > sum > adds"),
    "src/a.test.ts > sum > adds",
  );
  assert.equal(testName("   × sum > adds 12ms"), "sum > adds");
  assert.equal(testName("✗ waits 5s"), "waits 5s");
});

test("the failed tests a check names, once each, without the spec reporter's summary heading", () => {
  const out = [
    "✔ passes (1ms)",
    "✖ breaks (3ms)",
    "not ok 2 - other",
    "✖ failing tests:",
    "",
    "✖ breaks (3.1ms)",
  ].join("\n");
  assert.deepEqual(failedNames(out), ["breaks", "other"]);
  assert.deepEqual(failedNames("error TS2322: nope\n"), []);
});

test("failures compared with main by name: own, shared, and whether they're all main's", () => {
  const failed = { output: "✖ a (1ms)\n✖ b (2ms)\n" };
  assert.deepEqual(compareWithMain(failed, { failed: true, names: ["a"] }), {
    names: ["a", "b"],
    own: ["b"],
    shared: ["a"],
    onMain: false,
  });
  assert.equal(
    compareWithMain(failed, { failed: true, names: ["b", "a", "c"] }).onMain,
    true,
  );
  assert.equal(
    compareWithMain(failed, { failed: false, names: [] }).onMain,
    false,
  );
});

test("a check naming no failed test is compared by main's exit alone", () => {
  const failed = { output: "src/x.ts(3,1): error TS2322\n" };
  assert.equal(
    compareWithMain(failed, { failed: true, names: [] }).onMain,
    true,
  );
  assert.equal(
    compareWithMain(failed, { failed: false, names: [] }).onMain,
    false,
  );
});

test("the refusal lists the branch's own failures, then those also failing on main", () => {
  const failed = {
    check: { run: "npm test", fix: null },
    status: 1,
    output: "✖ mine (1ms)\n✖ shared one (2ms)\n",
  };
  const main = { sha: "abcdef1234567890", failed: true, names: ["shared one"] };
  const r = checkRefusal("built", failed, main);
  assert.match(
    r,
    /failing:\n✖ mine \(1ms\)\n\nalso failing on main at abcdef1:\nshared one\n\n/,
  );
  assert.doesNotMatch(r.split("also failing")[0], /shared one/);
  // Main passes: today's refusal.
  const plain = checkRefusal("built", failed, {
    sha: "abcdef1",
    failed: false,
    names: [],
  });
  assert.equal(plain, checkRefusal("built", failed));
});

test("the refusal says when main couldn't be checked, listing every failure", () => {
  const failed = {
    check: { run: "npm test", fix: null },
    status: 1,
    output: "✖ mine (1ms)\n",
  };
  const r = checkRefusal("fixed", failed, {
    error: "git fetch origin main failed: no remote",
  });
  assert.match(r, /failing:\n✖ mine/);
  assert.match(
    r,
    /main couldn't be checked: git fetch origin main failed: no remote/,
  );
  assert.doesNotMatch(r, /also failing on main/);
});

test("a hold for main's failure names the check, its tests and main's commit", () => {
  const failed = {
    check: { run: "npm test" },
    status: 1,
    output: "not ok 1 - flaky clock\n",
  };
  const main = {
    sha: "0123456789abcdef",
    failed: true,
    status: 1,
    names: ["flaky clock"],
  };
  const w = mainHoldWords(failed, main, 42);
  for (const text of [w.reason, w.detail]) {
    assert.match(text, /npm test/);
    assert.match(text, /flaky clock/);
    assert.match(text, /0123456/);
  }
  assert.match(w.reason, /#42/);
  assert.ok(w.summary && w.prevent);
});

test("main's commit is fetched in the workspace; a failed fetch says why", () => {
  const ran = [];
  const sha = "a".repeat(40);
  const spawn = (cmd, args) => {
    ran.push(args.join(" "));
    return args[0] === "fetch"
      ? { status: 0, stdout: "" }
      : { status: 0, stdout: `${sha}\n` };
  };
  assert.deepEqual(fetchMain("/w", { main: "trunk", spawn }), { sha });
  assert.equal(ran[0], "fetch origin trunk");
  const r = fetchMain("/w", {
    spawn: () => ({ status: 128, stderr: "fatal: no remote\n" }),
  });
  assert.match(r.error, /git fetch origin main failed: fatal: no remote/);
});

test("a check on main: a fresh checkout outside the home, set up, the check run under the sandbox, then removed", () => {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "main-check-")));
  const ran = [];
  const sha = "b".repeat(40);
  const spawn = (cmd, args, o) => {
    ran.push({ cmd, args, cwd: o.cwd });
    if (cmd === "git") return { status: 0, stdout: "" };
    return args.at(-1) === "npm test"
      ? { status: 1, stdout: "✖ broken on main (4ms)\n", stderr: "" }
      : { status: 0, stdout: "", stderr: "" };
  };
  let slots = 0;
  const r = checkOnMain(
    { run: "npm test", slot: "heavy", paths: /^nothing$/ },
    {
      cwd: "/w",
      sha,
      home,
      setup: "bun install",
      spawn,
      tmp,
      take: () => {
        slots++;
        return { release() {} };
      },
    },
  );
  assert.deepEqual(r, {
    sha,
    failed: true,
    status: 1,
    names: ["broken on main"],
    output: "✖ broken on main (4ms)\n",
  });
  const add = ran.find((x) => x.args[0] === "worktree" && x.args[1] === "add");
  const dir = add.args[3];
  assert.ok(dir.startsWith(tmp));
  assert.equal(add.args[4], sha);
  assert.equal(add.cwd, "/w");
  const sandboxed = ran.filter((x) => x.cmd === "sandbox-exec");
  assert.deepEqual(
    sandboxed.map((x) => [x.args.at(-1), x.cwd]),
    [
      ["bun install", dir],
      ["npm test", dir],
    ],
  );
  assert.equal(slots, 1);
  assert.ok(
    ran.some((x) => x.args.join(" ") === `worktree remove --force ${dir}`),
  );
  assert.deepEqual(readdirSync(tmp), []);
  assert.equal(existsSync(dir), false);
});

test("a check on main whose setup fails can't be checked", () => {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "main-check-")));
  const spawn = (cmd) =>
    cmd === "git"
      ? { status: 0, stdout: "" }
      : { status: 1, stdout: "", stderr: "lockfile out of date\n" };
  const r = checkOnMain(
    { run: "npm test" },
    { cwd: "/w", sha: "c".repeat(40), home, setup: "bun install", spawn, tmp },
  );
  assert.match(
    r.error,
    /its setup \(bun install\) failed: lockfile out of date/,
  );
  assert.deepEqual(readdirSync(tmp), []);
});
