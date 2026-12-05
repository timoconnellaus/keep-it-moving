// Issue #43: a stage step whose spec gains an unbuilt need waits, and comes back on its own.
// Reconcile moves a held (or queued) stage-step item that now needs an unbuilt step back to
// queued, waiting on that step, with no hold and its place on the line free; feed starts it at
// contract once the step is built. A dropped stage step can be added again, its old record kept
// under `previous`; feed re-adds one whose spec changed since the drop.
//
// Every project is an itemAt() one (test-helpers.mjs), given stages read from its origin's main
// (`stages.json`, as the engine reads them since #73), a stand-in `gh` and a stand-in `orca`.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { apply, newItem } from "./machine.mjs";
import { itemAt } from "./test-helpers.mjs";

const NEED_4 = [{ stage: 39, step: 4, raw: "39.4" }];
const TEXT_6 = "Send the customer a link to their job.";
const TEXT_6_AMENDED =
  "After step 4: send the customer a link to their job, with its visits and variations.";

// Stage 39 as its spec reads: steps 1-3 and 5 built; step 4 built or still in progress; step 6
// not built, needing step 4 when `need6`; step 7 ready only when asked for.
function stages({ need6 = false, built4 = false, text6, step7 = false } = {}) {
  const text = text6 ?? (need6 ? TEXT_6_AMENDED : TEXT_6);
  const steps = [
    { id: "1", text: "Step 1.", state: "built", needs: [] },
    { id: "2", text: "Step 2.", state: "built", needs: [] },
    { id: "3", text: "Step 3.", state: "built", needs: [] },
    {
      id: "4",
      text: "Customer scope for visits.",
      state: built4 ? "built" : "in progress",
      needs: [],
    },
    { id: "5", text: "Step 5.", state: "built", needs: [] },
    {
      id: "6",
      text,
      state: "not built",
      needs: need6 ? NEED_4 : [],
    },
    ...(step7
      ? [{ id: "7", text: "Revoke a job link.", state: "not built", needs: [] }]
      : []),
  ];
  const ready = steps.filter(
    (x) =>
      x.state === "not built" &&
      x.needs.every(
        (n) => steps.find((y) => y.id === String(n.step))?.state === "built",
      ),
  );
  return [
    {
      stage: 39,
      name: "Customer links",
      file: "docs/stages/39-customer-links.md",
      built: steps.filter((x) => x.state === "built").length,
      total: steps.length,
      inProgress: built4 ? 0 : 1,
      next: ready,
      steps,
    },
  ];
}

const GIT = (cwd, ...a) =>
  execFileSync(
    "git",
    ["-c", "user.email=factory@example.com", "-c", "user.name=f", ...a],
    { cwd, encoding: "utf8", stdio: "pipe" },
  ).trim();

