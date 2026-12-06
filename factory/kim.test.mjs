import assert from "node:assert/strict";
import { test } from "node:test";
import { mockupGate, mockupRound } from "./gates.mjs";
import { gateFiles, ownerEvent, toSnapshot } from "./kim.mjs";
import { apply, newItem, STATIONS } from "./machine.mjs";
import { planOf } from "./plan.mjs";

const step = (id, state, text) => ({ id, state, text, needs: [] });
const plan = {
  stages: [
    {
      stage: 91,
      name: "Trades setup",
      built: 1,
      total: 3,
      steps: [
        step(1, "built", "Setup at install."),
        step(2, "not built", "Quote templates: list and editor."),
        step(3, "not built", "Invoices."),
      ],
    },
    {
      stage: 89,
      name: "The trades product",
      built: 0,
      total: 2,
      steps: [
        step(1, "not built", "Job card: record page."),
        step(2, "superseded", "Gone."),
      ],
    },
    {
      stage: 10,
      name: "Finished",
      built: 2,
      total: 2,
      steps: [step(1, "built", "A.")],
    },
  ],
  ranking: [91],
  pulls: { 89.1: 91 },
};

const start = (i) => apply(i, { type: "start", worktree: "/w" });

function state() {
  const building = apply(
    start(
      newItem({
        id: "s91-2",
        kind: "step",
        title: "Quote templates",
        source: { stage: 91, step: 2 },
      }),
    ),
    {
      type: "contract-ok",
    },
  );
  const pulled = newItem({
    id: "s89-1",
    kind: "step",
    title: "Job card",
    source: { stage: 89, step: 1 },
    screens: true,
  });
  const drift = apply(
    start(
      newItem({
        id: "i702",
        kind: "bug",
        title: "A bug",
        source: { issue: 702 },
      }),
    ),
    {
      type: "contract-drift",
      detail: "ADR 1160 moved",
    },
  );
  const merged = {
    ...newItem({
      id: "s91-1",
      kind: "step",
      title: "Setup",
      source: { stage: 91, step: 1 },
    }),
    station: "done",
    pr: 690,
    history: [
      { at: "2026-12-01T00:00:00.000Z", event: "queued", station: "queued" },
      {
        at: "2026-12-02T00:00:00.000Z",
        event: "verify-fail",
        station: "build",
        detail: "missed a state",
      },
      {
        at: "2026-12-02T01:00:00.000Z",
        event: "built",
        detail: "abcdef1234567",
      },
      {
        at: "2026-12-02T02:00:00.000Z",
        event: "merged",
        station: "done",
        detail: "abcdef1234567",
      },
    ],
  };
  return {
    items: {
      [building.id]: building,
      [pulled.id]: pulled,
      [drift.id]: drift,
      [merged.id]: merged,
    },
    ranking: [91],
    line: "running",
    lineSince: "2026-12-01T00:00:00.000Z",
    parallel: 2,
    gates: {},
  };
}

test("stations are the machine's, with labels; done and dropped are terminal", () => {
  const snap = toSnapshot(state(), { plan, repo: "o/r" });
  assert.deepEqual(
    snap.stations.map((s) => s.id),
    STATIONS,
  );
  assert.deepEqual(
    snap.stations.filter((s) => s.terminal).map((s) => s.id),
    ["done", "dropped"],
  );
  assert.equal(
    snap.stations.find((s) => s.id === "design").label,
    "Design check",
  );
});

test("the line: running or stopped with its reason, and the sessions working now", () => {
  const s = state();
  const snap = toSnapshot(s, { plan });
  assert.deepEqual(snap.line, {
    state: "running",
    reason: null,
    since: "2026-12-01T00:00:00.000Z",
    parallel: 2,
    parallelSince: null, // never set by factory parallel or the owner
    working: 1, // s91-2 at build; the drift is held, s89-1 is queued
  });
  const stopped = toSnapshot({ ...s, line: "stopped: main is red" }, { plan });
  assert.equal(stopped.line.state, "stopped");
  assert.equal(stopped.line.reason, "main is red");
});

