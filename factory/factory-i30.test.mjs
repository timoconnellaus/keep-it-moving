// Issue #30: when the hidden scenarios themselves are wrong, the verifier (or the CI fixer) sends
// the item back to the contract with the finding; the build is kept, and after contract-ok the
// item goes straight back to verify. It doesn't use up the verifier's returns.
import assert from "node:assert/strict";
import { test } from "node:test";
import { apply, LIMITS, newItem, TransitionError } from "./machine.mjs";

const SHA = "b17263ea9d5c";
const FINDING =
  "1. scenario 3 asserts a `total` field the issue never agreed; 2. scenario 5 doesn't typecheck";

const item = (extra = {}) =>
  newItem({
    id: "i30",
    kind: "factory",
    title: "Scenarios wrong",
    source: { issue: 30 },
    ...extra,
  });
const run = (i, ...events) =>
  events.reduce((x, e) => apply(x, typeof e === "string" ? { type: e } : e), i);
const toVerify = (extra) =>
  run(
    item(extra),
    { type: "start", branch: "factory/i30", worktree: "/w/i30" },
    "contract-ok",
    { type: "built", pr: 31, sha: SHA },
  );
const wrong = (detail = FINDING) => ({ type: "scenarios-wrong", detail });

test("1. Given an item at verify, when the verifier sends scenarios-wrong with its finding, then it moves to contract with the finding as the reason it was called", () => {
  const i = run(toVerify(), wrong());
  assert.equal(i.station, "contract");
  assert.equal(i.waiting, null, "not held for the owner: the contract runs");
  const last = i.history.at(-1);
  assert.equal(last.event, "scenarios-wrong");
  assert.equal(last.station, "contract");
  assert.equal(last.detail, FINDING);
});

test("2. Given an item sent back to the contract by scenarios-wrong, when the contract sends contract-ok, then it goes straight back to verify, not build", () => {
  const i = run(toVerify(), wrong(), {
    type: "contract-ok",
    detail: "9 scenarios",
  });
  assert.equal(i.station, "verify");
  assert.equal(i.waiting, null);
  assert.equal(i.history.at(-1).event, "contract-ok");
  assert.equal(i.history.at(-1).station, "verify");
});

test("3. Given an item sent back to the contract, then its build is kept: the same PR and branch, and no build station on the way back", () => {
  const before = toVerify();
  const i = run(before, wrong(), "contract-ok");
  assert.equal(i.pr, 31);
  assert.equal(i.branch, "factory/i30");
  assert.equal(i.worktree, "/w/i30");
  const after = i.history.slice(before.history.length);
  assert.deepEqual(
    after.map((h) => h.station),
    ["contract", "verify"],
  );
});

test("4. Given a verifier that has used up its returns, when it sends scenarios-wrong, then the item still goes to the contract and its count of returns is unchanged", () => {
  let i = toVerify();
  for (let n = 0; n < LIMITS.bounces; n++)
    i = run(i, { type: "verify-fail", detail: `return ${n}` }, "built");
  assert.equal(i.bounces, LIMITS.bounces);
  i = run(i, wrong());
  assert.equal(i.station, "contract");
  assert.equal(i.waiting, null);
  assert.equal(i.bounces, LIMITS.bounces);
  i = run(i, "contract-ok");
  assert.equal(i.station, "verify");
  assert.equal(i.bounces, LIMITS.bounces);
});

test("5. Given a fresh item, when it goes to the contract and back, then it has no verifier returns counted", () => {
  const i = run(toVerify(), wrong(), "contract-ok");
  assert.equal(i.bounces, 0);
});

test("6. Given an item at ci-fix, when the CI fixer sends scenarios-wrong, then it goes to the contract, and after contract-ok back to verify", () => {
  let i = run(
    toVerify(),
    { type: "verify-pass", sha: SHA },
    { type: "ci-failed", detail: "the scenario test doesn't typecheck" },
  );
  assert.equal(i.station, "ci-fix");
  i = run(i, wrong("scenario 2 doesn't typecheck: `Foo` has no `bar`"));
  assert.equal(i.station, "contract");
  assert.equal(i.waiting, null);
  assert.equal(
    i.history.at(-1).detail,
    "scenario 2 doesn't typecheck: `Foo` has no `bar`",
  );
  i = run(i, "contract-ok");
  assert.equal(i.station, "verify");
  assert.equal(i.pr, 31);
  assert.equal(i.bounces, 0);
});

test("7. Given a screen item whose mockup was agreed in the mockup station, when the scenarios go back to the contract, then contract-ok returns it to verify, not to the mockup", () => {
  let i = run(
    item({ screens: true }),
    { type: "start", branch: "factory/i30", worktree: "/w/i30" },
    "contract-ok",
  );
  assert.equal(i.station, "mockup");
  i = run(i, "mockup-approve", { type: "built", pr: 31, sha: SHA }, wrong());
  assert.equal(i.station, "contract");
  i = run(i, "contract-ok");
  assert.equal(i.station, "verify");
});

test("8. Given an item at a station with nothing built to check (queued, contract, build), when scenarios-wrong is sent, then it is refused", () => {
  // The event exists: from verify it goes to the contract.
  assert.equal(run(toVerify(), wrong()).station, "contract");
  const queued = item();
  const contract = run(item(), "start");
  const build = run(item(), "start", "contract-ok");
  for (const i of [queued, contract, build])
    assert.throws(
      () => apply(i, wrong()),
      TransitionError,
      `refused at ${i.station}`,
    );
});

test("9. Given an item done or dropped, when scenarios-wrong is sent, then it is refused", () => {
  const done = run(
    toVerify(),
    { type: "verify-pass", sha: SHA },
    { type: "ci-passed", sha: SHA },
    { type: "merged", sha: SHA },
  );
  assert.equal(done.station, "done");
  const dropped = run(toVerify(), "drop");
  // The event exists: from verify it goes to the contract.
  assert.equal(run(toVerify(), wrong()).station, "contract");
  for (const i of [done, dropped])
    assert.throws(() => apply(i, wrong()), TransitionError);
});

test("10. Given an item whose scenarios were fixed once, when the verifier finds them wrong a second time, then it goes back to the contract again and back to verify after it", () => {
  let i = run(toVerify(), wrong("first"), "contract-ok");
  i = run(i, wrong("second"));
  assert.equal(i.station, "contract");
  assert.equal(i.history.at(-1).detail, "second");
  i = run(i, "contract-ok");
  assert.equal(i.station, "verify");
  assert.equal(i.bounces, 0);
});

test("11. Given an item returned to verify by the contract, when the verifier then fails the build, then it goes to the builder as usual, counted as one return", () => {
  const i = run(toVerify(), wrong(), "contract-ok", {
    type: "verify-fail",
    detail: "1. the build misses example 4",
  });
  assert.equal(i.station, "build");
  assert.equal(i.bounces, 1);
});

test("12. Given a new item at the contract for the first time, when the contract sends contract-ok, then it still goes to build", () => {
  const i = run(item(), "start", "contract-ok");
  assert.equal(i.station, "build");
  // And a later item's first contract isn't affected by another's return trip.
  run(toVerify(), wrong(), "contract-ok");
  assert.equal(
    run(item({ id: "i31" }), "start", "contract-ok").station,
    "build",
  );
});
