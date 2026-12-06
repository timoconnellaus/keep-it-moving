// i269 (issue #269), what the change leaves alone: a factory hold's retry brings the branch up
// to origin/main, but a branch that already holds main gets no merge, and a spec or product
// hold, answered, leaves the branch as it was. These hold on main already and must still hold.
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

// The fake orca's launch records the workspace's HEAD at the moment the session starts.
const recordingLaunch = (args, { dir, require }) => {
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

test("Example 2: given the branch already holds origin/main, when the hold retries, then no merge is made", () => {
  const p = project("ci-fix");
  p.holdOn252();
  const before = p.head();
  p.close252();
  const r = p.beat();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(p.state().waiting ?? null, null, "the hold is resolved");
  assert.equal(p.head(), before, "no merge commit");
  assert.equal(p.remoteHead(), before, "nothing pushed");
  assert.equal(p.broughtUp().length, 0, "no merge in the history");
  assert.deepEqual(
    p.launchHeads(),
    [before],
    "the session launches on the branch as it was",
  );
});

for (const cls of ["spec", "product"]) {
  test(`Example 5 (${cls}): given a hold of class ${cls}, when it is answered, then the branch is not touched`, () => {
    const p = project("ci-fix");
    p.hold({
      class: cls,
      summary: "Which one?",
      prevent: "a clearer spec",
      detail: "the spec says two things",
    });
    p.moveMain("e2e/factory-checks.ts", "export const fixed = 1;\n");
    const before = p.head();
    const r = p.run(
      p.root,
      "event",
      p.id,
      "resolve",
      "--detail",
      "Settled: the first one.",
    );
    assert.equal(r.status, 0, r.stderr);
    assert.equal(p.state().waiting ?? null, null, "the hold is answered");
    assert.equal(p.head(), before, "no merge commit");
    assert.equal(p.remoteHead(), before, "nothing pushed");
    assert.equal(p.broughtUp().length, 0, "no merge in the history");
    assert.deepEqual(
      p.launchHeads(),
      [before],
      "the session launches on the branch as it was",
    );
  });
}
