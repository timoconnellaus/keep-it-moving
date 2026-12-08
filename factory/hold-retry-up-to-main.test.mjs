// A factory hold's retry, and the design check's launch, bring the item's branch up to main first
// (issue #269), so a fix that landed on main reaches the item: origin/<main> merged into the
// branch and pushed, a conflict aborted and held for the coordinator, an up-to-date branch left
// alone. A spec or product hold answered with words leaves the branch as it is.
//
// Each test is an itemAt() project (test-helpers.mjs) with its fake gh and orca (test-fakes.mjs).
// Main moves by committing in the project's root and pushing to its origin. The workspace has no
// git user, as on CI: the engine's merge names its own.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { itemAt } from "./test-helpers.mjs";

const who = ["-c", "user.email=factory@example.com", "-c", "user.name=f"];
const git = (cwd, ...a) =>
  execFileSync("git", a, { cwd, encoding: "utf8", stdio: "pipe" }).trim();

const SCREENS = `screens: { checks: { files: /e2e\\/factory-checks\\.ts/, note: "e2e/factory-checks.ts" } },`;

const isRepair = (c) =>
  (c.args[c.args.indexOf("--prompt") + 1] ?? "").startsWith(
    "You are the repair",
  );

function project(station, opts = {}) {
  const p = itemAt(station, opts);
  // No git user in the workspace, as on CI.
  git(p.work, "config", "--unset", "user.email");
  git(p.work, "config", "--unset", "user.name");
  const moveMain = (file, text) => {
    mkdirSync(dirname(join(p.root, file)), { recursive: true });
    writeFileSync(join(p.root, file), text);
    git(p.root, "add", file);
    git(p.root, ...who, "commit", "-q", "-m", `main: ${file}`);
    git(p.root, "push", "-q", "origin", "main");
    return git(p.root, "rev-parse", "HEAD");
  };
  // A change on the branch, committed and pushed (its own user, as a session's).
  const onBranch = (file, text) => {
    mkdirSync(dirname(join(p.work, file)), { recursive: true });
    writeFileSync(join(p.work, file), text);
    git(p.work, "add", file);
    git(p.work, ...who, "commit", "-q", "-m", `branch: ${file}`);
    git(p.work, "push", "-q", "origin", "HEAD");
  };
  const launches = () =>
    p.fakes
      .calls()
      .filter(
        (c) =>
          c.tool === "orca" &&
          c.args[0] === "agent" &&
          c.args[1] === "launch" &&
          !isRepair(c),
      ).length;
  // A factory hold also gets a repair session (issue #270); the station's sessions are counted
  // apart from it.
  const repairs = () =>
    p.fakes
      .calls()
      .filter((c) => c.tool === "orca" && c.args[1] === "launch" && isRepair(c))
      .length;
  const contains = (a, b) => {
    try {
      git(p.work, "merge-base", "--is-ancestor", a, b);
      return true;
    } catch {
      return false;
    }
  };
  const factoryHold = (issue) =>
    p.save({
      waiting: {
        reason: `factory problem: the tools broke (#${issue})`,
        since: new Date().toISOString(),
        class: "factory",
        repeat: false,
        issues: [issue],
      },
    });
  const fixClosed = (issue) =>
    p.fakes.answer({ gh: { [`issue view ${issue}`]: { state: "CLOSED" } } });
  const entries = (event) =>
    (p.state().history ?? []).filter((h) => h.event === event);
  const upToMain = () =>
    (p.state().history ?? []).filter((h) =>
      /brought up to main/.test(`${h.summary ?? ""} ${h.detail ?? ""}`),
    );
  return {
    ...p,
    moveMain,
    onBranch,
    launches,
    repairs,
    contains,
    factoryHold,
    fixClosed,
    entries,
    upToMain,
    beat: () => p.factory(p.root, "reconcile"),
  };
}

test("Given a ci-fix item held on a factory fix and main moved on, when the fix issue closes, then reconcile merges main, pushes, notes it and launches the CI fixer on the merged head", () => {
  const p = project("ci-fix");
  p.factoryHold(252);
  const main = p.moveMain("fix.js", "export const fixed = true;\n");
  p.fixClosed(252);
  p.beat();
  const item = p.state();
  assert.equal(item.waiting ?? null, null, "the hold is resolved");
  assert.equal(item.station, "ci-fix");
  assert.ok(p.contains(main, "HEAD"), "main is in the branch");
  assert.equal(p.remoteHead(), p.head(), "the merge is pushed");
  const noted = p.upToMain();
  assert.equal(noted.length, 1, "one history entry says so");
  assert.match(noted[0].detail, new RegExp(main.slice(0, 7)));
  assert.ok(
    p.entries("resolve").at(-1),
    "resolved as before, with the fix as news",
  );
  assert.equal(p.launches(), 1, "the CI fixer is launched");
  assert.equal(git(p.work, "status", "--porcelain"), "");
});

test("Given a held item whose branch already holds main, when its fix issue closes, then nothing is merged or pushed and its session launches", () => {
  const p = project("ci-fix");
  p.factoryHold(252);
  const head = p.head();
  p.fixClosed(252);
  p.beat();
  assert.equal(p.state().waiting ?? null, null);
  assert.equal(p.head(), head, "no commit");
  assert.equal(p.remoteHead(), head, "no push");
  assert.equal(p.upToMain().length, 0, "no history entry about it");
  assert.equal(p.launches(), 1);
});

