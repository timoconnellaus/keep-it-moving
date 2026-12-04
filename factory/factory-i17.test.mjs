// Factory item i17 (issue #17): every hold is triaged as a factory fault, a spec defect or a
// product choice, and a retry that would fail the same way again is refused.
//
// The coordinator's answers on the issue (2026-12-04) are the examples:
//   1. a product choice goes to the owner through today's decision gate, unchanged; only holds
//      classed `product` reach the owner's decisions in kim.
//   2. a spec defect is held with class `spec`; kim shows it as waiting on the coordinator (a note,
//      not a decision); the coordinator amends the spec and sends `resolve --detail`, which
//      relaunches the station with the detail.
//   3. `blocked` needs `--class factory|spec|product` (the old `--factory` means `--class factory`);
//      `contract-drift` is `spec`; stuck, the CI fix limit and ci-silent are `factory`; the
//      coordinator can reclassify with `factory event <id> reclass --class …`.
//   4. `blocked --class factory --issue <n>` (repeatable) links issues instead of filing one;
//      without `--issue` it files one, as today. When every linked issue is closed, reconcile
//      relaunches the item's station and notes it in the history.
//   5. a retry repeats "the same way" when the station and class are the same, there is no new
//      head commit, no linked fix has merged, and no `resolve` with a detail has arrived since the
//      last hold: then a `resolve` with no detail is refused, and decisionOptions leaves out retry.
//   6. a hold shows what waits behind it: items held on the same linked issue, and stage steps
//      whose Needs include the held step, in status and in kim's snapshot.
//   7. `blocked` and `contract-drift` need `--prevent <text>`, recorded on the hold; `factory
//      measures` and the snapshot count holds per station and class.
//
// Each test drives the real `factory` command against a throwaway project: a git repository with a
// config, its state in a temporary folder, and items whose workspaces are git repositories. `gh`,
// `orca` and `kim` are stand-ins on the PATH: `gh` answers from a JSON file the test controls (the
// linked issues' states, the PR's head) and logs every call; `orca` logs every session launched.
//
// Where the engine keeps a hold's class is the builder's choice: a hold "is classed X" when one of
// the fields of the item's `waiting` is exactly X.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { newItem } from "./machine.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const REPO = "me/seventeen";
const tmp = (name) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)));

const FAKE_GH = `
const fs = require("node:fs");
const file = process.env.FAKE_GH_FILE;
const args = process.argv.slice(2);
fs.appendFileSync(file + ".log", JSON.stringify(args) + "\\n");
const data = JSON.parse(fs.readFileSync(file, "utf8"));
const save = () => fs.writeFileSync(file, JSON.stringify(data, null, 2));
const number = () => {
  for (let k = 2; k < args.length; k++) {
    if (args[k] === "--repo") { k++; continue; }
    if (/^#?\\d+$/.test(args[k])) return Number(args[k].replace("#", ""));
  }
  const m = args.join(" ").match(/issues\\/(\\d+)/);
  return m ? Number(m[1]) : null;
};
const issue = (n) => {
  const state = data.issues[n] ?? "OPEN";
  return {
    number: n,
    title: "Factory: a fix",
    state,
    closed: state === "CLOSED",
    stateReason: state === "CLOSED" ? "COMPLETED" : null,
    closedAt: state === "CLOSED" ? "2026-12-04T00:00:00Z" : null,
    labels: [{ name: "factory" }, { name: "factory-fix" }],
    url: "https://github.com/${REPO}/issues/" + n,
  };
};
const [a, b] = args;
let out = "[]";
if (a === "issue" && b === "create") {
  const n = data.next++;
  data.issues[n] = "OPEN";
  save();
  out = "https://github.com/${REPO}/issues/" + n;
} else if (a === "issue" && b === "view") out = JSON.stringify(issue(number()));
else if (a === "issue" && b === "list") {
  const i = args.indexOf("--state");
  const want = i >= 0 ? args[i + 1].toUpperCase() : "OPEN";
  out = JSON.stringify(
    Object.keys(data.issues)
      .map((n) => issue(Number(n)))
      .filter((x) => want === "ALL" || x.state === want),
  );
} else if (a === "api") {
  const n = number();
  if (n != null) {
    const x = issue(n);
    out = JSON.stringify({ ...x, state: x.state.toLowerCase() });
  }
} else if (a === "pr" && b === "view") {
  const pr = data.prs[number()] ?? {};
  out = JSON.stringify({
    number: number(),
    state: pr.state ?? "OPEN",
    headRefOid: pr.head ?? "0000000",
    statusCheckRollup: [],
    mergeCommit: null,
    mergeable: "MERGEABLE",
  });
}
process.stdout.write(out + "\\n");
`;

