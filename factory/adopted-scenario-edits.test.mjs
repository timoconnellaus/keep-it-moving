// Issue #186, through the factory command: resolve, built and fixed are refused while the branch
// has changed an adopted scenario file, and the adoption at verify-pass holds rather than copy
// over it, so the next verdict can't silently undo the change.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { changedScenarios } from "./scenarios.mjs";
import { itemAt } from "./test-helpers.mjs";

const FILE = "tests/factory-i86-a.test.js";
const AGREED = "a1\n";

function project(station) {
  const p = itemAt(station, {
    id: "i86",
    files: { [FILE]: AGREED },
    item: { pr: 87 },
  });
  const refused = (cwd, ...args) => {
    const r = p.run(cwd, ...args);
    if (r.status === 0)
      assert.fail(`factory ${args.join(" ")} was not refused`);
    return r.stderr;
  };
  const commit = (path, text, message) => {
    writeFileSync(join(p.work, path), text);
    p.git("add", path);
    p.git("commit", "-q", "-m", message);
  };
  const hold = () =>
    p.factory(
      p.root,
      "event",
      "i86",
      "blocked",
      "--class",
      "spec",
      "--summary",
      "CI fails",
      "--prevent",
      "a check",
      "--detail",
      "CI fails on the scenario",
    );
  return { ...p, refused, commit, hold };
}

const resolve = ["event", "i86", "resolve", "--detail", "fixed", "--no-launch"];

test("resolve is refused, twice, while the branch changed an adopted scenario; reverted, it goes", () => {
  const p = project("ci");
  p.hold();
  const adoption = p.head();
  p.commit(FILE, "a1 edited\n", "edit the scenario");
  for (let n = 0; n < 2; n++) {
    const out = p.refused(p.root, ...resolve);
    assert.match(out, new RegExp(FILE.replace(/\./g, "\\.")));
    assert.match(out, /agreed scenario/);
    assert.match(out, /overwrite/);
    assert.match(out, /revert/);
    assert.match(out, /scenarios-wrong/);
    const i = p.state();
    assert.ok(i.waiting);
    assert.ok(!i.history.some((h) => h.event === "resolve"));
  }
  p.git("checkout", adoption, "--", FILE);
  p.commit("app.js", "export const built = 2;\n", "fix it elsewhere");
  p.factory(p.root, ...resolve);
  assert.equal(p.state().waiting, null);
});

test("a branch file equal to the stored scenario is not a change", () => {
  const p = project("ci");
  p.hold();
  p.writeScenario(FILE, "a2\n");
  p.commit(FILE, "a2\n", "take the contract's copy");
  p.factory(p.root, ...resolve);
  assert.equal(p.state().waiting, null);
});

test("no adoption commit, or no scenario files: nothing is changed", () => {
  const p = project("ci");
  p.commit(FILE, "edited\n", "edit");
  const base = { id: "i86", sha: p.head(), cwd: p.work };
  assert.deepEqual(changedScenarios({ ...base, scenarioFiles: [] }), []);
  assert.deepEqual(
    changedScenarios({ ...base, id: "i99", scenarioFiles: [FILE] }),
    [],
  );
});

test("fixed is refused at ci-fix with an edited scenario, and the item stays there", () => {
  const p = project("ci-fix");
  p.commit(FILE, "edited\n", "edit the scenario");
  p.git("push", "-q", "origin", "HEAD");
  const out = p.refused(p.work, "event", "i86", "fixed", "--no-launch");
  assert.match(out, /tests\/factory-i86-a\.test\.js/);
  assert.equal(p.state().station, "ci-fix");
});

test("verify-pass with an edited scenario holds at verify, with nothing committed or pushed", () => {
  const p = project("ci");
  p.commit(FILE, "edited\n", "edit the scenario");
  p.git("push", "-q", "origin", "HEAD");
  const head = p.head();
  p.factory(p.root, "event", "i86", "head-moved", "--sha", head);
  assert.equal(p.state().station, "verify");
  p.save({ scenarioRun: { sha: head, passed: true } });
  p.factory(p.work, "event", "i86", "verify-pass", "--no-launch");
  const i = p.state();
  assert.equal(i.station, "verify");
  assert.ok(i.waiting);
  assert.match(JSON.stringify(i.waiting), /factory-i86-a\.test\.js/);
  assert.equal(p.head(), head);
  assert.equal(p.remoteHead(), head);
  assert.equal(p.git("status", "--porcelain"), "");
  assert.equal(p.git("show", `HEAD:${FILE}`), "edited");
});

test("verify-pass goes with an untracked file in the workspace, and the file stays out of the PR (#244)", () => {
  const p = project("ci");
  p.commit("app.js", "export const built = 2;\n", "build");
  p.git("push", "-q", "origin", "HEAD");
  const head = p.head();
  p.factory(p.root, "event", "i86", "head-moved", "--sha", head);
  p.save({ scenarioRun: { sha: head, passed: true } });
  // The brief the mockup station leaves in the workspace.
  writeFileSync(join(p.work, "brief.md"), "# brief\n");
  p.factory(p.work, "event", "i86", "verify-pass", "--no-launch");
  const i = p.state();
  assert.equal(i.waiting ?? null, null, JSON.stringify(i.waiting));
  assert.notEqual(i.station, "verify");
  assert.throws(() => p.git("show", "HEAD:brief.md"));
});
