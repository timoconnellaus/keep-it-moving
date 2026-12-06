// Issue #30: a built item goes back to the contract when its hidden scenarios are wrong, keeps
// its build, and returns straight to verify.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  apply,
  LIMITS,
  newItem,
  role,
  TransitionError,
  troubles,
} from "./machine.mjs";

const SHA = "b17263ea9d5c";
const NEW = "c0ffee12345a";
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
const atVerify = (extra) =>
  run(item(extra), "start", "contract-ok", {
    type: "built",
    pr: 31,
    sha: SHA,
  });
const atCiFix = () =>
  run(
    atVerify(),
    { type: "verify-pass", sha: SHA },
    { type: "ci-failed", detail: "tests/factory-i30.test.ts:12" },
  );
const WRONG = {
  type: "scenarios-wrong",
  detail: "scenario 3 asserts a `status` field the examples never agreed",
};

test("1. the verifier's scenarios-wrong moves the item to the contract, with the finding", () => {
  const i = run(atVerify(), WRONG);
  assert.equal(i.station, "contract");
  assert.equal(i.waiting, null);
  assert.equal(role(i), "contract");
  const last = i.history.at(-1);
  assert.equal(last.event, "scenarios-wrong");
  assert.equal(last.station, "contract");
  assert.equal(last.detail, WRONG.detail);
});

test("2. the build is kept: PR and branch stay", () => {
  const before = atVerify({});
  const i = run({ ...before, branch: "factory/i30" }, WRONG);
  assert.equal(i.pr, 31);
  assert.equal(i.branch, "factory/i30");
});

test("3. it doesn't use up the verifier's returns", () => {
  const i = run(atVerify(), WRONG, "contract-ok");
  assert.equal(i.bounces, 0);
  const bounced = run(i, { type: "verify-fail", detail: "x" });
  assert.equal(bounced.bounces, 1);
  assert.equal(bounced.station, "build");
});

test("4. contract-ok from there returns to verify, not build", () => {
  const i = run(atVerify(), WRONG, {
    type: "contract-ok",
    detail: "scenario 3 fixed",
  });
  assert.equal(i.station, "verify");
  assert.equal(i.waiting, null);
  assert.equal(role(i), "verifier");
  assert.equal(i.history.at(-1).event, "contract-ok");
  assert.equal(i.history.at(-1).station, "verify");
});

test("5. a screen item without an agreed mockup still returns to verify, not mockup", () => {
  const i = run(
    item({ screens: true }),
    "start",
    "contract-ok",
    "mockup-ready",
    "mockup-approve",
    { type: "built", pr: 31, sha: SHA },
    WRONG,
    "contract-ok",
  );
  assert.equal(i.station, "verify");
});

test("6. the return is used once: a later contract-ok goes the usual way", () => {
  const i = run(atVerify(), WRONG, "contract-ok");
  assert.ok(!i.contractReturn);
  // A fresh contract (after a drop and restart, say) is not sent to verify.
  const fresh = run(item(), "start", "contract-ok");
  assert.equal(fresh.station, "build");
});

test("7. the old verdict and scenario run don't stand: verify must run the new scenarios", () => {
  const withRun = { ...atVerify(), scenarioRun: { sha: SHA, passed: true } };
  const i = run(withRun, WRONG);
  assert.equal(i.verdict, null);
  assert.equal(i.scenarioRun, null);
  const back = run(i, "contract-ok", { type: "verify-pass", sha: SHA });
  assert.equal(back.station, "ci");
  assert.equal(back.verdict.sha, SHA);
});

test("8. the CI fixer may send it from ci-fix, and it comes back to verify", () => {
  const i = run(atCiFix(), WRONG);
  assert.equal(i.station, "contract");
  assert.equal(i.verdict, null);
  assert.equal(i.ciFixes, 1);
  const back = run(i, "contract-ok");
  assert.equal(back.station, "verify");
});

test("9. it is refused at any other station", () => {
  for (const at of [
    item(),
    run(item(), "start"),
    run(item(), "start", "contract-ok"),
    run(atVerify(), { type: "verify-pass", sha: SHA }),
  ])
    assert.throws(() => apply(at, WRONG), TransitionError);
});

test("10. a repeat count from the verifier's last return is cleared", () => {
  const i = run(
    atVerify(),
    { type: "verify-fail", detail: "a", repeat: true },
    { type: "built", sha: NEW },
  );
  assert.equal(i.repeats, 1);
  assert.equal(apply(i, WRONG).repeats, 0);
  assert.equal(i.bounces, 1);
});

test("11. contract-drift from there holds the item for the owner at the contract", () => {
  const i = run(atVerify(), WRONG, {
    type: "contract-drift",
    detail: "the finding needs an example nobody agreed",
  });
  assert.equal(i.station, "contract");
  assert.match(i.waiting.reason, /spec drift/);
});

test("12. the retro hears about it, and up to the limit they don't hold the item", () => {
  let i = atVerify();
  for (let n = 0; n < LIMITS.scenariosWrong; n++)
    i = run(i, WRONG, "contract-ok");
  assert.equal(i.station, "verify");
  assert.equal(i.waiting, null);
  assert.equal(i.scenariosWrong, LIMITS.scenariosWrong);
  assert.ok(troubles(i).some((t) => /scenarios were wrong/.test(t)));
});

test("13. #301 example 8: after two, a third scenarios-wrong holds the item for the coordinator (spec) instead of returning it", () => {
  assert.equal(LIMITS.scenariosWrong, 2);
  const twice = run(atVerify(), WRONG, "contract-ok", WRONG, "contract-ok");
  assert.equal(twice.station, "verify");
  const i = run(twice, WRONG);
  assert.equal(i.station, "verify", "not back at the contract");
  assert.equal(i.waiting?.class, "spec");
  assert.match(i.waiting.reason, /found wrong 3 times/);
  assert.equal(i.scenariosWrong, 3);
  const last = i.history.at(-1);
  assert.equal(last.event, "scenarios-wrong");
  assert.equal(last.hold, true);
  assert.equal(last.detail, WRONG.detail);
});

test("14. #301 example 8: the third from the CI fixer holds too", () => {
  const twice = run(atCiFix(), WRONG, "contract-ok", WRONG, "contract-ok");
  const i = run(
    run(
      twice,
      { type: "verify-pass", sha: SHA },
      { type: "ci-failed", detail: "x" },
    ),
    WRONG,
  );
  assert.equal(i.station, "ci-fix");
  assert.equal(i.waiting?.class, "spec");
});