const FAKE_ORCA = `
const fs = require("node:fs");
fs.appendFileSync(process.env.FAKE_ORCA_LOG, JSON.stringify(process.argv.slice(2)) + "\\n");
process.stdout.write(JSON.stringify({ ok: true, worktree: { path: "/nowhere" } }) + "\\n");
`;

const FAKE_KIM = `process.stdout.write("{}\\n");`;

function script(dir, name, body) {
  const file = join(dir, name);
  writeFileSync(file, `#!${process.execPath}\n${body}`);
  chmodSync(file, 0o755);
}

const git = (cwd, ...a) =>
  execFileSync("git", a, { cwd, encoding: "utf8", stdio: "pipe" }).trim();

function commit(cwd, message) {
  git(
    cwd,
    "-c",
    "user.email=f@x",
    "-c",
    "user.name=f",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    message,
  );
  return git(cwd, "rev-parse", "HEAD");
}

// A project with `items` ({ id, station, ...fields }), each with a workspace that is a linked git
// worktree of the project, as the factory's workspaces are. `stages` (optional) is what the config's stages.read returns.
function project(items, { stages = null } = {}) {
  const base = tmp("i17");
  const root = join(base, "repo");
  mkdirSync(join(root, ".factory"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "seventeen",
  repo: ${JSON.stringify(REPO)},
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, ".home"))} },
  ${stages ? `stages: { read: () => (${JSON.stringify(stages)}), where: "docs/stages/" },` : ""}
};
`,
  );
  git(root, "init", "-q", "-b", "main");
  commit(root, "start");
  // The engine reads the stages from origin's main, fetched (README, "Stages"): the repository is
  // its own origin, so the fetch finds the start commit.
  git(root, "remote", "add", "origin", root);

  const engine = join(base, "engine");
  mkdirSync(join(engine, "bin"), { recursive: true });
  writeFileSync(join(engine, "bin", "guard.mjs"), "// stand-in guard\n");

  const bin = join(base, "bin");
  mkdirSync(bin, { recursive: true });
  script(bin, "gh", FAKE_GH);
  script(bin, "orca", FAKE_ORCA);
  script(bin, "kim", FAKE_KIM);
  const ghFile = join(base, "gh.json");
  const orcaLog = join(base, "orca.log");
  writeFileSync(orcaLog, "");
  writeFileSync(`${ghFile}.log`, "");

  const state = {
    version: 1,
    items: {},
    ranking: [],
    line: "running",
    parallel: 5,
  };
  const prs = {};
  for (const { id, station, ...extra } of items) {
    const worktree = join(base, "ws", id);
    mkdirSync(join(base, "ws"), { recursive: true });
    git(root, "worktree", "add", "-q", "-b", `factory/${id}`, worktree);
    const head = commit(worktree, `work on ${id}`);
    const item = {
      ...newItem({
        id,
        kind: extra.kind ?? "change",
        title: `Item ${id}`,
        source: extra.source ?? { issue: Number(id.replace(/\D/g, "")) || 1 },
      }),
      station,
      branch: `factory/${id}`,
      worktree,
      ...extra,
    };
    state.items[id] = item;
    if (item.pr) prs[item.pr] = { state: "OPEN", head };
  }
  state.gates = {};
  state.kim = {
    id: "f17",
    url: "https://kim.example/f17",
    repo: REPO,
    cursor: null,
  };
  mkdirSync(join(base, "state"), { recursive: true });
  writeFileSync(
    join(base, "state", "state.json"),
    JSON.stringify(state, null, 2),
  );
  writeFileSync(
    ghFile,
    JSON.stringify({ issues: {}, prs, next: 900 }, null, 2),
  );

  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    FACTORY_ENGINE_HOME: engine,
    FACTORY_NO_RETRO: "1",
    // The engine's scenario run at verify runs before the command returns, not in the background.
    FACTORY_VERIFY_INLINE: "1",
    FAKE_GH_FILE: ghFile,
    FAKE_ORCA_LOG: orcaLog,
  };
  for (const k of [
    "FACTORY_HOME",
    "FACTORY_SHARED",
    "FACTORY_PROJECT",
    "FACTORY_REPO",
    "FACTORY_BOT",
  ])
    delete env[k];

  const p = {
    base,
    root,
    run: (cwd, ...args) =>
      spawnSync(process.execPath, [FACTORY, ...args, "--project", root], {
        cwd,
        env,
        encoding: "utf8",
      }),
    ws: (id) => join(base, "ws", id),
    state: () =>
      JSON.parse(readFileSync(join(base, "state", "state.json"), "utf8")),
    item: (id) => p.state().items[id],
    edit: (id, fn) => {
      const s = p.state();
      s.items[id] = fn(s.items[id]);
      writeFileSync(
        join(base, "state", "state.json"),
        JSON.stringify(s, null, 2),
      );
    },
    gh: (fn) => {
      const d = JSON.parse(readFileSync(ghFile, "utf8"));
      fn(d);
      writeFileSync(ghFile, JSON.stringify(d, null, 2));
    },
    ghCalls: () =>
      readFileSync(`${ghFile}.log`, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l)),
    launches: () =>
      readFileSync(orcaLog, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l))
        .filter((a) => a[0] === "agent" && a[1] === "launch"),
    // As the owner, the coordinator or the heartbeat: outside every item's workspace.
    owner: (...args) => p.run(base, ...args),
    snapshot: () => {
      rmSync(join(base, "state", "kim", "measures.json"), { force: true });
      const r = p.run(base, "kim", "push", "--dry-run");
      assert.equal(r.status, 0, r.stderr);
      return JSON.parse(r.stdout);
    },
  };
  return p;
}

// A session in the item's workspace says it can't finish its station.
function block(
  p,
  id,
  cls,
  { issues = [], prevent = PREVENT, flags = [] } = {},
) {
  return p.run(
    p.ws(id),
    "event",
    id,
    "blocked",
    ...(cls ? ["--class", cls] : []),
    ...issues.flatMap((n) => ["--issue", String(n)]),
    ...(prevent ? ["--prevent", prevent] : []),
    ...flags,
    "--summary",
    "The session couldn't finish its station.",
    "--detail",
    "The details of what went wrong.",
    "--no-launch",
  );
}

const PREVENT =
  "A check on the walkthrough's captions before the build would have caught it";

const ok = (r) => assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
const refused = (r) =>
  assert.notEqual(r.status, 0, `expected a refusal:\n${r.stdout}`);

// The hold "is classed `cls`": one of the waiting's fields is exactly that word.
const heldAs = (item, cls) => {
  assert.ok(item.waiting, `${item.id} isn't held`);
  assert.ok(
    Object.values(item.waiting).includes(cls),
    `${item.id}'s hold isn't classed ${cls}: ${JSON.stringify(item.waiting)}`,
  );
};

