import assert from "node:assert/strict";
import { test } from "node:test";
import {
  apply,
  DECISION_EVENTS,
  decisionOptions,
  LIMITS,
  NEEDS_SUMMARY,
  newItem,
  noteLast,
  order,
  role,
  TransitionError,
  troubles,
  verifierModel,
} from "./machine.mjs";

const SHA = "a1b2c3d";
const SHA2 = "e4f5a6b";
const step = (extra = {}) =>
  newItem({
    id: "s91-2",
    kind: "step",
    title: "Setup at install",
    source: { stage: 91, step: 2 },
    ...extra,
  });
const run = (item, ...events) =>
  events.reduce(
    (i, e) => apply(i, typeof e === "string" ? { type: e } : e),
    item,
  );
const toVerify = (extra) => run(step(extra), "start", "contract-ok", "built");

test("a clean item goes from queued to done", () => {
  const i = run(
    toVerify(),
    { type: "verify-pass", sha: SHA },
    { type: "ci-passed", sha: SHA },
    { type: "merged", sha: SHA },
  );
  assert.equal(i.station, "done");
  assert.equal(i.verdict.sha, SHA);
  assert.equal(i.bounces, 0);
});

test("drift holds the item for the owner at the contract", () => {
  const i = run(step(), "start", {
    type: "contract-drift",
    detail: "predates ADR 1160",
  });
  assert.equal(i.station, "contract");
  assert.match(i.waiting.reason, /ADR 1160/);
  assert.equal(apply(i, { type: "resolve" }).waiting, null);
});

test("past its budget the verifier holds the item for the owner", () => {
  let i = toVerify();
  for (let n = 1; n <= LIMITS.bounces; n++) {
    i = run(i, "verify-fail");
    assert.equal(i.station, "build");
    i = run(i, "built");
  }
  i = run(i, "verify-fail");
  assert.equal(i.station, "verify");
  assert.match(i.waiting.reason, /stuck/);
});

test("a verdict needs a commit", () => {
  assert.throws(
    () => apply(toVerify(), { type: "verify-pass" }),
    TransitionError,
  );
});

test("CI green on a commit the verifier never saw sends it back to verify", () => {
  const i = run(
    toVerify(),
    { type: "verify-pass", sha: SHA },
    { type: "ci-passed", sha: SHA2 },
  );
  assert.equal(i.station, "verify");
  assert.equal(i.verdict, null);
});

test("a CI fix is verified again, and the fourth failure waits for the owner", () => {
  let i = run(toVerify(), { type: "verify-pass", sha: SHA });
  for (let n = 1; n <= LIMITS.ciFixes; n++) {
    i = run(i, "ci-failed");
    assert.equal(i.station, "ci-fix");
    const fix = `${SHA2}${n}`;
    i = run(i, { type: "fixed", sha: fix });
    assert.equal(i.station, "verify");
    assert.equal(i.verdict, null);
    i = run(i, { type: "verify-pass", sha: fix });
  }
  i = run(i, "ci-failed");
  assert.equal(i.station, "ci");
  assert.match(i.waiting.reason, /stuck/);
});

test("a CI re-run with no new commit goes back to ci with the verdict kept", () => {
  const atFix = run(toVerify(), { type: "verify-pass", sha: SHA }, "ci-failed");
  const rerun = apply(atFix, { type: "fixed", sha: SHA });
  assert.equal(rerun.station, "ci");
  assert.equal(rerun.verdict.sha, SHA);
  assert.equal(rerun.ciFixes, 1);
  assert.equal(rerun.history.at(-1).event, "fixed");
  assert.equal(run(rerun, { type: "ci-passed", sha: SHA }).station, "merge");
  const fix = apply(atFix, { type: "fixed", sha: SHA2 });
  assert.equal(fix.station, "verify");
  assert.equal(fix.verdict, null);
  // A conflict resolved by merging main sends no commit it knows: verified again.
  assert.equal(apply(atFix, { type: "fixed" }).station, "verify");
});