// `station`: where itemAt puts s39-6 (contract or build). `items` replaces the state's items when
// given (a function of the itemAt item), `gates` adds gates, `ranking` and `parallel` set the line.
function project({
  station = "contract",
  spec = {},
  items,
  gates,
  ranking = [],
  parallel = 2,
  item = {},
} = {}) {
  // The stand-ins, on PATH before itemAt reads the environment.
  const aux = realpathSync(mkdtempSync(join(tmpdir(), "i43-aux-")));
  const bin = join(aux, "bin");
  mkdirSync(bin);
  const workspace = join(aux, "workspace");
  mkdirSync(workspace);
  execFileSync("git", ["init", "-q", "-b", "factory/work"], {
    cwd: workspace,
    stdio: "ignore",
  });
  const orcaLog = join(aux, "orca.log");
  writeFileSync(orcaLog, "");
  writeFileSync(
    join(bin, "orca"),
    `#!/bin/sh\necho "$@" >> ${JSON.stringify(orcaLog)}\necho '{"path": ${JSON.stringify(workspace)}}'\n`,
  );
  writeFileSync(
    join(bin, "gh"),
    `#!${process.execPath}
const a = process.argv.slice(2);
if (a[0] === "issue" && a[1] === "list") console.log("[]");
else if (a[0] === "pr" && a[1] === "view")
  console.log(JSON.stringify({ state: "OPEN", headRefOid: "0000000", statusCheckRollup: [], mergeable: "MERGEABLE", mergeCommit: null }));
else { console.error("gh: Not Found (HTTP 404)"); process.exit(1); }
`,
  );
  chmodSync(join(bin, "orca"), 0o755);
  chmodSync(join(bin, "gh"), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  let p;
  try {
    p = itemAt(station, {
      id: "s39-6",
      item: {
        kind: "step",
        title: `Customer links: ${TEXT_6.replace(/\.$/, "")}`,
        source: { stage: 39, step: 6 },
        ...(station === "contract" ? { pr: null } : {}),
        ...item,
      },
    });
  } finally {
    process.env.PATH = path;
  }
  // An installed guard, so `factory start` can make an item's workspace.
  mkdirSync(join(p.dir, "engine", "bin"), { recursive: true });
  writeFileSync(join(p.dir, "engine", "bin", "guard.mjs"), "");

  // The project reads its stages from main's stages.json.
  writeFileSync(
    join(p.root, ".factory", "config.mjs"),
    `import { readFileSync } from "node:fs";
import { join } from "node:path";
export default {
  name: "item-at",
  repo: "me/item-at",
  paths: { state: ${JSON.stringify(join(p.dir, "state"))}, home: ${JSON.stringify(join(p.dir, "hidden"))} },
  stages: { read: (root) => JSON.parse(readFileSync(join(root, "stages.json"), "utf8")) },
};
`,
  );
  // A spec change merged on main: the stages as they now read.
  const push = (x, message) => {
    writeFileSync(join(p.root, "stages.json"), JSON.stringify(x, null, 2));
    GIT(p.root, "add", "-A");
    GIT(p.root, "commit", "-q", "-m", message);
    GIT(p.root, "push", "-q", "origin", "main");
  };
  push(stages(spec), "the stages");

  const stateFile = join(p.dir, "state", "state.json");
  const all = () => JSON.parse(readFileSync(stateFile, "utf8"));
  const s = all();
  if (items) s.items = items(s.items["s39-6"]);
  if (gates) s.gates = gates;
  s.ranking = ranking;
  s.parallel = parallel;
  writeFileSync(stateFile, JSON.stringify(s, null, 2));

  // The factory, run outside any workspace (as the heartbeat and the coordinator run it).
  const run = (...args) => p.run(p.dir, ...args);
  const ok = (...args) => {
    const r = run(...args);
    assert.equal(
      r.status,
      0,
      `factory ${args.join(" ")}:\n${r.stdout}\n${r.stderr}`,
    );
    return r.stdout;
  };
  return {
    ...p,
    run,
    ok,
    all,
    item: (id = "s39-6") => all().items[id],
    push,
    // The owner's answer gives step 6 a need on step 4, not built.
    amend: () => push(stages({ ...spec, need6: true }), "step 6 needs step 4"),
    // Step 4 merges.
    build4: () =>
      push(stages({ ...spec, need6: true, built4: true }), "step 4 built"),
    offline: () =>
      GIT(p.root, "remote", "set-url", "origin", join(p.dir, "gone.git")),
    orcaCalls: () => readFileSync(orcaLog, "utf8"),
  };
}

const started = (item, after = 0) =>
  (item.history ?? []).slice(after).some((h) => h.event === "start");

const queuedStep = (step, text) =>
  newItem({
    id: `s39-${step}`,
    kind: "step",
    title: `Customer links: ${text.replace(/\.$/, "")}`,
    source: { stage: 39, step },
  });

const drift = (item) =>
  apply(item, {
    type: "contract-drift",
    detail: "the spec names no entry point for a link holder",
    prevent: "a spec that names the link holder's entry point",
  });

test("example 1 (from contract, ends at contract): s39-6 held at contract by a spec drift, no PR; its spec now needs 39.4, not built. Reconcile moves it back to queued with no hold, waiting on 39.4; feed doesn't start it; once 39.4 is built, feed starts it at contract", () => {
  const p = project({ items: (i) => ({ "s39-6": drift(i) }) });
  assert.equal(p.item().station, "contract");
  assert.ok(p.item().waiting, "the fixture is held");
  p.amend();

  p.ok("reconcile");
  const waited = p.item();
  assert.equal(waited.station, "queued", "back to queued, not held");
  assert.equal(waited.waiting ?? null, null, "no hold left for anyone");
  assert.match(
    waited.history.at(-1).detail ?? "",
    /39\.4/,
    "its history says what it waits on",
  );
  assert.match(p.ok("status", "s39-6"), /s39-6\s+waits on 39\.4/);

  const fed = p.ok("feed");
  assert.equal(p.item().station, "queued", "not started while 39.4 waits");
  assert.match(fed, /s39-6 waits on 39\.4/, "feed says why");
  const before = p.item().history.length;

  p.build4();
  p.ok("feed");
  const back = p.item();
  assert.equal(back.station, "contract", "started on its own at contract");
  assert.ok(started(back, before), "a new start in its history");
  assert.equal(back.waiting ?? null, null);
});

test("example 2 (from queued, ends at contract): s39-6 queued; its spec now needs 39.4. It stays queued, waiting on 39.4: status says so, feed and start don't start it; once 39.4 is built, feed starts it at contract", () => {
  const p = project({
    items: () => ({ "s39-6": queuedStep(6, TEXT_6) }),
  });
  p.amend();

  p.ok("reconcile");
  assert.equal(p.item().station, "queued");
  assert.match(p.ok("status", "s39-6"), /s39-6\s+waits on 39\.4/);
  assert.match(p.ok("next"), /s39-6 waits on 39\.4/);

  const fed = p.ok("feed");
  assert.equal(p.item().station, "queued", "feed didn't start it");
  assert.match(fed, /s39-6 waits on 39\.4/);

  const start = p.run("start", "s39-6");
  assert.notEqual(start.status, 0, "start refuses it");
  assert.match(start.stderr, /s39-6 waits on 39\.4/);
  assert.equal(p.item().station, "queued");
  assert.ok(!started(p.item()), "never started");

  p.build4();
  p.ok("feed");
  assert.equal(p.item().station, "contract");
  assert.ok(started(p.item()));
});

test("example 3: with one place on the line, taken by s39-6 held at contract, feed is at capacity; once reconcile moves s39-6 to wait on 39.4, feed starts the queued s39-7 in its place", () => {
  const p = project({
    spec: { step7: true },
    parallel: 1,
    items: (i) => ({
      "s39-6": drift(i),
      "s39-7": queuedStep(7, "Revoke a job link."),
    }),
  });
  p.amend();
  const full = p.ok("feed");
  assert.match(full, /At capacity/);
  assert.equal(p.item("s39-7").station, "queued");

  p.ok("reconcile");
  assert.equal(p.item().station, "queued");
  p.ok("feed");
  assert.equal(p.item("s39-7").station, "contract", "its place went to s39-7");
  assert.equal(p.item().station, "queued", "s39-6 still waits");
});

test("example 4: s39-6 held at contract for the owner with an open decision gate; its spec now needs 39.4. Reconcile closes the gate, so the owner has nothing to decide, and the item waits on 39.4", () => {
  const gate = "s39-6-decision";
  const p = project({
    items: (i) => ({
      "s39-6": {
        ...apply(i, {
          type: "blocked",
          class: "product",
          summary: "Should a customer see their visits?",
          prevent: "a spec that says what a customer sees",
          detail: "the owner must say whether visits are shown",
        }),
        gate,
      },
    }),
    gates: {
      [gate]: {
        id: gate,
        item: "s39-6",
        type: "decision",
        title: "Customer links",
        status: "open",
        openedAt: new Date().toISOString(),
        closedAt: null,
        round: 1,
        summary: null,
        by: null,
        video: null,
        mockup: null,
        decision: {
          question: "Blocked. What next?",
          context: null,
          options: [
            { id: "retry", label: "Try again" },
            { id: "drop", label: "Drop it" },
          ],
        },
      },
    },
  });
  p.amend();
  p.ok("reconcile");
  const s = p.all();
  assert.equal(s.items["s39-6"].station, "queued");
  assert.equal(s.items["s39-6"].waiting ?? null, null);
  assert.notEqual(s.gates[gate].status, "open", "the decision gate is closed");
  assert.match(p.ok("status", "s39-6"), /s39-6\s+waits on 39\.4/);
});

test("example 5: s39-6 held at contract whose spec still has it ready is left as it is by reconcile: still at contract, still held", () => {
  const p = project({ items: (i) => ({ "s39-6": drift(i) }) });
  p.ok("reconcile");
  const i = p.item();
  assert.equal(i.station, "contract");
  assert.ok(i.waiting, "still held");
  assert.match(i.waiting.reason, /spec drift/);
});

test("example 6: s39-6 past the contract (at build, with a PR) whose spec now needs 39.4 is left at build by reconcile", () => {
  const p = project({ station: "build" });
  assert.equal(p.item().station, "build");
  p.amend();
  p.ok("reconcile");
  assert.equal(p.item().station, "build", "work with a PR isn't sent back");
  assert.equal(p.item().pr, 1);
});

test("example 7: when the stages can't be read from main, reconcile leaves s39-6 held at contract (no move on a failed read)", () => {
  const p = project({ items: (i) => ({ "s39-6": drift(i) }) });
  p.amend();
  p.offline();
  p.run("reconcile");
  const i = p.item();
  assert.equal(i.station, "contract", "not moved");
  assert.ok(i.waiting, "still held");
});

test("example 8: s39-6 dropped by hand; `factory add 39.6` adds it again, queued, with the dropped record's history under previous; a second add is refused as before", () => {
  const p = project({ items: (i) => ({ "s39-6": drift(i) }) });
  p.ok("event", "s39-6", "drop", "--detail", "Re-added when s39-4 merges");
  assert.equal(p.item().station, "dropped");

  p.ok("add", "39.6");
  const again = p.item();
  assert.equal(again.station, "queued");
  assert.equal(again.waiting ?? null, null);
  assert.ok(again.previous, "the old record is kept");
  assert.equal(again.previous.station, "dropped");
  const events = again.previous.history.map((h) => h.event);
  assert.ok(events.includes("contract-drift"), events.join(", "));
  assert.ok(events.includes("drop"), events.join(", "));
  assert.ok(
    !again.history.some((h) => h.event === "drop"),
    "the new item's own history starts fresh",
  );

  const twice = p.run("add", "39.6");
  assert.notEqual(twice.status, 0);
  assert.match(twice.stderr, /s39-6 is already an item/);
});

test("example 9: `factory add 39.6` on a dropped s39-6 whose step needs 39.4, not built, is refused as not ready, and the dropped item is left as it was", () => {
  const p = project({ items: (i) => ({ "s39-6": drift(i) }) });
  p.ok("event", "s39-6", "drop", "--detail", "Re-added when s39-4 merges");
  p.amend();
  const r = p.run("add", "39.6");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /stage 39 step 6 is not ready/);
  assert.equal(p.item().station, "dropped");
  assert.equal(p.item().previous ?? null, null);
});

