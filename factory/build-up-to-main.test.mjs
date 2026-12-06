// A build is of the main branch as it is now (i75, issue #75): the builder's launch merges
// origin/<main> into the item's branch (a conflict is aborted and named in the builder's prompt),
// and `built` is refused while origin/<main> has commits the built commit hasn't.
//
// Each test is an itemAt() project (test-helpers.mjs) with a stand-in `orca` that records every
// launch, a stand-in `gh` whose PR is the workspace's head with the item's trailer, and a
// stand-in guard. Main moves by committing in the project's root and pushing to its origin.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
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
import { itemAt } from "./test-helpers.mjs";

const who = ["-c", "user.email=factory@example.com", "-c", "user.name=f"];
const git = (cwd, ...a) =>
  execFileSync("git", a, { cwd, encoding: "utf8", stdio: "pipe" }).trim();

function project(station) {
  const aux = realpathSync(mkdtempSync(join(tmpdir(), "up-to-main-")));
  const bin = join(aux, "bin");
  mkdirSync(bin);
  const orcaLog = join(aux, "orca.log");
  writeFileSync(
    join(bin, "orca"),
    `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a" >> ${JSON.stringify(orcaLog)}; done\necho '{}'\n`,
  );
  const workFile = join(aux, "work");
  writeFileSync(
    join(bin, "gh"),
    `#!/usr/bin/env node
const { execFileSync } = require("node:child_process");
const work = require("node:fs").readFileSync(${JSON.stringify(workFile)}, "utf8");
const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: work, encoding: "utf8" }).trim();
const id = process.env.UP_TO_MAIN_ID || "i1";
console.log(JSON.stringify({ body: "The build.\\n\\nCloses #" + id.replace(/^\\D+/, "") + "\\n\\nFactory-Item: " + id, headRefOid: head, state: "OPEN" }));
`,
  );
  chmodSync(join(bin, "orca"), 0o755);
  chmodSync(join(bin, "gh"), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  let p;
  try {
    p = itemAt(station);
  } finally {
    process.env.PATH = path;
  }
  writeFileSync(workFile, p.work);
  mkdirSync(join(p.dir, "engine", "bin"), { recursive: true });
  writeFileSync(join(p.dir, "engine", "bin", "guard.mjs"), "");
  // main moves on: a commit in the project's root, pushed to origin.
  const moveMain = (file, text, message = `main: ${file}`) => {
    writeFileSync(join(p.root, file), text);
    git(p.root, "add", file);
    git(p.root, ...who, "commit", "-q", "-m", message);
    git(p.root, "push", "-q", "origin", "main");
    return git(p.root, "rev-parse", "HEAD");
  };
  const launches = () =>
    existsSync(orcaLog) ? readFileSync(orcaLog, "utf8") : "";
  const status = () => git(p.work, "status", "--porcelain");
  const mergeHead = () => existsSync(join(p.work, ".git", "MERGE_HEAD"));
  const contains = (a, b) => {
    try {
      git(p.work, "merge-base", "--is-ancestor", a, b);
      return true;
    } catch {
      return false;
    }
  };
  return { ...p, moveMain, launches, status, mergeHead, contains };
}

test("the builder's launch merges a moved main into the branch, keeping the build's commits", () => {
  const p = project("build");
  const build = p.head();
  const main = p.moveMain("other.txt", "from main\n");
  p.factory(p.root, "launch", p.id);
  assert.notEqual(p.head(), build, "a merge commit was made");
  assert.ok(p.contains(main, "HEAD"), "main's head is in the branch");
  assert.ok(p.contains(build, "HEAD"), "the build's commits are kept");
  assert.equal(
    p.git("rev-list", "--parents", "-n1", "HEAD").split(" ").length,
    3,
  );
  assert.ok(!p.mergeHead(), "no merge left in progress");
  assert.equal(p.status(), "");
  assert.match(p.launches(), /agent\nlaunch/);
  assert.doesNotMatch(p.launches(), /conflicts with/);
});

test("the builder's launch on a branch already up to date with main makes no commit", () => {
  const p = project("build");
  const build = p.head();
  p.factory(p.root, "launch", p.id);
  assert.equal(p.head(), build);
  assert.match(p.launches(), /agent\nlaunch/);
});

test("a conflict at launch is aborted and the builder's prompt names its files and the fix", () => {
  const p = project("build");
  // The branch and main both change shared.txt.
  writeFileSync(join(p.work, "shared.txt"), "the build's line\n");
  p.git("add", "shared.txt");
  p.git("commit", "-q", "-m", "build: shared");
  const build = p.head();
  p.moveMain("shared.txt", "main's line\n");
  p.factory(p.root, "launch", p.id);
  assert.equal(p.head(), build, "same HEAD");
  assert.ok(!p.mergeHead(), "no merge in progress");
  assert.equal(p.status(), "", "no conflicted files");
  assert.equal(p.state().station, "build", "not held");
  assert.equal(p.state().hold ?? null, null);
  const prompt = p.launches();
  assert.match(prompt, /conflicts with origin\/main/);
  assert.match(prompt, /`shared\.txt`/);
  assert.match(prompt, /git merge origin\/main/);
});

test("a dry run touches nothing", () => {
  const p = project("build");
  const build = p.head();
  p.moveMain("other.txt", "from main\n");
  p.factory(p.root, "launch", p.id, "--dry-run");
  assert.equal(p.head(), build);
  assert.equal(p.launches(), "");
});

test("built on a branch behind main is refused with the count and the fix, and nothing is saved", () => {
  const p = project("build");
  p.moveMain("a.txt", "a\n");
  p.moveMain("b.txt", "b\n");
  const before = JSON.stringify(p.state());
  const r = p.run(p.work, "event", p.id, "built", "--pr", "1");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /2 commits/);
  assert.match(r.stderr, /git merge origin\/main/);
  assert.equal(JSON.stringify(p.state()), before, "nothing is saved");
  assert.equal(p.state().station, "build");
  assert.equal(p.launches(), "", "no session launched");
});

test("built one commit behind main says 1 commit", () => {
  const p = project("build");
  p.moveMain("a.txt", "a\n");
  const r = p.run(p.work, "event", p.id, "built", "--pr", "1");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /\b1 commit\b(?!s)/);
});

test("built is accepted once the builder merged main and committed, and the item moves to verify", () => {
  const p = project("build");
  p.moveMain("a.txt", "a\n");
  p.git("fetch", "-q", "origin", "main");
  p.git("merge", "-q", "--no-edit", "origin/main");
  p.git("push", "-q", "origin", "HEAD");
  const merged = p.head();
  p.factory(p.work, "event", p.id, "built", "--pr", "1", "--no-launch");
  assert.equal(p.state().station, "verify");
  assert.equal(p.state().history.at(-1).detail, merged);
});

test("a verify-fail relaunches the builder with main merged in, and built ends at verify on the merged head", () => {
  const p = project("verify");
  const main = p.moveMain("other.txt", "from main\n");
  p.factory(
    p.root,
    "event",
    p.id,
    "verify-fail",
    "--summary",
    "The build misses an example.",
    "--detail",
    "Example 1 fails.",
  );
  assert.equal(p.state().station, "build");
  assert.ok(p.contains(main, "HEAD"), "main is merged in at the relaunch");
  assert.match(p.launches(), /agent\nlaunch/);
  p.git("push", "-q", "origin", "HEAD");
  p.factory(p.work, "event", p.id, "built", "--pr", "1", "--no-launch");
  assert.equal(p.state().station, "verify");
  assert.equal(p.state().history.at(-1).detail, p.head());
});
