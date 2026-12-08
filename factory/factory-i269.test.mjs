// i269 (issue #269): a factory-class hold that retries because the fix issue it waits on closed
// first brings the item's branch up to origin/main (a merge, pushed), so a fix on main reaches
// it. A conflict is aborted, the workspace left clean, and the item held as a factory problem
// naming the files. The design check's launch does the same when the branch is behind main's
// screen check files. A spec or product hold, answered, leaves the branch alone.
//
// Each test is an itemAt() project (test-helpers.mjs) with the one fake gh and orca
// (test-fakes.mjs). Main moves by committing in the project's root and pushing to its origin.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { apply } from "./machine.mjs";
import { itemAt } from "./test-helpers.mjs";

const who = ["-c", "user.email=factory@example.com", "-c", "user.name=f"];
const git = (cwd, ...a) =>
  execFileSync("git", a, { cwd, encoding: "utf8", stdio: "pipe" }).trim();

// The fake orca's launch records the workspace's HEAD at the moment the session starts. A
// factory hold also gets a repair session (issue #270): those aren't the station's, so they
// aren't recorded here.
const recordingLaunch = (args, { dir, require }) => {
  const prompt = args[args.indexOf("--prompt") + 1] ?? "";
  if (prompt.startsWith("You are the repair"))
    return { launched: true, agent: "claude" };
  const { execFileSync } = require("node:child_process");
  const { appendFileSync } = require("node:fs");
  const { join } = require("node:path");
  const w = args[args.indexOf("--worktree") + 1].replace(/^path:/, "");
  const head = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: w,
    encoding: "utf8",
  }).trim();
  appendFileSync(join(dir, "launch-heads.txt"), `${head}\n`);
  return { launched: true, agent: "claude" };
};

// Issue #252 reads closed once `closed` exists in the fakes' folder.
const issueState = (args, { dir, require }) => {
  const { existsSync } = require("node:fs");
  const { join } = require("node:path");
  const n = Number(args.find((a) => /^\d+$/.test(a)));
  const closed = n === 252 && existsSync(join(dir, "closed-252"));
  return {
    number: n,
    state: closed ? "CLOSED" : "OPEN",
    title: `Issue ${n}`,
    body: "",
    labels: [{ name: "factory" }],
  };
};

function project(station, opts = {}) {
  const p = itemAt(station, {
    ...opts,
    answers: {
      orca: { "agent launch": recordingLaunch },
      gh: { "issue view": issueState },
    },
  });
  const moveMain = (file, text) => {
    mkdirSync(dirname(join(p.root, file)), { recursive: true });
    writeFileSync(join(p.root, file), text);
    git(p.root, "add", file);
    git(p.root, ...who, "commit", "-q", "-m", `main: ${file}`);
    git(p.root, "push", "-q", "origin", "main");
    return git(p.root, "rev-parse", "HEAD");
  };
  // A commit on the item's branch, pushed.
  const commitBranch = (file, text) => {
    mkdirSync(dirname(join(p.work, file)), { recursive: true });
    writeFileSync(join(p.work, file), text);
    p.git("add", file);
    p.git(...who, "commit", "-q", "-m", `branch: ${file}`);
    p.git("push", "-q", "origin", "HEAD");
    return p.head();
  };
  const hold = (event) =>
    p.save(apply(p.state(), { type: "blocked", ...event }));
  const holdOn252 = () =>
    hold({
      class: "factory",
      issues: [252],
      summary: "The tap-size screen check is wrong.",
      prevent: "a right screen check",
      detail: "the check measures the wrong box",
    });
  const close252 = () => writeFileSync(join(p.fakes.dir, "closed-252"), "");
  const launchHeads = () => {
    const f = join(p.fakes.dir, "launch-heads.txt");
    return existsSync(f)
      ? readFileSync(f, "utf8").split("\n").filter(Boolean)
      : [];
  };
  const contains = (ancestor, sha) => {
    try {
      git(p.work, "merge-base", "--is-ancestor", ancestor, sha);
      return true;
    } catch {
      return false;
    }
  };
  const broughtUp = () =>
    p
      .state()
      .history.filter((h) =>
        /brought up to main/i.test(`${h.summary ?? ""} ${h.detail ?? ""}`),
      );
  const beat = () => p.run(p.root, "reconcile");
  return {
    ...p,
    moveMain,
    commitBranch,
    hold,
    holdOn252,
    close252,
    launchHeads,
    contains,
    broughtUp,
    beat,
  };
}