test("a new commit after the verdict means verifying again", () => {
  const i = run(
    toVerify(),
    { type: "verify-pass", sha: SHA },
    { type: "head-moved", sha: SHA2 },
  );
  assert.equal(i.station, "verify");
  assert.equal(
    run(
      toVerify(),
      { type: "verify-pass", sha: SHA },
      { type: "head-moved", sha: SHA },
    ).station,
    "ci",
  );
});

test("a screen item goes through the design check and the owner's walkthrough", () => {
  let i = run(
    toVerify({ screens: true, builderModel: "fable", mockupAgreed: true }),
    {
      type: "verify-pass",
      sha: SHA,
    },
  );
  assert.equal(i.station, "design");
  assert.equal(i.verdict.model, "opus");
  i = run(i, "design-pass");
  assert.equal(i.station, "walkthrough");
  assert.equal(i.waiting.reason, "watch the walkthrough");
  const back = run(i, {
    type: "walkthrough-comment",
    detail: "0:42 the empty state",
  });
  assert.equal(back.station, "build");
  assert.equal(back.ownerRework, 1);
  assert.equal(run(i, "walkthrough-approve").station, "ci");
});

test("the verifier is the other model from the builder", () => {
  assert.equal(verifierModel({ builderModel: "opus" }), "fable");
  assert.equal(verifierModel({ builderModel: "fable" }), "opus");
});

test("order: bugs, factory fixes, urgent, the owner's ranking, then stage number", () => {
  const mk = (id, kind, source, urgent = false) => ({
    ...newItem({ id, kind, title: id, source }),
    urgent,
  });
  const items = [
    mk("s30-6", "step", { stage: 30, step: 6 }),
    mk("s91-2", "step", { stage: 91, step: 2 }),
    mk("s29-6", "step", { stage: 29, step: 6 }),
    mk("s36-2", "step", { stage: 36, step: 2 }, true),
    mk("f1", "factory"),
    mk("b702", "bug", { issue: 702 }),
  ];
  assert.deepEqual(
    order(items, [91]).map((i) => i.id),
    ["b702", "f1", "s36-2", "s91-2", "s29-6", "s30-6"],
  );
});

test("order: issues that tie go oldest issue first, whatever order they came in", () => {
  const mk = (n, kind, urgent = false) => ({
    ...newItem({ id: `i${n}`, kind, title: `i${n}`, source: { issue: n } }),
    urgent,
  });
  const items = [
    mk(160, "change"),
    mk(158, "factory"),
    mk(157, "change"),
    mk(155, "factory"),
    mk(159, "bug"),
    mk(150, "change", true),
    mk(154, "bug"),
    mk(149, "change"),
  ];
  assert.deepEqual(
    order(items).map((i) => i.id),
    ["i154", "i159", "i155", "i158", "i150", "i149", "i157", "i160"],
  );
  assert.deepEqual(
    order([...items].reverse()).map((i) => i.id),
    ["i154", "i159", "i155", "i158", "i150", "i149", "i157", "i160"],
  );
});

test("order: a private brief tied among issues doesn't let a newer issue go first", () => {
  const issue = (n) =>
    newItem({
      id: `i${n}`,
      kind: "factory",
      title: `i${n}`,
      source: { issue: n },
    });
  const brief = (id) =>
    newItem({ id, kind: "factory", title: id, source: { brief: true } });
  const ids = (xs) => order(xs).map((i) => i.id);
  assert.deepEqual(ids([issue(5), brief("p1"), issue(3)]), ["i3", "p1", "i5"]);
  assert.deepEqual(ids([issue(3), brief("p1"), issue(5)]), ["i3", "p1", "i5"]);
  const many = [issue(9), brief("p1"), issue(7), brief("p2"), issue(3)];
  assert.deepEqual(ids(many), ["i3", "p1", "i7", "p2", "i9"]);
  assert.deepEqual(ids([...many].reverse()), ["i3", "p2", "i7", "p1", "i9"]);
  const issues = ids(many).filter((id) => id.startsWith("i"));
  assert.deepEqual(issues, ["i3", "i7", "i9"]);
});

