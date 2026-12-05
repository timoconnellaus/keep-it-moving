// Issue #186: an adopted scenario file changes only through the contract's stored copy. resolve,
// built and fixed are refused while the branch has changed one (it differs from its copy in the
// latest adoption commit and from the stored scenario), and the verdict's adoption holds the item
// rather than overwrite such a change. Driven through the real `factory` command on items made by
// itemAt (test-helpers.mjs).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { itemAt } from "./test-helpers.mjs";

const ID = "i186";
const A = `tests/factory-${ID}-a.test.js`;
const B = `tests/factory-${ID}-b.test.js`;
const ADOPTION = `Factory ${ID}: the agreed scenarios as regression tests`;
// The change the coordinator made in i156: a longer test limit in the adopted spec.
const EDITED = "a1\ntest.setTimeout(240_000);\n";

function project(station) {
  const p = itemAt(station, {
    id: ID,
    files: { [A]: "a1\n", [B]: "b1\n" },
    item: { pr: 186 },
  });
  const refused = (cwd, ...args) => {
    const r = p.run(cwd, ...args);
    if (r.status === 0)
      assert.fail(`factory ${args.join(" ")} was not refused:\n${r.stdout}`);
    return `${r.stderr}\n${r.stdout}`;
  };
  // A commit on the item's branch, pushed, as a session or the coordinator makes one.
  const commit = (file, text, message) => {
    writeFileSync(join(p.work, file), text);
    p.git("add", file);
    p.git("commit", "-q", "-m", message);
    p.git("push", "-q", "origin", "HEAD");
    return p.head();
  };
  // Held at its station, as the design check's walkthrough timing out held i156.
  const hold = () =>
    p.factory(
      p.root,
      "event",
      ID,
      "blocked",
      "--class",
      "spec",
      "--summary",
      "the walkthrough hit the test time limit",
      "--prevent",
      "a test limit long enough for a slowed walkthrough",
      "--detail",
      "timed out after 60 s",
      "--no-launch",
    );
  const resolve = (detail) => [
    "event",
    ID,
    "resolve",
    "--detail",
    detail,
    "--no-launch",
  ];
  const read = (file) => readFileSync(join(p.work, file), "utf8");
  return { ...p, refused, commit, hold, resolve, read };
}

// The refusal's words: names the file, says the next verdict would overwrite it, and the route.
function assertRefusal(out, file) {
  assert.ok(out.includes(file), `the refusal names ${file}:\n${out}`);
  assert.match(out, /overwrit/i, out);
  assert.match(out, /scenarios-wrong/, out);
}

test("1. resolve is refused when a commit after the adoption edits an adopted scenario, naming the file, and the item stays held", () => {
  const p = project("ci");
  p.hold();
  p.commit(A, EDITED, "Longer test limit for the walkthrough");
  const out = p.refused(p.root, ...p.resolve("raised the test limit"));
  assertRefusal(out, A);
  const i = p.state();
  assert.equal(i.station, "ci");
  assert.ok(i.waiting, "still held");
  assert.notEqual(i.history.at(-1).event, "resolve");
  // The second time, nothing has changed: refused the same way.
  assertRefusal(p.refused(p.root, ...p.resolve("again")), A);
  assert.ok(p.state().waiting, "still held");
});

test("2. resolve is accepted once the edit is reverted and the fix is made in another file", () => {
  const p = project("ci");
  p.hold();
  p.commit(A, EDITED, "Longer test limit for the walkthrough");
  p.refused(p.root, ...p.resolve("raised the test limit"));
  p.git("revert", "--no-edit", "HEAD");
  p.git("push", "-q", "origin", "HEAD");
  p.commit("config.js", "export const timeout = 240_000;\n", "Longer limit");
  assert.equal(p.read(A), "a1\n");
  p.factory(p.root, ...p.resolve("the test limit is in the config now"));
  const i = p.state();
  assert.equal(i.waiting, null);
  assert.equal(i.history.at(-1).event, "resolve");
  assert.equal(i.station, "ci");
});

test("3. fixed is refused when the CI fix edits an adopted scenario, and the item stays at ci-fix", () => {
  const p = project("ci-fix");
  const adopted = p.state().verdict.sha;
  p.commit(B, "b1\n// lint fixed here\n", "Fix lint");
  const out = p.refused(p.work, "event", ID, "fixed", "--no-launch");
  assertRefusal(out, B);
  const i = p.state();
  assert.equal(i.station, "ci-fix");
  assert.equal(i.verdict.sha, adopted);
  assert.notEqual(i.history.at(-1).event, "fixed");
});