test("Example 1: given an item held waiting on #252, when #252 closes and the hold retries, then the branch is brought up to main before its session launches, and the history names the merge", () => {
  const p = project("ci-fix");
  p.holdOn252();
  const fix = p.moveMain("e2e/factory-checks.ts", "export const fixed = 1;\n");
  const before = p.head();

  // Still open: nothing moves.
  p.beat();
  assert.ok(p.state().waiting, "the hold stands while #252 is open");
  assert.equal(p.launchHeads().length, 0);

  p.close252();
  const r = p.beat();
  assert.equal(r.status, 0, r.stderr);
  const item = p.state();
  assert.equal(item.waiting ?? null, null, "the hold is resolved");
  assert.equal(item.station, "ci-fix");
  assert.notEqual(p.head(), before, "a merge commit was made");
  assert.ok(p.contains(fix, p.head()), "the branch holds main's fix");
  assert.ok(p.contains(before, p.head()), "and the branch's own work");
  assert.equal(p.remoteHead(), p.head(), "the merge is pushed");

  const heads = p.launchHeads();
  assert.equal(heads.length, 1, "the station's session launches once");
  assert.ok(
    p.contains(fix, heads[0]),
    "the session launched on a branch already holding main's fix",
  );

  const entries = p.broughtUp();
  assert.equal(entries.length, 1, "the history names the merge");
  assert.match(
    `${entries[0].summary ?? ""} ${entries[0].detail ?? ""}`,
    new RegExp(fix.slice(0, 7)),
    "naming main's commit",
  );
});

test("Example 3: given the merge with main conflicts, when the hold retries, then the merge is aborted, the workspace is clean and the item is held naming the conflicting files", () => {
  const p = project("ci-fix");
  p.holdOn252();
  const mine = p.commitBranch("conflict-i269-x.txt", "the branch's line\n");
  p.moveMain("conflict-i269-x.txt", "main's line\n");
  p.close252();
  const r = p.beat();
  assert.equal(r.status, 0, r.stderr);

  assert.equal(p.head(), mine, "the branch is as it was");
  assert.equal(p.remoteHead(), mine, "nothing pushed");
  assert.equal(p.git("status", "--porcelain"), "", "the workspace is clean");
  assert.ok(
    !existsSync(join(p.work, ".git", "MERGE_HEAD")),
    "no merge left in progress",
  );
  assert.equal(p.launchHeads().length, 0, "no session launches");

  const item = p.state();
  assert.ok(item.waiting, "the item is held");
  assert.equal(item.waiting.class, "factory", "as a factory problem");
  assert.match(
    JSON.stringify([item.waiting, item.history.at(-1)]),
    /conflict-i269-x\.txt/,
    "naming the conflicting file",
  );
});

test("Example 4: given an item reaching design whose branch has an older e2e/factory-checks.ts than main, when the design check starts, then the branch is brought up to main first", () => {
  const p = project("verify", {
    item: { screens: true },
    config: `screens: { checks: { files: /e2e\\/factory-checks\\.ts/, note: "e2e/factory-checks.ts" } },`,
  });
  // The branch has main's first version of the checks.
  p.moveMain("e2e/factory-checks.ts", "export const version = 1;\n");
  p.git("fetch", "-q", "origin");
  p.git(...who, "merge", "-q", "--no-edit", "origin/main");
  p.git("push", "-q", "origin", "HEAD");
  const verified = p.head();
  p.save({ scenarioRun: { ...p.state().scenarioRun, sha: verified } });
  // Main's checks move on.
  const fix = p.moveMain(
    "e2e/factory-checks.ts",
    "export const version = 2;\n",
  );

  const r = p.run(p.work, "event", p.id, "verify-pass", "--sha", verified);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(p.state().station, "design");

  const heads = p.launchHeads();
  assert.equal(heads.length, 1, "the design check launches");
  assert.ok(
    p.contains(fix, heads[0]),
    "on a branch already holding main's checks",
  );
  assert.equal(
    readFileSync(join(p.work, "e2e", "factory-checks.ts"), "utf8"),
    "export const version = 2;\n",
  );
  assert.equal(p.remoteHead(), p.head(), "the merge is pushed");
  assert.equal(p.broughtUp().length, 1, "the history names the merge");
});

test("Example 6: given the retry's merge makes a new head, when the item continues, then verify sees the new head as for any head move", () => {
  const p = project("ci");
  const verified = p.state().verdict.sha;
  p.holdOn252();
  const fix = p.moveMain("e2e/factory-checks.ts", "export const fixed = 1;\n");
  p.close252();
  let r = p.beat();
  assert.equal(r.status, 0, r.stderr);
  const merged = p.head();
  assert.notEqual(merged, verified, "the retry made a new head");
  assert.ok(p.contains(fix, merged));
  assert.equal(p.remoteHead(), merged, "pushed to the PR");

  r = p.beat();
  assert.equal(r.status, 0, r.stderr);
  const item = p.state();
  assert.equal(item.station, "verify", "back to verify for the new head");
  assert.equal(item.verdict ?? null, null, "the old verdict no longer stands");
  const moved = item.history.findLast((h) => h.event === "head-moved");
  assert.ok(moved, "as a head move");
  assert.match(
    `${moved.detail ?? ""} ${moved.summary ?? ""}`,
    new RegExp(merged.slice(0, 7)),
  );
});
