// Issue #711: a CI re-run with no new commit goes back to ci, not to verify and the walkthrough.
import assert from "node:assert/strict";
import { test } from "node:test";
import { apply, LIMITS, newItem, TransitionError } from "./machine.mjs";

const VERDICT = "b17263ea9d5c";
const NEW = "c0ffee12345a";
const item = (extra = {}) =>
  newItem({
    id: "i694",
    kind: "bug",
    title: "Door scanner",
    source: { issue: 694 },
    ...extra,
  });
const run = (i, ...events) =>
  events.reduce((x, e) => apply(x, typeof e === "string" ? { type: e } : e), i);
const atCi = (extra) =>
  run(
    item(extra),
    "start",
    "contract-ok",
    { type: "built", pr: 704, sha: VERDICT },
    {
      type: "verify-pass",
      sha: VERDICT,
    },
  );
const screenAtCi = () =>
  run(
    item({ screens: true, mockupAgreed: true, builderModel: "fable" }),
    "start",
    "contract-ok",
    { type: "built", pr: 704, sha: VERDICT },
    { type: "verify-pass", sha: VERDICT },
    "design-pass",
    "walkthrough-approve",
  );

test("1. fixed at the verdict's commit (a re-run) goes back to ci with the verdict kept", () => {
  const before = atCi();
  const i = run(
    before,
    { type: "ci-failed", detail: "routines.spec.ts:27" },
    { type: "fixed", sha: VERDICT },
  );
  assert.equal(i.station, "ci");
  assert.equal(i.waiting, null);
  assert.deepEqual(i.verdict, before.verdict);
});

test("2. the history says it was a re-run, at ci", () => {
  const i = run(atCi(), "ci-failed", { type: "fixed", sha: VERDICT });
  const last = i.history.at(-1);
  assert.equal(last.event, "fixed");
  assert.equal(last.station, "ci");
  assert.match(String(last.detail ?? ""), /re-?run/i);
});

test("3. the re-run passing merges with no second verify", () => {
  const i = run(
    atCi(),
    "ci-failed",
    { type: "fixed", sha: VERDICT },
    { type: "ci-passed", sha: VERDICT },
  );
  assert.equal(i.station, "merge");
  assert.equal(i.history.filter((h) => h.station === "verify").length, 1);
  // A CI failure is trouble: the merged item waits at retro (README.md, "Retros").
  assert.equal(run(i, { type: "merged", sha: VERDICT }).station, "retro");
});

test("4. a screen item re-run skips the design check and a second walkthrough (the i694 replay)", () => {
  const i = run(screenAtCi(), "ci-failed", { type: "fixed", sha: VERDICT });
  assert.equal(i.station, "ci");
  assert.equal(i.waiting, null);
  assert.equal(i.verdict.sha, VERDICT);
  const done = run(
    i,
    { type: "ci-passed", sha: VERDICT },
    { type: "merged", sha: VERDICT },
  );
  // A CI failure is trouble: the merged item waits at retro (README.md, "Retros").
  assert.equal(done.station, "retro");
  assert.equal(
    done.history.filter((h) => h.event === "walkthrough-ready").length,
    1,
  );
  assert.equal(done.history.filter((h) => h.station === "design").length, 1);
});

test("5. after a re-run, a fix at a new commit still goes to verify with the verdict cleared", () => {
  const rerun = run(atCi(), "ci-failed", { type: "fixed", sha: VERDICT });
  assert.equal(rerun.station, "ci");
  const i = run(rerun, "ci-failed", { type: "fixed", sha: NEW });
  assert.equal(i.station, "verify");
  assert.equal(i.verdict, null);
});

test("6. fixed with no commit named is treated as new (verify); a named verdict commit is a re-run (ci)", () => {
  const unnamed = run(atCi(), "ci-failed", "fixed");
  assert.equal(unnamed.station, "verify");
  assert.equal(unnamed.verdict, null);
  assert.equal(
    run(atCi(), "ci-failed", { type: "fixed", sha: VERDICT }).station,
    "ci",
  );
});

test("7. a conflict fixed with a merge commit goes to verify, even after a re-run", () => {
  const rerun = run(atCi(), "ci-failed", { type: "fixed", sha: VERDICT });
  assert.equal(rerun.station, "ci");
  const i = run(rerun, { type: "conflict" }, { type: "fixed", sha: NEW });
  assert.equal(i.station, "verify");
  assert.equal(i.verdict, null);
});

test("8. a re-run still counts as a CI fix", () => {
  const i = run(atCi(), "ci-failed", { type: "fixed", sha: VERDICT });
  assert.equal(i.station, "ci");
  assert.equal(i.ciFixes, 1);
});

test("9. the second time: re-runs count up, and past the limit the owner decides", () => {
  let i = atCi();
  for (let n = 1; n <= LIMITS.ciFixes; n++) {
    i = run(i, "ci-failed", { type: "fixed", sha: VERDICT });
    assert.equal(i.station, "ci");
    assert.equal(i.ciFixes, n);
    assert.equal(i.verdict.sha, VERDICT);
  }
  i = run(i, "ci-failed");
  assert.equal(i.station, "ci");
  assert.match(i.waiting.reason, /stuck/);
});

test("10. CI green on another commit after a re-run still sends it to verify", () => {
  const i = run(
    atCi(),
    "ci-failed",
    { type: "fixed", sha: VERDICT },
    { type: "ci-passed", sha: NEW },
  );
  assert.equal(i.station, "verify");
  assert.equal(i.verdict, null);
});

test("11. once back at ci after a re-run, a second fixed is refused", () => {
  const i = run(atCi(), "ci-failed", { type: "fixed", sha: VERDICT });
  assert.equal(i.station, "ci");
  assert.throws(
    () => apply(i, { type: "fixed", sha: VERDICT }),
    TransitionError,
  );
});