const decisionGate = (snap, id) =>
  snap.gates.find(
    (g) => g.item === id && g.type === "decision" && g.status === "open",
  ) ?? null;
const snapItem = (snap, id) => snap.items.find((i) => i.id === id);
const optionIds = (gate) => gate.decision.options.map((o) => o.id);

// ---------------------------------------------------------------------------------------------

test("1. Given a builder at build, when it sends blocked without --class, with an unknown class, or without --prevent, then each is refused and the item isn't held", () => {
  const p = project([{ id: "i701", station: "build" }]);
  refused(block(p, "i701", null));
  assert.equal(p.item("i701").waiting, null);
  refused(block(p, "i701", "banana"));
  assert.equal(p.item("i701").waiting, null);
  refused(block(p, "i701", "product", { prevent: null }));
  assert.equal(p.item("i701").waiting, null);
  assert.equal(p.item("i701").station, "build");
});

test("2. Given a verifier at verify, when it sends blocked --class product --prevent, then the item is held as a product choice with what would have prevented it, and kim offers the owner today's decision", () => {
  const p = project([{ id: "i701", station: "verify", pr: 50 }]);
  ok(block(p, "i701", "product"));
  const item = p.item("i701");
  heldAs(item, "product");
  assert.ok(
    JSON.stringify(item.waiting).includes(PREVENT),
    JSON.stringify(item.waiting),
  );
  const status = p.owner("status", "i701");
  ok(status);
  assert.ok(status.stdout.includes(PREVENT), status.stdout);
  const gate = decisionGate(p.snapshot(), "i701");
  assert.ok(gate, "no decision gate for a product hold");
  assert.deepEqual(optionIds(gate), ["send-back", "retry", "drop"]);
});