test("role follows the station", () => {
  assert.equal(role({ station: "contract" }), "contract");
  assert.equal(role({ station: "build" }), "builder");
  assert.equal(role({ station: "ci-fix" }), "ci-fixer");
  assert.equal(role({ station: "ci" }), "idle");
});

test("a screen item without an agreed mockup is designed first, and the owner agrees it", () => {
  let i = run(
    step({ screens: true, builderModel: "fable" }),
    "start",
    "contract-ok",
  );
  assert.equal(i.station, "mockup");
  assert.equal(role(i), "designer");
  i = run(i, { type: "mockup-ready", detail: "3 options, picked B" });
  assert.equal(i.waiting.reason, "agree the mockup");
  const changed = run(i, {
    type: "mockup-change",
    detail: "too dense on the phone",
  });
  assert.equal(changed.station, "mockup");
  assert.equal(changed.designRework, 1);
  i = run(i, "mockup-approve");
  assert.equal(i.station, "build");
  assert.equal(i.mockupAgreed, true);
});

test("a screen item whose mockup was agreed at intake goes straight to build", () => {
  const i = run(
    { ...step({ screens: true }), mockupAgreed: true },
    "start",
    "contract-ok",
  );
  assert.equal(i.station, "build");
});

test("a session that can't finish holds the item for the owner, saying why", () => {
  const i = run(toVerify(), {
    type: "blocked",
    class: "product",
    detail: "the failure is in a test",
  });
  assert.equal(i.station, "verify");
  assert.match(i.waiting.reason, /blocked: the failure is in a test/);
  assert.equal(i.waiting.class, "product");
  assert.throws(
    () => run(toVerify(), { type: "blocked", detail: "no class" }),
    /--class factory\|spec\|product/,
  );
  assert.equal(apply(i, { type: "resolve" }).waiting, null);
});

test("a clean item has no troubles; one with a bounce, a CI fix or a block has them", () => {
  const clean = run(
    toVerify(),
    { type: "verify-pass", sha: SHA },
    { type: "ci-passed", sha: SHA },
    { type: "merged", sha: SHA },
  );
  assert.deepEqual(troubles(clean), []);
  const rough = run(
    toVerify(),
    { type: "verify-fail", detail: "1. missing test" },
    "built",
    { type: "verify-pass", sha: SHA },
    { type: "ci-failed", sha: SHA },
    { type: "blocked", class: "spec", detail: "the test is wrong" },
  );
  assert.deepEqual(troubles(rough), [
    "1 verifier bounce",
    "1 CI fix",
    "a session was blocked 1 time(s)",
  ]);
});

test("a PR that conflicts with main goes to the CI fixer, on its own count", () => {
  const atCi = run(toVerify(), { type: "verify-pass", sha: SHA });
  const i = apply(atCi, { type: "conflict", detail: "conflicts with main" });
  assert.equal(i.station, "ci-fix");
  assert.equal(i.conflicts, 1);
  assert.equal(i.ciFixes, 0);
  assert.equal(role(i), "ci-fixer");
  let j = atCi;
  for (let k = 0; k < LIMITS.conflicts; k++)
    j = run(apply(j, { type: "conflict" }), "fixed", {
      type: "verify-pass",
      sha: SHA,
    });
  const stuck = apply(j, { type: "conflict" });
  assert.match(stuck.waiting.reason, /conflicted with main/);
});

test("a PR on which no CI runs waits for the owner", () => {
  const atCi = run(toVerify(), { type: "verify-pass", sha: SHA });
  const i = apply(atCi, {
    type: "ci-silent",
    detail: "no check started in 31 min",
  });
  assert.equal(i.station, "ci");
  assert.match(i.waiting.reason, /no CI/);
});

// A screens item at the design check, after the verifier passed it.
const toDesign = () =>
  run(toVerify({ screens: true, builderModel: "fable", mockupAgreed: true }), {
    type: "verify-pass",
    sha: SHA,
  });
const verifyAgain = (i) => run(i, "built", { type: "verify-pass", sha: SHA });

