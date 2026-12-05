// Issue #70, the pure part: which open issues wait on others by GitHub's blocked-by links, what
// each frees, cycles, and the order among the issues that can go.
import assert from "node:assert/strict";
import { test } from "node:test";
import { issueOrder, openBlockers } from "./blockers.mjs";
import { apply, newItem, order, TransitionError } from "./machine.mjs";

const REPO = "me/order";
const open_ = (number, repo = REPO) => ({ number, state: "OPEN", repo });
const closed = (number) => ({ number, state: "CLOSED", repo: REPO });
const links = (map, items = {}) => ({
  repo: REPO,
  items,
  issues: Object.fromEntries(
    Object.entries(map).map(([n, bs]) => [
      n,
      { title: `Issue ${n}`, blockedBy: bs },
    ]),
  ),
});
const issue = (n, extra = {}) => ({
  ...newItem({
    id: `i${n}`,
    kind: "change",
    title: `Issue ${n}`,
    source: { issue: n },
  }),
  ...extra,
});

test("an issue with an open blocker waits on it; a closed blocker holds nothing", () => {
  const plan = issueOrder(
    links({ 16: [], 22: [], 23: [open_(16), open_(22)], 24: [closed(16)] }),
  );
  assert.equal(plan.waits[23], "waits on #16, #22");
  assert.deepEqual(plan.blockedBy[23], [16, 22]);
  assert.equal(plan.waits[24], undefined);
  assert.equal(plan.waits[16], undefined);
});

test("a blocker whose item is merged (deployable or done) counts as closed, though open on GitHub", () => {
  for (const station of ["deployable", "done"]) {
    const items = { i16: issue(16, { station }) };
    const plan = issueOrder(links({ 16: [], 23: [open_(16)] }, items));
    assert.equal(plan.waits[23], undefined, station);
  }
  // One still being built doesn't.
  const items = { i16: issue(16, { station: "verify" }) };
  assert.equal(
    issueOrder(links({ 16: [], 23: [open_(16)] }, items)).waits[23],
    "waits on #16",
  );
  // Nor does an item of the same number in another repository's issue.
  const other = openBlockers(
    { blockedBy: [open_(16, "someone/else")] },
    { i16: issue(16, { station: "done" }) },
    REPO,
  );
  assert.equal(other.length, 1);
});

test("an issue frees the waiting issues its links hold back, counted through chains", () => {
  // #9 blocks #12, which blocks #13; #9 also blocks #14. #5 blocks nothing.
  const plan = issueOrder(
    links({
      5: [],
      9: [],
      12: [open_(9)],
      13: [open_(12)],
      14: [open_(9)],
    }),
  );
  assert.equal(plan.unblocks[9], 3);
  assert.equal(plan.unblocks[12], 1);
  assert.equal(plan.unblocks[5], undefined);
});

test("a cycle of links is reported, and every issue in it waits", () => {
  const plan = issueOrder(links({ 20: [open_(21)], 21: [open_(20)], 30: [] }));
  assert.deepEqual(plan.cycles, [[20, 21]]);
  assert.match(plan.waits[20], /waits on #21 \(a cycle: #20 → #21 → #20\)/);
  assert.match(plan.waits[21], /waits on #20/);
  assert.equal(plan.waits[30], undefined);
});

test("among issues that can go, the one that frees the most waiting issues goes first, before the oldest", () => {
  const ranked = order([issue(5), issue(9), issue(3)], [], {}, { 9: 3, 5: 1 });
  assert.deepEqual(
    ranked.map((i) => i.id),
    ["i9", "i5", "i3"],
  );
  // With nothing freed, the oldest issue first, as before.
  assert.deepEqual(
    order([issue(5), issue(9), issue(3)]).map((i) => i.id),
    ["i3", "i5", "i9"],
  );
});

test("the order's own keys go first: a bug, or an urgent item, beats one that frees more", () => {
  const bug = issue(5, { kind: "bug" });
  assert.deepEqual(
    order([issue(9), bug], [], {}, { 9: 4 }).map((i) => i.id),
    ["i5", "i9"],
  );
  const urgent = issue(6, { urgent: true });
  assert.deepEqual(
    order([issue(9), urgent], [], {}, { 9: 4 }).map((i) => i.id),
    ["i6", "i9"],
  );
});

test("needs-issue sends an item at the contract with no PR back to queued, with no hold", () => {
  let item = apply(issue(23), {
    type: "start",
    branch: "factory/i23",
    worktree: "/w",
  });
  const back = apply(item, { type: "needs-issue", detail: "waits on #16" });
  assert.equal(back.station, "queued");
  assert.equal(back.waiting ?? null, null);
  assert.equal(back.history.at(-1).event, "needs-issue");
  assert.equal(back.history.at(-1).detail, "waits on #16");
  // Not with a PR, nor past the contract.
  item = { ...item, pr: 4 };
  assert.throws(() => apply(item, { type: "needs-issue" }), TransitionError);
  const brief = apply(
    newItem({ id: "sec", kind: "change", title: "x", source: { brief: true } }),
    { type: "start", branch: "factory/sec", worktree: "/w" },
  );
  assert.throws(
    () => apply(brief, { type: "needs-issue" }),
    /isn't from an issue/,
  );
});