test("4. fixed is accepted after main is merged into the branch without touching the scenario files", () => {
  const p = project("ci-fix");
  const root = (...a) =>
    execFileSync(
      "git",
      ["-c", "user.email=o@example.com", "-c", "user.name=o", ...a],
      { cwd: p.root, encoding: "utf8", stdio: "pipe" },
    );
  writeFileSync(join(p.root, "docs.md"), "# Docs\n");
  root("add", "docs.md");
  root("commit", "-q", "-m", "Docs on main");
  root("push", "-q", "origin", "main");
  p.git("fetch", "-q", "origin");
  p.git("merge", "-q", "--no-edit", "origin/main");
  p.git("push", "-q", "origin", "HEAD");
  assert.equal(p.read(A), "a1\n");
  p.factory(p.work, "event", ID, "fixed", "--no-launch");
  const i = p.state();
  assert.equal(i.station, "verify");
  assert.equal(i.history.at(-1).event, "fixed");
});

test("5. built is refused when the builder edits an adopted scenario after a verify-fail sent the item back", () => {
  const p = project("ci-fix");
  p.commit("app.js", "export const built = 2;\n", "Fix the build");
  p.factory(p.work, "event", ID, "fixed", "--no-launch");
  assert.equal(p.state().station, "verify");
  p.factory(
    p.root,
    "event",
    ID,
    "verify-fail",
    "--summary",
    "the second example fails",
    "--detail",
    "example 2 fails",
    "--no-launch",
  );
  assert.equal(p.state().station, "build");
  p.commit(B, "b1\n// made to pass\n", "Make example 2 pass");
  const out = p.refused(p.work, "event", ID, "built", "--no-launch");
  assertRefusal(out, B);
  const i = p.state();
  assert.equal(i.station, "build");
  assert.notEqual(i.history.at(-1).event, "built");
});

test("6. after scenarios-wrong, the contract's new copy is adopted at the next verdict when the branch file is untouched", () => {
  const p = project("ci-fix");
  p.factory(
    p.work,
    "event",
    ID,
    "scenarios-wrong",
    "--detail",
    "scenario a shares one factory between widths",
    "--no-launch",
  );
  assert.equal(p.state().station, "contract");
  p.writeScenario(A, "a2\n");
  p.factory(p.root, "event", ID, "contract-ok", "--no-launch");
  assert.equal(p.state().station, "verify");
  const head = p.head();
  p.save({ scenarioRun: { sha: head, passed: true } });
  p.factory(p.work, "event", ID, "verify-pass", "--no-launch");
  const i = p.state();
  assert.equal(i.station, "ci");
  assert.equal(i.waiting ?? null, null);
  assert.equal(p.read(A), "a2\n");
  assert.equal(p.git("log", "-1", "--format=%s"), ADOPTION);
  assert.equal(i.verdict.sha, p.head());
  assert.equal(p.remoteHead(), p.head());
});

test("7. a branch file changed to match the contract's stored copy doesn't refuse resolve", () => {
  const p = project("ci");
  p.hold();
  // The contract changed the stored scenario, and the branch carries the same text.
  p.writeScenario(A, "a2\n");
  p.commit(A, "a2\n", "The contract's new copy");
  p.factory(p.root, ...p.resolve("the branch has the contract's copy"));
  const i = p.state();
  assert.equal(i.waiting, null);
  assert.equal(i.history.at(-1).event, "resolve");
});

test("8. a fix in a file that isn't a scenario is accepted at fixed", () => {
  const p = project("ci-fix");
  p.commit("app.js", "export const built = 3;\n", "Fix lint");
  p.factory(p.work, "event", ID, "fixed", "--no-launch");
  const i = p.state();
  assert.equal(i.station, "verify");
  assert.equal(i.history.at(-1).event, "fixed");
});

test("9. the verdict holds the item rather than overwrite an adopted scenario the branch changed", () => {
  const p = project("ci");
  const edited = p.commit(A, EDITED, "Longer test limit for the walkthrough");
  // Reconcile sees the new commit: back to verify, where the run passes at it.
  p.factory(p.root, "event", ID, "head-moved", "--sha", edited, "--no-launch");
  assert.equal(p.state().station, "verify");
  p.save({ scenarioRun: { sha: edited, passed: true } });
  p.run(p.work, "event", ID, "verify-pass", "--no-launch");
  const i = p.state();
  assert.ok(i.waiting, "held");
  assert.equal(i.station, "verify");
  const said = JSON.stringify({ waiting: i.waiting, last: i.history.at(-1) });
  assert.ok(said.includes(A), `the hold names ${A}: ${said}`);
  // Nothing overwritten, nothing committed or pushed.
  assert.equal(p.read(A), EDITED);
  assert.equal(p.head(), edited);
  assert.equal(p.remoteHead(), edited);
  assert.equal(p.git("status", "--porcelain"), "");
});