test("the design check has its own budget: the verifier's returns don't use it up", () => {
  let i = run(
    toVerify({ screens: true, builderModel: "fable", mockupAgreed: true }),
  );
  for (let n = 0; n < LIMITS.bounces; n++)
    i = run(i, { type: "verify-fail", detail: "x" }, "built");
  i = run(i, { type: "verify-pass", sha: SHA });
  assert.equal(i.station, "design");
  i = run(i, { type: "design-fail", detail: "raw date" });
  assert.equal(i.station, "build");
  assert.equal(i.waiting, null);
  assert.equal(i.designBounces, 1);
  assert.equal(i.bounces, LIMITS.bounces);
});

test("past its budget the design check holds the item, saying it was the design check", () => {
  let i = toDesign();
  for (let n = 0; n < LIMITS.designBounces; n++)
    i = verifyAgain(run(i, { type: "design-fail", detail: "y" }));
  i = run(i, {
    type: "design-fail",
    detail: "the card prints a raw timestamp",
  });
  assert.equal(i.station, "design");
  assert.equal(
    i.waiting.reason,
    `stuck: the design check sent it back ${LIMITS.designBounces + 1} times`,
  );
  assert.ok(
    troubles(i).some((t) => t.startsWith("the design check sent it back")),
  );
});

test("the owner sends a held item back to the builder, counted apart from the checks' limits", () => {
  let i = toDesign();
  for (let n = 0; n <= LIMITS.designBounces; n++) {
    i = run(i, { type: "design-fail", detail: "z" });
    if (!i.waiting) i = verifyAgain(i);
  }
  assert.ok(i.waiting);
  i = run(i, { type: "owner-send-back", detail: "fix the date" });
  assert.equal(i.station, "build");
  assert.equal(i.waiting, null);
  assert.equal(i.ownerSendBacks, 1);
  assert.equal(i.history.at(-1).event, "owner-send-back");
  assert.ok(troubles(i).includes("the owner sent it back 1 time(s)"));
  assert.throws(() => run(i, "owner-send-back"), TransitionError);
});

test("the owner passes the design check: on to the walkthrough, held to watch it", () => {
  let i = toDesign();
  assert.throws(() => run(i, "owner-pass-design"), TransitionError);
  for (let n = 0; n <= LIMITS.designBounces; n++) {
    i = run(i, { type: "design-fail", detail: "z" });
    if (!i.waiting) i = verifyAgain(i);
  }
  i = run(i, { type: "owner-pass-design", detail: "it's fine" });
  assert.equal(i.station, "walkthrough");
  assert.equal(i.waiting.reason, "watch the walkthrough");
});

test("a held item's choices: send back and pass the design check only where they apply", () => {
  assert.deepEqual(decisionOptions(toDesign()), []);
  let i = toDesign();
  for (let n = 0; n <= LIMITS.designBounces; n++) {
    i = run(i, { type: "design-fail", detail: "z" });
    if (!i.waiting) i = verifyAgain(i);
  }
  // Stuck is the factory's to fix: no decision for the owner until it is reclassed as theirs.
  assert.equal(i.waiting.class, "factory");
  assert.deepEqual(decisionOptions(i), []);
  i = run(i, { type: "reclass", class: "product" });
  const options = decisionOptions(i);
  assert.deepEqual(
    options.map((o) => o.id),
    ["send-back", "pass-design", "retry", "drop"],
  );
  assert.equal(options.find((o) => o.primary).id, "send-back");
  for (const o of options) assert.ok(DECISION_EVENTS[o.id], o.id);
  // Held at the contract (drift): nothing built, so nothing to send back.
  const drift = run(
    step(),
    "start",
    { type: "contract-drift", detail: "spec moved" },
    { type: "reclass", class: "product" },
  );
  assert.deepEqual(
    decisionOptions(drift).map((o) => o.id),
    ["retry", "drop"],
  );
  assert.equal(
    decisionOptions(drift).find((o) => o.primary).label,
    "Run the contract again",
  );
});