test("items: source, stage, PR, counts, tags, activity and history in kim's words", () => {
  const snap = toSnapshot(state(), { plan, repo: "o/r" });
  const by = Object.fromEntries(snap.items.map((i) => [i.id, i]));
  // Open items first, in the working order (bugs, then the step pulled for 91); finished after.
  assert.deepEqual(
    snap.items.map((i) => i.id),
    ["i702", "s89-1", "s91-2", "s91-1"],
  );
  assert.equal(by.i702.source, "Issue #702");
  assert.equal(by.i702.waiting.reason, "Spec drift: ADR 1160 moved");
  // A spec defect waits on the coordinator, not the owner.
  assert.equal(by.i702.waiting.class, "spec");
  assert.equal(
    by.i702.activity,
    "Waiting on the coordinator: spec drift: ADR 1160 moved",
  );
  assert.equal(by["s91-2"].source, "Stage 91, step 2");
  assert.equal(by["s91-2"].stage, "91");
  assert.equal(
    by["s91-2"].activity,
    "Contract agreed · the builder is working",
  );
  assert.deepEqual(by["s89-1"].tags, [
    "Pulled forward for Stage 91",
    "Screens",
  ]);
  const done = by["s91-1"];
  assert.deepEqual(done.pr, {
    number: 690,
    url: "https://github.com/o/r/pull/690",
    state: "merged",
  });
  assert.equal(done.counts.bounces, 0);
  const fail = done.history.find((h) => h.type === "verify-fail");
  assert.deepEqual(
    {
      title: fail.title,
      outcome: fail.outcome,
      tag: fail.tag,
      actor: fail.actor,
      station: fail.station,
    },
    {
      title: "Verify failed",
      outcome: "fail",
      tag: "Sent back 1",
      actor: "agent",
      station: "build",
    },
  );
  const built = done.history.find((h) => h.type === "built");
  assert.equal(built.detail, "Commit abcdef123456");
  assert.equal(built.station, null);
  assert.deepEqual(built.links[0], {
    label: "PR #690",
    url: "https://github.com/o/r/pull/690",
    gate: null,
  });
});

test("stages: every unfinished one, in the working order, with each step's state and pulled notes, then the finished", () => {
  const snap = toSnapshot(state(), { plan });
  assert.deepEqual(
    snap.stages.map((s) => [s.id, s.state]),
    [
      ["91", "in-progress"],
      ["89", "in-progress"],
      ["10", "finished"],
    ],
  );
  const [s91, s89] = snap.stages;
  assert.equal(s91.title, "Stage 91: Trades setup");
  assert.equal(s91.state, "in-progress");
  assert.deepEqual(
    s91.steps.map((s) => [s.id, s.state, s.title]),
    [
      ["1", "built", "Setup at install"],
      ["2", "building", "Quote templates"],
      ["3", "not-built", "Invoices"],
    ],
  );
  assert.deepEqual(s91.notes, [
    { label: "Needs Stage 89, step 1", title: "Job card", detail: null },
  ]);
  assert.deepEqual(s89.notes[0], {
    label: "Step 1 pulled forward",
    title: "Job card",
    detail: "built now, for Stage 91",
  });
  // An item (even queued) is building; a pulled step not yet an item is pulled.
  assert.equal(s89.state, "in-progress");
  assert.deepEqual(
    s89.steps.map((s) => [s.id, s.state, s.note]),
    [["1", "building", "Pulled forward for Stage 91"]],
  );
  const s = state();
  delete s.items["s89-1"];
  const later = toSnapshot(s, { plan }).stages[1];
  assert.equal(later.state, "not-started");
  assert.deepEqual(
    later.steps.map((x) => [x.id, x.state]),
    [["1", "pulled"]],
  );
});