test("3. Given a verifier at verify, when it sends blocked with the old --factory flag, then it means --class factory: a factory-fix issue is filed, the item waits on it, and kim shows a note, not a decision", () => {
  const p = project([{ id: "i701", station: "verify", pr: 50 }]);
  ok(block(p, "i701", null, { flags: ["--factory"] }));
  const created = p
    .ghCalls()
    .filter((a) => a[0] === "issue" && a[1] === "create");
  assert.equal(created.length, 1, "no factory-fix issue filed");
  assert.ok(created[0].includes("factory-fix"));
  const item = p.item("i701");
  heldAs(item, "factory");
  assert.match(JSON.stringify(item.waiting), /#?900\b/);
  const snap = p.snapshot();
  assert.equal(
    decisionGate(snap, "i701"),
    null,
    "a factory hold opened a decision for the owner",
  );
  assert.equal(snapItem(snap, "i701").waiting.gate, null);
});

test("4. Given a verifier at verify, when it sends blocked --class factory --issue 714 --issue 715, then both issues are linked, none is filed, and kim shows a note, not a decision", () => {
  const p = project([{ id: "i701", station: "verify", pr: 50 }]);
  p.gh((d) => {
    d.issues[714] = "OPEN";
    d.issues[715] = "OPEN";
  });
  ok(block(p, "i701", "factory", { issues: [714, 715] }));
  assert.equal(
    p.ghCalls().filter((a) => a[0] === "issue" && a[1] === "create").length,
    0,
    "a new issue was filed although the hold links existing ones",
  );
  const item = p.item("i701");
  heldAs(item, "factory");
  const waiting = JSON.stringify(item.waiting);
  assert.match(waiting, /714/);
  assert.match(waiting, /715/);
  const snap = p.snapshot();
  assert.equal(decisionGate(snap, "i701"), null);
  const shown = JSON.stringify(snapItem(snap, "i701").waiting);
  assert.match(shown, /714/);
  assert.match(shown, /715/);
});

test("5. Given an item held as a factory fault on #714 and #715, when reconcile runs with only #714 closed it stays held, and when both are closed it relaunches the station by itself and notes it in the history", () => {
  const p = project([{ id: "i701", station: "verify", pr: 50 }]);
  p.gh((d) => {
    d.issues[714] = "OPEN";
    d.issues[715] = "OPEN";
  });
  ok(block(p, "i701", "factory", { issues: [714, 715] }));
  const heldHistory = p.item("i701").history.length;

  p.gh((d) => (d.issues[714] = "CLOSED"));
  ok(p.owner("reconcile"));
  assert.ok(p.item("i701").waiting, "released while #715 is still open");
  assert.equal(p.launches().length, 0);

  // Scenarios that pass: the engine runs them before it launches the verifier (README, "Verify").
  const scen = join(p.base, ".home", "scenarios", "i701");
  mkdirSync(scen, { recursive: true });
  writeFileSync(join(scen, "ok.txt"), "ok\n");
  writeFileSync(
    join(scen, "manifest.json"),
    JSON.stringify({
      files: [{ from: "ok.txt", to: "checks/factory-i701.txt" }],
      commands: ["true"],
    }),
  );
  p.gh((d) => (d.issues[715] = "CLOSED"));
  ok(p.owner("reconcile"));
  const item = p.item("i701");
  assert.equal(
    item.waiting,
    null,
    "still held after every linked issue closed",
  );
  assert.equal(item.station, "verify");
  const added = item.history.slice(heldHistory);
  assert.ok(added.length > 0, "nothing noted in the history");
  assert.match(JSON.stringify(added), /71[45]/);
  const launched = p.launches();
  assert.equal(launched.length, 1, "the verifier's session wasn't relaunched");
  assert.ok(launched[0].some((a) => String(a).includes(p.ws("i701"))));
});

test("6. Given the contract at its station, when it sends contract-drift, then it needs --prevent, and the item is held as a spec defect that kim shows as waiting on the coordinator, not as a decision", () => {
  const p = project([{ id: "i702", station: "contract" }]);
  const drift = (...extra) =>
    p.run(
      p.ws("i702"),
      "event",
      "i702",
      "contract-drift",
      "--detail",
      "docs/stages/89.md step 4 contradicts src/worker/hub.ts",
      ...extra,
      "--no-launch",
    );
  refused(drift());
  assert.equal(p.item("i702").waiting, null);
  ok(drift("--prevent", PREVENT));
  const item = p.item("i702");
  heldAs(item, "spec");
  assert.ok(JSON.stringify(item.waiting).includes(PREVENT));
  const snap = p.snapshot();
  assert.equal(
    decisionGate(snap, "i702"),
    null,
    "a spec hold opened a decision for the owner",
  );
  const shown = snapItem(snap, "i702");
  assert.match(`${shown.activity} ${shown.waiting?.reason}`, /coordinator/i);
});

test("7. Given an item held as a spec defect, when the coordinator sends resolve --detail, then the station's session is relaunched with the detail in its prompt", () => {
  const p = project([{ id: "i702", station: "contract" }]);
  ok(
    p.run(
      p.ws("i702"),
      "event",
      "i702",
      "contract-drift",
      "--detail",
      "the spec contradicts itself",
      "--prevent",
      PREVENT,
      "--no-launch",
    ),
  );
  const amended = "The spec now says the list is sorted by date, newest first";
  ok(p.owner("event", "i702", "resolve", "--detail", amended));
  const item = p.item("i702");
  assert.equal(item.waiting, null);
  assert.equal(item.station, "contract");
  const launched = p.launches();
  assert.equal(launched.length, 1, "the contract wasn't relaunched");
  const prompt = launched[0][launched[0].indexOf("--prompt") + 1];
  assert.ok(prompt.includes(amended), prompt);
});

test("8. Given holds the engine raises itself (stuck on the same finding, past the CI fix limit, no CI run), then each is classed a factory fault and none asks the owner for a decision", () => {
  const p = project([
    { id: "i703", station: "verify", pr: 53, bounces: 1, repeats: 1 },
    {
      id: "i704",
      station: "ci",
      pr: 54,
      ciFixes: 3,
      verdict: { sha: "abc1234", model: "fable", at: "2026-12-04T00:00:00Z" },
    },
    { id: "i705", station: "ci", pr: 55 },
  ]);
  ok(
    p.run(
      p.ws("i703"),
      "event",
      "i703",
      "verify-fail",
      "--repeat",
      "--summary",
      "The same finding is still there.",
      "--detail",
      "scenario 3 still fails",
      "--no-launch",
    ),
  );
  ok(
    p.owner(
      "event",
      "i704",
      "ci-failed",
      "--detail",
      "typecheck failed",
      "--no-launch",
    ),
  );
  ok(
    p.owner(
      "event",
      "i705",
      "ci-silent",
      "--detail",
      "no check started in 45 min",
      "--no-launch",
    ),
  );
  const snap = p.snapshot();
  for (const id of ["i703", "i704", "i705"]) {
    heldAs(p.item(id), "factory");
    assert.equal(
      decisionGate(snap, id),
      null,
      `${id} asks the owner for a decision`,
    );
  }
  assert.match(p.item("i703").waiting.reason, /stuck/);
});

test("9. Given an item held as a spec defect, when the coordinator sends reclass --class product, then it is a product choice and kim asks the owner; an unknown class, or a reclass from the item's own session, is refused", () => {
  const p = project([{ id: "i702", station: "contract" }]);
  ok(
    p.run(
      p.ws("i702"),
      "event",
      "i702",
      "contract-drift",
      "--detail",
      "the spec contradicts itself",
      "--prevent",
      PREVENT,
      "--no-launch",
    ),
  );
  refused(
    p.run(
      p.ws("i702"),
      "event",
      "i702",
      "reclass",
      "--class",
      "product",
      "--no-launch",
    ),
  );
  heldAs(p.item("i702"), "spec");
  refused(
    p.owner("event", "i702", "reclass", "--class", "banana", "--no-launch"),
  );
  heldAs(p.item("i702"), "spec");
  ok(p.owner("event", "i702", "reclass", "--class", "product", "--no-launch"));
  const item = p.item("i702");
  heldAs(item, "product");
  assert.ok(item.waiting, "reclass released the hold");
  assert.ok(
    decisionGate(p.snapshot(), "i702"),
    "no decision for the owner after reclass to product",
  );
});

test("10. Given an item held again at the same station and class with nothing new since its last hold, then kim leaves out retry, a resolve with no detail is refused, and a resolve with a detail is taken", () => {
  const p = project([{ id: "i706", station: "verify", pr: 56 }]);
  ok(block(p, "i706", "product"));
  ok(p.owner("event", "i706", "resolve", "--no-launch"));
  assert.equal(p.item("i706").waiting, null);
  ok(block(p, "i706", "product"));

  const gate = decisionGate(p.snapshot(), "i706");
  assert.ok(gate, "no decision gate");
  assert.ok(
    !optionIds(gate).includes("retry"),
    `retry offered: ${optionIds(gate)}`,
  );
  assert.ok(optionIds(gate).includes("drop"));

  refused(p.owner("event", "i706", "resolve", "--no-launch"));
  assert.ok(
    p.item("i706").waiting,
    "a bare resolve released an unchanged failure",
  );
  ok(
    p.owner(
      "event",
      "i706",
      "resolve",
      "--detail",
      "Use the layout from the second mockup",
      "--no-launch",
    ),
  );
  assert.equal(p.item("i706").waiting, null);
});

test("11. Given an item held again at the same station and class after an answer (resolve with a detail) since its last hold, then it isn't a repeat: retry is offered and a bare resolve is taken", () => {
  const p = project([{ id: "i707", station: "verify", pr: 57 }]);
  ok(block(p, "i707", "product"));
  ok(
    p.owner(
      "event",
      "i707",
      "resolve",
      "--detail",
      "The owner chose the shorter wording",
      "--no-launch",
    ),
  );
  ok(block(p, "i707", "product"));
  heldAs(p.item("i707"), "product");
  const gate = decisionGate(p.snapshot(), "i707");
  assert.ok(gate);
  assert.ok(optionIds(gate).includes("retry"), `no retry: ${optionIds(gate)}`);
  ok(p.owner("event", "i707", "resolve", "--no-launch"));
  assert.equal(p.item("i707").waiting, null);
});

test("12. Given an item held again at the same station and class after a new head commit since its last hold, then it isn't a repeat: retry is offered and a bare resolve is taken", () => {
  const p = project([{ id: "i708", station: "verify", pr: 58 }]);
  ok(block(p, "i708", "product"));
  ok(p.owner("event", "i708", "resolve", "--no-launch"));
  const head = commit(p.ws("i708"), "a new commit");
  p.gh((d) => (d.prs[58].head = head));
  ok(p.owner("reconcile"));
  ok(block(p, "i708", "product"));
  heldAs(p.item("i708"), "product");
  const gate = decisionGate(p.snapshot(), "i708");
  assert.ok(gate);
  assert.ok(optionIds(gate).includes("retry"), `no retry: ${optionIds(gate)}`);
  ok(p.owner("event", "i708", "resolve", "--no-launch"));
  assert.equal(p.item("i708").waiting, null);
});

test("13. Given an item held again at the same station but in another class, then it isn't a repeat: retry is offered and a bare resolve is taken", () => {
  const p = project([{ id: "i709", station: "verify", pr: 59 }]);
  ok(block(p, "i709", "spec"));
  heldAs(p.item("i709"), "spec");
  ok(p.owner("event", "i709", "resolve", "--no-launch"));
  ok(block(p, "i709", "product"));
  heldAs(p.item("i709"), "product");
  const gate = decisionGate(p.snapshot(), "i709");
  assert.ok(gate);
  assert.ok(optionIds(gate).includes("retry"), `no retry: ${optionIds(gate)}`);
  ok(p.owner("event", "i709", "resolve", "--no-launch"));
  assert.equal(p.item("i709").waiting, null);
});

test("14. Given holds on the same linked issue and a held stage step another step needs, then each hold shows what waits behind it in status and in kim's snapshot, and nothing unrelated", () => {
  const stages = [
    {
      stage: 91,
      name: "Trades",
      file: "docs/stages/91-trades.md",
      built: 1,
      total: 3,
      inProgress: 1,
      next: [{ id: "3", text: "The quote." }],
      steps: [
        { id: "1", text: "The job.", state: "built", needs: [] },
        { id: "2", text: "The job sheet.", state: "in progress", needs: [] },
        { id: "3", text: "The quote.", state: "not built", needs: [] },
      ],
    },
    {
      stage: 92,
      name: "Invoices",
      file: "docs/stages/92-invoices.md",
      built: 0,
      total: 1,
      inProgress: 0,
      next: [],
      steps: [
        {
          id: "1",
          text: "The invoice.",
          state: "not built",
          needs: [{ stage: 91, step: "2", raw: "91.2" }],
        },
      ],
    },
  ];
  const p = project(
    [
      {
        id: "s91-2",
        station: "verify",
        pr: 60,
        kind: "step",
        source: { stage: 91, step: 2 },
      },
      { id: "i711", station: "verify", pr: 61 },
      { id: "i712", station: "verify", pr: 62 },
      { id: "i713", station: "verify", pr: 63 },
    ],
    { stages },
  );
  p.gh((d) => {
    d.issues[714] = "OPEN";
    d.issues[715] = "OPEN";
  });
  ok(block(p, "s91-2", "product"));
  ok(block(p, "i711", "factory", { issues: [714] }));
  ok(block(p, "i712", "factory", { issues: [714] }));
  ok(block(p, "i713", "factory", { issues: [715] }));

  // The step behind it, by its id or in the specs' words ("Stage 92, step 1").
  const behindStep = /s92-1|92\.1|stage 92,? step 1\b/i;
  const status = (id) => {
    const r = p.owner("status", id);
    ok(r);
    return r.stdout;
  };
  assert.match(status("s91-2"), behindStep);
  assert.doesNotMatch(status("s91-2"), /s91-3|91\.3/);
  assert.match(status("i711"), /i712/);
  assert.doesNotMatch(status("i711"), /i713/);

  const snap = p.snapshot();
  const shown = (id) => JSON.stringify(snapItem(snap, id).waiting);
  assert.match(shown("s91-2"), behindStep);
  assert.match(shown("i711"), /i712/);
  assert.doesNotMatch(shown("i711"), /i713/);
});

test("15. Given finished items that were held at verify (two product choices, one spec defect), then factory measures and kim's snapshot count holds per station and class", () => {
  const p = project([
    { id: "i721", station: "verify", pr: 71 },
    { id: "i722", station: "verify", pr: 72 },
    { id: "i723", station: "verify", pr: 73 },
  ]);
  ok(block(p, "i721", "product"));
  ok(block(p, "i722", "product"));
  ok(block(p, "i723", "spec"));
  // They went on to merge.
  for (const id of ["i721", "i722", "i723"])
    p.edit(id, (i) => ({
      ...i,
      station: "done",
      waiting: null,
      worktree: null,
      history: [
        ...i.history,
        {
          at: new Date().toISOString(),
          event: "merged",
          station: "done",
          detail: "abc1234",
        },
      ],
    }));

  const r = p.owner("measures");
  ok(r);
  const lines = r.stdout.split("\n");
  assert.ok(
    lines.some((l) => /verify/.test(l) && /product/.test(l) && /\b2\b/.test(l)),
    `no count of 2 product holds at verify:\n${r.stdout}`,
  );
  assert.ok(
    lines.some((l) => /verify/.test(l) && /spec/.test(l) && /\b1\b/.test(l)),
    `no count of 1 spec hold at verify:\n${r.stdout}`,
  );
  const m = JSON.stringify(p.snapshot().measures);
  assert.match(m, /product/);
  assert.match(m, /spec/);
});