test("a finding back unfixed twice in a row holds the item, well before the budget", () => {
  let i = run(
    toVerify(),
    { type: "verify-fail", detail: "1. the total is wrong" },
    "built",
  );
  i = run(i, { type: "verify-fail", repeat: true, detail: "1 again" }, "built");
  assert.equal(i.station, "verify");
  assert.equal(i.repeats, 1);
  i = run(i, { type: "verify-fail", repeat: true, detail: "1 still" });
  assert.equal(i.station, "verify");
  assert.equal(
    i.waiting.reason,
    "stuck: the verifier found the same thing 3 times in a row",
  );
  assert.equal(i.bounces, 3);
});

test("a new finding between repeats, or a pass, starts the count again", () => {
  let i = run(toVerify(), { type: "verify-fail", repeat: true }, "built");
  i = run(i, { type: "verify-fail" }, "built");
  i = run(i, { type: "verify-fail", repeat: true }, "built");
  assert.equal(i.waiting, null);
  assert.equal(i.repeats, 1);
  i = run({ ...i, screens: true }, { type: "verify-pass", sha: SHA });
  assert.equal(i.repeats, 0);
  i = run(i, { type: "design-fail", repeat: true });
  assert.equal(i.station, "build");
});

test("each check may send an item back ten times; the eleventh holds it", () => {
  assert.equal(LIMITS.bounces, 10);
  assert.equal(LIMITS.designBounces, 10);
  let i = toVerify();
  for (let n = 0; n < 10; n++) i = run(i, { type: "verify-fail" }, "built");
  assert.equal(i.waiting, null);
  i = run(i, { type: "verify-fail" });
  assert.equal(i.waiting.reason, "stuck: the verifier sent it back 11 times");
});

test("noteLast adds facts to the event just logged, leaving out empty ones", () => {
  const i = run(toVerify(), { type: "verify-fail", detail: "1. x" });
  const noted = noteLast(i, {
    summary: "A total is wrong.",
    factory: undefined,
    issue: null,
  });
  assert.equal(noted.history.at(-1).summary, "A total is wrong.");
  assert.equal(noted.history.at(-1).detail, "1. x");
  assert.equal("factory" in noted.history.at(-1), false);
  assert.equal(noteLast(i, { summary: "" }), i);
  assert.deepEqual(NEEDS_SUMMARY, ["verify-fail", "design-fail", "blocked"]);
});

test("contract-ok keeps the contract's tag of the work; a return from scenarios-wrong keeps it unless it gives a new one", () => {
  const work = { kind: "routine", size: "normal" };
  const i = run(step(), "start", { type: "contract-ok", work });
  assert.deepEqual(i.work, work);
  assert.equal(i.station, "build");
  const back = run(
    i,
    "built",
    { type: "scenarios-wrong", detail: "scenario 2" },
    "contract-ok",
  );
  assert.equal(back.station, "verify");
  assert.deepEqual(back.work, work);
  assert.equal(run(step(), "start", "contract-ok").work, undefined);
});

test("CI fix rounds: after the limit without CI passing, no next fixer; CI passing starts the count again; a resolve allows another set", () => {
  assert.equal(LIMITS.ciFixes, 2);
  const fail = { type: "ci-failed", fixRounds: 2 };
  let i = run(toVerify(), { type: "verify-pass", sha: SHA });
  for (let n = 1; n <= 2; n++) {
    i = run(
      i,
      fail,
      { type: "fixed", sha: `${SHA2}${n}` },
      {
        type: "verify-pass",
        sha: `${SHA2}${n}`,
      },
    );
    assert.equal(i.ciRounds, n);
  }
  const held = run(i, fail);
  assert.equal(held.station, "ci");
  assert.equal(held.waiting.reason, "stuck: CI failed after 2 fix rounds");
  assert.equal(held.waiting.class, "factory");
  // A project's own limit comes on the event.
  assert.equal(run(i, { ...fail, fixRounds: 3 }).station, "ci-fix");
  // Resolved: another set of rounds.
  const again = run(
    held,
    { type: "resolve", detail: "main fixed the flake" },
    fail,
  );
  assert.equal(again.station, "ci-fix");
  assert.equal(again.ciRounds, 1);
  // CI passing (on any commit) resets the rounds, not the item's total.
  const passed = run(
    toVerify(),
    { type: "verify-pass", sha: SHA },
    fail,
    { type: "fixed", sha: SHA2 },
    { type: "verify-pass", sha: SHA2 },
    { type: "ci-passed", sha: "0000000" },
  );
  assert.equal(passed.ciRounds, 0);
  assert.equal(passed.ciFixes, 1);
});