test("measures become the four tiles; none when they couldn't be read", () => {
  assert.deepEqual(toSnapshot(state(), { plan }).measures, {
    window: null,
    list: [],
  });
  const m = {
    window: 5,
    escapeRate: "20%",
    escaped: ["s1-1"],
    repeatCauseRate: "0%",
    firstPassYield: "60%",
    bounces: 2,
    ciFixes: 1,
    contractStops: 0,
    mainGreen: "90%",
  };
  const snap = toSnapshot(state(), { plan, measures: m });
  assert.equal(snap.measures.window, "last 5 merged items");
  assert.deepEqual(
    snap.measures.list.map((x) => [x.id, x.value]),
    [
      ["escape", "20%"],
      ["first-pass", "60%"],
      ["repeat", "0%"],
      ["main", "90%"],
    ],
  );
});

test("an item waiting at a gate points at it, and its history links to it", () => {
  const s = state();
  const item = apply(
    {
      ...apply(
        start(
          newItem({ id: "s9-1", kind: "step", title: "Screen", screens: true }),
        ),
        {
          type: "contract-ok",
        },
      ),
    },
    { type: "mockup-ready" },
  );
  const round = mockupRound(
    { options: [{ id: "a", file: "a.html" }] },
    { round: 1, dir: "/g/s9-1/mockup-1" },
  );
  const gate = mockupGate(item, { round, now: "2026-12-03T00:00:00.000Z" });
  s.items[item.id] = { ...item, gate: gate.id };
  s.gates[gate.id] = gate;
  const snap = toSnapshot(s, { plan });
  const it = snap.items.find((i) => i.id === "s9-1");
  assert.equal(it.waiting.gate, "s9-1-mockup");
  assert.equal(it.waiting.reason, "Agree the mockup");
  assert.deepEqual(it.history.at(-1).links, [
    { label: "See the options", url: null, gate: "s9-1-mockup" },
  ]);
  assert.equal(snap.gates.length, 1);
  assert.deepEqual(gateFiles(snap.gates[0]), ["/g/s9-1/mockup-1/a.html"]);
});

test("the owner's ranking and line from kim become the state's", () => {
  const s = state();
  assert.deepEqual(
    ownerEvent(s, {
      type: "ranking.changed",
      payload: { stages: ["89", "91", "7"], ranked: ["89", "91"] },
    }).ranking,
    [89, 91],
  );
  const stopped = ownerEvent(s, {
    type: "line.stopped",
    at: "2026-12-03T01:00:00.000Z",
    payload: { reason: "Holiday" },
  });
  assert.equal(stopped.line, "stopped: Holiday");
  assert.equal(stopped.lineSince, "2026-12-03T01:00:00.000Z");
  assert.equal(
    ownerEvent(stopped, { type: "line.running", payload: {} }).line,
    "running",
  );
  assert.equal(ownerEvent(s, { type: "github.push", payload: {} }), s);
});

test("history: the owner's summary, each check's returns counted apart, a factory problem named", () => {
  const s = state();
  const at = (n) => `2026-12-03T0${n}:00:00.000Z`;
  s.items["s91-1"] = {
    ...s.items["s91-1"],
    history: [
      {
        at: at(1),
        event: "verify-fail",
        station: "build",
        summary: "A total is wrong.",
        detail: "## Findings\n\n1. x",
      },
      { at: at(2), event: "design-fail", station: "build", detail: "raw date" },
      { at: at(3), event: "verify-fail", station: "build", detail: "again" },
      {
        at: at(4),
        event: "blocked",
        detail: "sandbox",
        summary: "The walkthrough wasn't recorded.",
        factory: true,
        issue: 706,
      },
    ],
  };
  const h = toSnapshot(s, { plan, repo: "o/r" }).items.find(
    (i) => i.id === "s91-1",
  ).history;
  assert.deepEqual(
    h.map((e) => [e.title, e.tag, e.summary]),
    [
      ["Verify failed", "Sent back 1", "A total is wrong."],
      ["Design check failed", "Sent back 1", null],
      ["Verify failed", "Sent back 2", null],
      ["Factory problem", null, "The walkthrough wasn't recorded."],
    ],
  );
  assert.deepEqual(h[3].links, [
    {
      label: "Issue #706",
      url: "https://github.com/o/r/issues/706",
      gate: null,
    },
  ]);
});

