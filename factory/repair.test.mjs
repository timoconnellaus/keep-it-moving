// The repair session of a factory hold (README.md, "Holds"): the heartbeat's reconcile launches
// one for each factory-class hold the engine can't clear, the repair reports with resolve,
// repair-failed or escalate from the item's workspace, and after two failed repairs the engine
// hands the hold to the owner. Each test drives a real item (itemAt) with the fake gh and orca.

import assert from "node:assert/strict";
import { test } from "node:test";
import { decide } from "./guard.mjs";
import { apply, decisionOptions, role, repairState } from "./machine.mjs";
import { holdCounts } from "./measures.mjs";
import { itemAt } from "./test-helpers.mjs";

const held = (p, cls = "factory", extra = {}) =>
  p.save(
    apply(p.state(), {
      type: "blocked",
      class: cls,
      summary: "The guard refuses every edit to the screen-check files",
      prevent: "A guard rule that lets a factory item change them",
      detail: "Every Edit to the scene files is refused.",
      ...extra,
    }),
  );

const launches = (p) =>
  p.fakes
    .calls()
    .filter(
      (c) =>
        c.tool === "orca" && c.args[0] === "agent" && c.args[1] === "launch",
    );
const arg = (c, flag) => c.args[c.args.indexOf(flag) + 1];

const beat = (p) => {
  const r = p.run(p.root, "reconcile");
  assert.equal(r.status, 0, r.stderr);
  return r;
};
const fromWork = (p, ...args) => p.run(p.work, ...args);
const minutesAgo = (n) => new Date(Date.now() - n * 60_000).toISOString();
// The open repair's launch, moved back in time (its session never reported).
const age = (p, minutes) =>
  p.save({
    history: p
      .state()
      .history.map((h, k, all) =>
        h.event === "repair" &&
        k === all.findLastIndex((x) => x.event === "repair")
          ? { ...h, at: minutesAgo(minutes) }
          : h,
      ),
  });

test("a factory hold gets a repair session at the next beat, in the item's workspace, on the repair's model, with the hold's report", () => {
  const p = itemAt("build");
  held(p);
  beat(p);
  const [l] = launches(p);
  assert.ok(l, "a session launched");
  assert.equal(arg(l, "--worktree"), `path:${p.work}`);
  assert.equal(arg(l, "--model"), "claude-sonnet-5-5");
  const prompt = arg(l, "--prompt");
  assert.match(prompt, /^You are the repair for factory item i1: Item i1\./);
  assert.match(prompt, /screen-check files/);
  assert.match(prompt, /scene files is refused/);
  assert.match(prompt, /A guard rule that lets a factory item change them/);
  const item = p.state();
  assert.equal(item.waiting.class, "factory", "the hold stays");
  assert.deepEqual(
    { event: item.history.at(-1).event, try: item.history.at(-1).try },
    { event: "repair", try: 1 },
  );
  assert.equal(item.history.at(-1).station, "build");
  assert.equal(role(item), "repair");
  // Open: the next beat launches no second one.
  beat(p);
  assert.equal(launches(p).length, 1);
});

test("models.roles.repair picks the repair's model", () => {
  const p = itemAt("build", {
    config: `models: { roles: { repair: "haiku" } },`,
  });
  held(p);
  beat(p);
  assert.equal(arg(launches(p)[0], "--model"), "claude-haiku-5-5");
});

for (const cls of ["product", "spec"])
  test(`a ${cls} hold gets no repair and is left as it was`, () => {
    const p = itemAt("build");
    held(p, cls);
    const before = p.state();
    beat(p);
    assert.equal(launches(p).length, 0);
    assert.deepEqual(p.state().waiting, before.waiting);
    assert.equal(p.state().history.length, before.history.length);
  });

test("the repair resolves from the workspace: the hold clears, by the repair, and the measures count it", () => {
  const p = itemAt("build");
  held(p);
  beat(p);
  const r = fromWork(
    p,
    "event",
    p.id,
    "resolve",
    "--detail",
    "Brought the branch up to main",
    "--no-launch",
  );
  assert.equal(r.status, 0, r.stderr);
  const item = p.state();
  assert.equal(item.waiting, null);
  const last = item.history.at(-1);
  assert.equal(last.event, "resolve");
  assert.equal(last.by, "repair");
  assert.equal(last.detail, "Brought the branch up to main");
  assert.equal(repairState(item).open, null);
  assert.equal(role(item), "builder");
  assert.deepEqual(holdCounts([item]).holds.repaired, {
    engine: 0,
    repair: 1,
    owner: 0,
  });
});

test("a resolve without --no-launch runs the station's session again", () => {
  const p = itemAt("build");
  held(p);
  beat(p);
  const r = fromWork(p, "event", p.id, "resolve", "--detail", "Fixed it");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(launches(p).length, 2);
  assert.match(arg(launches(p)[1], "--prompt"), /^You are the builder/);
});