test("an item dropped before it started has no troubles; one dropped after it started, or blocked while queued, has them", () => {
  const queued = newItem({
    id: "i93",
    kind: "bug",
    title: "A bug",
    source: { issue: 93 },
  });
  const drop = { type: "drop", detail: "#93 is already closed" };
  assert.deepEqual(troubles(run(queued, drop)), []);
  assert.deepEqual(troubles(run(queued, "start", drop)), [
    "the item was dropped",
  ]);
  const blocked = run(
    queued,
    { type: "blocked", class: "spec", detail: "unclear", summary: "unclear" },
    drop,
  );
  assert.ok(
    troubles(blocked).some((t) => t.startsWith("a session was blocked")),
    String(troubles(blocked)),
  );
});

test("spec-waits sends a stage step back to queued with no hold, from queued or from the contract without a PR", () => {
  const detail = "waits on 39.4";
  const queued = run(step(), { type: "spec-waits", detail });
  assert.equal(queued.station, "queued");
  assert.equal(queued.waiting, null);
  assert.equal(queued.history.at(-1).event, "spec-waits");
  assert.equal(queued.history.at(-1).detail, detail);
  const held = run(step(), "start", {
    type: "blocked",
    class: "product",
    detail: "which one?",
    summary: "which one?",
  });
  assert.ok(held.waiting);
  const back = run(held, { type: "spec-waits", detail });
  assert.equal(back.station, "queued");
  assert.equal(back.waiting, null);
  assert.equal(back.history.at(-1).detail, detail);
  assert.equal(back.history.at(-1).answerMs, undefined);
  assert.throws(
    () =>
      run({ ...run(step(), "start"), pr: 12 }, { type: "spec-waits", detail }),
    TransitionError,
  );
  const atBuild = run(step(), "start", { type: "contract-ok" });
  assert.equal(atBuild.station, "build");
  assert.throws(
    () => run(atBuild, { type: "spec-waits", detail }),
    TransitionError,
  );
});

test("off-feed holds an item at its station once; on-feed ends the hold; neither is a trouble or a return", () => {
  const built = toVerify();
  const off = apply(built, { type: "off-feed" });
  assert.equal(off.station, "verify");
  assert.equal(
    off.waiting.reason,
    "Taken off the feed: nothing runs until it is put back or dropped.",
  );
  assert.equal(off.waiting.class, "spec");
  assert.equal(off.history.at(-1).event, "off-feed");
  // Recorded once: an item already held so is left as it is.
  assert.equal(apply(off, { type: "off-feed" }), off);
  const on = apply(off, { type: "on-feed" });
  assert.equal(on.station, "verify");
  assert.equal(on.waiting, null);
  assert.equal(on.history.at(-1).event, "on-feed");
  assert.equal(on.bounces, built.bounces);
  assert.deepEqual(troubles(on), []);
  assert.throws(() => apply(on, { type: "on-feed" }), TransitionError);
  // Dropped while held, as any item.
  assert.equal(apply(off, { type: "drop", detail: "no" }).station, "dropped");
});

test("a hold the item had before off-feed comes back with on-feed", () => {
  const held = apply(toVerify(), {
    type: "blocked",
    class: "product",
    summary: "which colour",
    detail: "red or blue",
  });
  const back = apply(apply(held, { type: "off-feed" }), { type: "on-feed" });
  assert.deepEqual(back.waiting, held.waiting);
});