test("history: a built the coordinator let through without the project's checks says so", () => {
  const s = state();
  s.items["s91-1"] = {
    ...s.items["s91-1"],
    history: [
      { at: "2026-12-04T01:00:00.000Z", event: "built", station: "verify" },
      {
        at: "2026-12-04T02:00:00.000Z",
        event: "fixed",
        station: "verify",
        skipChecks: true,
      },
    ],
  };
  const h = toSnapshot(s, { plan, repo: "o/r" }).items.find(
    (i) => i.id === "s91-1",
  ).history;
  assert.deepEqual(
    h.map((e) => e.title),
    ["Built", "CI fix pushed, checks skipped"],
  );
});

test("a queued issue that waits on a step not yet built says so, and the step shows it is pulled for the issue (issue #48)", () => {
  const waiting = newItem({
    id: "i720",
    kind: "change",
    title: "Parties' screens",
    source: { issue: 720 },
  });
  const snap = toSnapshot(
    { items: { i720: waiting }, ranking: [91], line: "running", parallel: 1 },
    {
      plan: {
        ...plan,
        pulls: { 89.1: "#720" },
        waits: { i720: "waits on 89.1" },
      },
    },
  );
  const item = snap.items.find((i) => i.id === "i720");
  assert.equal(item.activity, "Waits on 89.1");
  assert.ok(item.tags.includes("Waits on 89.1"));
  const s89 = snap.stages.find((s) => s.id === "89");
  const st1 = s89.steps.find((x) => String(x.id) === "1");
  assert.equal(st1.state, "pulled");
  assert.equal(st1.note, "Pulled forward for issue #720");
  assert.equal(s89.notes[0].detail, "built now, for issue #720");
});

test("an open issue feed hasn't added yet still pulls its step forward on the floor, through the factory's plan (issue #48)", () => {
  const state = {
    items: {},
    ranking: [91],
    line: "running",
    parallel: 1,
    issueNeeds: [
      {
        issue: 720,
        title: "Parties' screens",
        needs: [{ stage: 89, step: "1", raw: "89.1" }],
      },
    ],
  };
  const snap = toSnapshot(state, {
    plan: planOf(state, plan.stages, [91]),
  });
  const s89 = snap.stages.find((s) => s.id === "89");
  const st1 = s89.steps.find((x) => String(x.id) === "1");
  assert.equal(st1.state, "pulled");
  assert.equal(st1.note, "Pulled forward for issue #720");
  // Its stage goes before the ranked one, as feed works.
  assert.deepEqual(snap.stages.map((s) => s.id).slice(0, 2), ["89", "91"]);
});

test("an item carries its tokens by kind beside the total, null with no sessions", async () => {
  const { mkdirSync, mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { projectDir } = await import("./tokens.mjs");
  const home = mkdtempSync(join(tmpdir(), "kim-kinds-"));
  const dir = join(home, ".claude", "projects", projectDir("/w"));
  mkdirSync(dir, { recursive: true });
  const usage = {
    input_tokens: 388,
    cache_creation_input_tokens: 600000,
    cache_read_input_tokens: 8500000,
    output_tokens: 69000,
  };
  writeFileSync(
    join(dir, "s.jsonl"),
    JSON.stringify({ message: { id: "m1", usage } }),
  );
  const was = process.env.HOME;
  process.env.HOME = home;
  try {
    const snap = toSnapshot(state(), { plan });
    const item = snap.items.find((i) => i.id === "s91-2");
    assert.deepEqual(item.kinds, {
      input: 388,
      cacheWrite: 600000,
      cacheRead: 8500000,
      output: 69000,
    });
    assert.equal(item.tokens, 9169388);
    const unstarted = snap.items.find((i) => i.id === "s89-1");
    assert.equal(unstarted.kinds, null);
    assert.equal(unstarted.tokens, null);
  } finally {
    process.env.HOME = was;
  }
});