test("two failed repairs: a second launches, then the engine escalates with both reports, and nothing launches after", () => {
  const p = itemAt("build");
  held(p);
  beat(p);
  let r = fromWork(
    p,
    "event",
    p.id,
    "repair-failed",
    "--detail",
    "First: the guard rule is in the engine",
  );
  assert.equal(r.status, 0, r.stderr);
  let item = p.state();
  assert.equal(item.waiting.class, "factory");
  assert.equal(item.history.at(-1).event, "repair-failed");
  assert.equal(
    item.history.at(-1).detail,
    "First: the guard rule is in the engine",
  );
  assert.equal(role(item), "builder");

  beat(p);
  assert.equal(launches(p).length, 2);
  assert.equal(p.state().history.at(-1).try, 2);
  assert.match(arg(launches(p)[1], "--prompt"), /First: the guard rule/);
  r = fromWork(
    p,
    "event",
    p.id,
    "repair-failed",
    "--detail",
    "Second: no fix issue to follow",
  );
  assert.equal(r.status, 0, r.stderr);

  beat(p);
  assert.equal(launches(p).length, 2, "no third repair");
  item = p.state();
  assert.equal(item.waiting.class, "product");
  const esc = item.history.at(-1);
  assert.equal(esc.event, "escalate");
  assert.equal(esc.by, "engine");
  assert.match(esc.detail, /First: the guard rule/);
  assert.match(esc.detail, /Second: no fix issue/);
  assert.ok(decisionOptions(item).length >= 2);
  const status = p.factory(p.root, "status", p.id);
  assert.match(status, /First: the guard rule/);
  assert.match(status, /Second: no fix issue/);

  beat(p);
  assert.equal(launches(p).length, 2);
  assert.equal(p.state().history.length, item.history.length);
});

test("the repair escalates a question: the hold is the owner's, and status shows the question", () => {
  const p = itemAt("build");
  held(p);
  beat(p);
  const r = fromWork(
    p,
    "event",
    p.id,
    "escalate",
    "--detail",
    "Should the screen checks allow factory items?",
  );
  assert.equal(r.status, 0, r.stderr);
  const item = p.state();
  assert.equal(item.waiting.class, "product");
  assert.equal(item.history.at(-1).event, "escalate");
  assert.ok(decisionOptions(item).length >= 2);
  assert.match(
    p.factory(p.root, "status", p.id),
    /Should the screen checks allow factory items\?/,
  );
  beat(p);
  assert.equal(launches(p).length, 1);
});

test("a repair whose session ended without a report, over 10 minutes on, counts as failed and the next try launches", () => {
  const p = itemAt("build");
  held(p);
  beat(p);
  age(p, 5);
  beat(p);
  assert.equal(launches(p).length, 1, "within 10 minutes it is still open");
  age(p, 11);
  beat(p);
  const item = p.state();
  const failed = item.history.find((h) => h.event === "repair-failed");
  assert.equal(failed.detail, "the repair session ended without a report");
  assert.equal(launches(p).length, 2);
  assert.equal(item.history.at(-1).try, 2);
});

test("the repair may run only event, status and where, and send only its three events", () => {
  const p = itemAt("build");
  held(p);
  beat(p);
  const before = JSON.stringify(p.state());
  for (const args of [
    ["parallel", "3"],
    ["merge", p.id],
  ]) {
    const r = fromWork(p, ...args);
    assert.notEqual(r.status, 0);
    assert.match(
      r.stderr,
      /the repair of i1 may run only: factory event, status, where/,
    );
  }
  const r = fromWork(p, "event", p.id, "built", "--pr", "1");
  assert.notEqual(r.status, 0);
  assert.match(
    r.stderr,
    /the repair of i1 may send only: resolve, repair-failed, escalate/,
  );
  assert.equal(JSON.stringify(p.state()), before);
});

test("the engine's resolve of a closed fix issue is by the engine, and the measures count it", () => {
  const p = itemAt("build", {
    answers: {
      gh: { "issue view": { state: "CLOSED", labels: [{ name: "factory" }] } },
    },
  });
  held(p, "factory", { issues: [283] });
  beat(p);
  const item = p.state();
  const res = item.history.findLast((h) => h.event === "resolve");
  assert.equal(res.by, "engine");
  assert.match(res.detail, /#283 closed/);
  assert.equal(holdCounts([item]).holds.repaired.engine, 1);
  assert.equal(
    launches(p).filter((l) => /^You are the repair/.test(arg(l, "--prompt")))
      .length,
    0,
  );
});

test("measures count a product hold the owner answered, and print the repaired line", () => {
  const p = itemAt("build");
  held(p, "product");
  const r = p.run(
    p.root,
    "event",
    p.id,
    "resolve",
    "--detail",
    "Go ahead",
    "--no-launch",
  );
  assert.equal(r.status, 0, r.stderr);
  assert.equal(holdCounts([p.state()]).holds.repaired.owner, 1);
  assert.match(
    p.factory(p.root, "measures"),
    /repaired 0 by the engine · 0 by a repair · 1 by the owner/,
  );
  const json = JSON.parse(p.factory(p.root, "measures", "--json"));
  assert.deepEqual(json.holds.repaired, { engine: 0, repair: 0, owner: 1 });
});

test("the guard closes the factory's home to an open repair, even at the contract station", () => {
  const HOME = "/Users/x/.kim-factory";
  const at = (station) => {
    let item = {
      id: "i9",
      station,
      worktree: "/w/i9",
      waiting: null,
      history: [],
    };
    item = apply(item, {
      type: "blocked",
      class: "factory",
      summary: "broke",
      prevent: "x",
    });
    return apply(item, { type: "repair" });
  };
  for (const station of ["contract", "build"]) {
    const state = { items: { i9: at(station) } };
    assert.equal(
      decide(
        {
          tool_name: "Read",
          tool_input: { file_path: `${HOME}/scenarios/i9/a.test.js` },
          cwd: "/w/i9",
        },
        state,
        HOME,
      ),
      "The factory's home (hidden scenarios and state) is closed to the repair of i9.",
    );
  }
});