test("example 10 (the s39-6 story): feed adds and starts s39-6; it is dropped; its spec is amended to need 39.4. Feed doesn't bring it back while 39.4 waits; once 39.4 is built, feed adds it again and starts it at contract, the dropped record under previous", () => {
  const p = project({ ranking: [39], items: () => ({}) });
  p.ok("feed");
  assert.equal(p.item().station, "contract", "fed from the ready step");
  p.ok("event", "s39-6", "drop", "--detail", "Re-added when s39-4 merges");
  assert.equal(p.item().station, "dropped");

  p.amend();
  p.ok("feed");
  assert.equal(p.item().station, "dropped", "not back while 39.4 waits");

  p.build4();
  const fed = p.ok("feed");
  const back = p.item();
  assert.equal(back.station, "contract", fed);
  assert.ok(started(back));
  assert.ok(back.previous, "the dropped record is kept");
  assert.ok(back.previous.history.some((h) => h.event === "drop"));
});

test("example 11: feed adds and starts s39-6; it is dropped; its spec doesn't change. Feed leaves it dropped", () => {
  const p = project({ ranking: [39], items: () => ({}) });
  p.ok("feed");
  p.ok("event", "s39-6", "drop", "--detail", "not wanted");
  const fed = p.ok("feed");
  assert.equal(p.item().station, "dropped", "a drop stays a drop");
  assert.equal(p.item().previous ?? null, null);
  assert.match(fed, /Nothing to feed/);
});