test("Given a held item whose branch conflicts with main, when its fix issue closes, then the merge is aborted, the item is held for the factory naming the files, and nothing launches", () => {
  const p = project("ci-fix");
  p.factoryHold(252);
  p.onBranch("shared.js", "export const side = 'branch';\n");
  const head = p.head();
  p.moveMain("shared.js", "export const side = 'main';\n");
  p.fixClosed(252);
  p.beat();
  const item = p.state();
  assert.equal(p.head(), head, "the branch is as it was");
  assert.equal(p.remoteHead(), head, "its pushed head too");
  assert.equal(git(p.work, "status", "--porcelain"), "", "a clean workspace");
  assert.ok(!existsSync(join(p.work, ".git", "MERGE_HEAD")), "no merge left");
  assert.equal(item.waiting?.class, "factory");
  assert.match(
    `${item.waiting.reason} ${item.history.at(-1).detail}`,
    /shared\.js/,
  );
  assert.ok(!item.waiting.issues, "it waits on no fix issue");
  assert.equal(p.launches(), 0, "no session");
  p.beat();
  assert.equal(p.launches(), 0, "nor on the next beat");
  assert.equal(p.state().waiting?.class, "factory");
  assert.equal(p.repairs(), 1, "the conflict is a repair's to take");
});

test("Given a ci item held on a factory fix, when the retry merges main, then the next reconcile sends it back to verify through head-moved", () => {
  const p = project("ci");
  p.factoryHold(252);
  p.moveMain("fix.js", "export const fixed = true;\n");
  p.fixClosed(252);
  p.beat();
  assert.equal(p.upToMain().length, 1);
  const merged = p.head();
  p.beat();
  const item = p.state();
  assert.equal(item.station, "verify");
  assert.equal(item.verdict ?? null, null);
  assert.equal(p.entries("head-moved").at(-1)?.detail, merged);
});

for (const cls of ["spec", "product"]) {
  test(`Given a ${cls} hold answered with words, then the branch is untouched and the session launches on it as it was`, () => {
    const p = project("ci-fix");
    p.save({
      waiting: {
        reason: `${cls}: a question`,
        since: new Date().toISOString(),
        class: cls,
        repeat: false,
      },
    });
    p.moveMain("fix.js", "export const fixed = true;\n");
    const head = p.head();
    p.factory(p.root, "event", p.id, "resolve", "--detail", "Answered.");
    assert.equal(p.state().waiting ?? null, null);
    assert.equal(p.head(), head, "no merge");
    assert.equal(p.remoteHead(), head, "no push");
    assert.equal(p.upToMain().length, 0);
    assert.equal(p.launches(), 1);
  });
}

test("Given a screens item verified while main changed its screen checks, when it moves to design, then the branch is brought up to main before the design check launches", () => {
  const p = project("verify", { config: SCREENS, item: { screens: true } });
  const main = p.moveMain("e2e/factory-checks.ts", "export const v = 2;\n");
  p.factory(p.work, "event", p.id, "verify-pass");
  const item = p.state();
  assert.equal(item.station, "design");
  assert.ok(p.contains(main, "HEAD"), "main is in the branch");
  assert.equal(p.remoteHead(), p.head(), "and pushed");
  assert.equal(p.upToMain().length, 1);
  assert.equal(p.launches(), 1, "the design check launches");
});

test("Given a screens item whose screen checks match main's, when it moves to design, then the branch is left alone", () => {
  const p = project("verify", { config: SCREENS, item: { screens: true } });
  const main = p.moveMain("other.js", "export const other = 1;\n");
  p.factory(p.work, "event", p.id, "verify-pass");
  assert.equal(p.state().station, "design");
  assert.ok(!p.contains(main, "HEAD"), "main isn't merged");
  assert.equal(p.upToMain().length, 0);
  assert.equal(p.launches(), 1);
});

test("Given a screens item whose branch conflicts with main's new screen checks, when it moves to design, then it is held for the factory and no design check launches", () => {
  const p = project("verify", { config: SCREENS, item: { screens: true } });
  p.onBranch("e2e/factory-checks.ts", "export const v = 'branch';\n");
  p.save({ scenarioRun: { ...p.state().scenarioRun, sha: p.head() } });
  const main = p.moveMain(
    "e2e/factory-checks.ts",
    "export const v = 'main';\n",
  );
  p.factory(p.work, "event", p.id, "verify-pass");
  const item = p.state();
  assert.equal(item.station, "design");
  assert.equal(item.waiting?.class, "factory");
  assert.match(
    `${item.waiting.reason} ${item.history.at(-1).detail}`,
    /e2e\/factory-checks\.ts/,
  );
  assert.ok(!p.contains(main, "HEAD"), "main isn't merged");
  assert.equal(p.remoteHead(), p.head(), "nothing new pushed");
  assert.equal(git(p.work, "status", "--porcelain"), "");
  assert.ok(!existsSync(join(p.work, ".git", "MERGE_HEAD")), "no merge left");
  assert.equal(p.launches(), 0);
});
