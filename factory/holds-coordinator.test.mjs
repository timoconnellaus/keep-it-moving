// Issue #303: a factory-fault hold is the coordinator's, never the owner's. Its card names the
// coordinator, and a fix issue nothing builds is one the coordinator must feed; a resolve the
// coordinator sends says so in the item's history.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { toSnapshot } from "./kim.mjs";
import { apply, newItem } from "./machine.mjs";

const A = "a1b2c3d4e5f6";

const run = (item, ...events) =>
  events.reduce(
    (i, e) => apply(i, typeof e === "string" ? { type: e } : e),
    item,
  );

const item = (id, extra = {}) =>
  newItem({ id, kind: "change", title: `Item ${id}`, ...extra });

const atVerify = (id = "i1") =>
  run(item(id, { source: { issue: 900 } }), "start", "contract-ok", {
    type: "built",
    sha: A,
    pr: 9,
  });

const BLOCK = {
  type: "blocked",
  summary: "The e2e browser can't start.",
  detail: "Chromium fails to launch in the sandbox",
  prevent: "a browser check before the build",
};

const factoryHold = (issues = [283]) =>
  run(atVerify(), { ...BLOCK, class: "factory", issues });

const card = (held, ...others) => {
  const items = Object.fromEntries([held, ...others].map((i) => [i.id, i]));
  const snap = toSnapshot(
    { items, gates: {} },
    { plan: { stages: [], ranking: [], pulls: {} } },
  );
  return snap.items.find((i) => i.id === held.id);
};

// An item built from issue n, at a given station.
const from = (id, n, station) => ({
  ...item(id, { source: { issue: n } }),
  station,
});

test("a factory hold's activity names the coordinator, with no gate for the owner", () => {
  const c = card(factoryHold());
  assert.equal(c.waiting.class, "factory");
  assert.equal(c.waiting.gate, null);
  assert.match(c.activity, /^With the coordinator \(a factory fix\): /);
  assert.doesNotMatch(c.activity, /Waiting on a factory fix/);
});

test("a fix issue no item builds is one the coordinator must feed, before the reason", () => {
  const c = card(factoryHold());
  assert.match(
    c.activity,
    /^With the coordinator \(a factory fix\): the coordinator must feed #283 · factory problem: .*\(#283\)$/,
  );
});

test("an item from the fix issue that was dropped builds nothing: the coordinator must still feed it", () => {
  const c = card(factoryHold(), from("i2", 283, "dropped"));
  assert.match(c.activity, /the coordinator must feed #283/);
});

test("an item from the fix issue, queued, building or merged, feeds it", () => {
  for (const station of ["queued", "build", "merge", "deployable", "done"]) {
    const c = card(factoryHold(), from("i2", 283, station));
    assert.match(c.activity, /^With the coordinator \(a factory fix\): /);
    assert.match(c.activity, /#283/);
    assert.doesNotMatch(c.activity, /must feed/, station);
  }
});

test("only the fix issues nothing builds are named; the phrase survives a long reason's cut", () => {
  const held = run(atVerify(), {
    ...BLOCK,
    summary: "x".repeat(800),
    class: "factory",
    issues: [283, 284],
  });
  const c = card(held, from("i2", 284, "build"));
  assert.match(c.activity, /must feed #283 · /);
  assert.doesNotMatch(c.activity, /must feed #284/);
  assert.ok(c.activity.length <= 500);
});

test("a spec hold is the coordinator's, as before", () => {
  const c = card(run(atVerify(), { ...BLOCK, class: "spec" }));
  assert.match(c.activity, /^Waiting on the coordinator: /);
  assert.doesNotMatch(c.activity, /must feed/);
  assert.equal(c.waiting.gate, null);
});

const lastResolve = (c) =>
  c.history.findLast((h) => /^Dealt with/.test(h.title));

test("a resolve the coordinator sent is titled as theirs; the owner's and the fix check's are as before", () => {
  const held = run(atVerify(), { ...BLOCK, class: "spec" });
  const mark = (i) => ({
    ...i,
    history: [
      ...i.history.slice(0, -1),
      { ...i.history.at(-1), by: "coordinator" },
    ],
  });
  const coordinator = card(
    mark(run(held, { type: "resolve", detail: "settled" })),
  );
  assert.equal(lastResolve(coordinator).title, "Dealt with by the coordinator");
  assert.notEqual(lastResolve(coordinator).actor, "owner");
  const owner = card(
    run(held, { type: "resolve", answered: true, detail: "go" }),
  );
  assert.equal(lastResolve(owner).title, "Dealt with");
  const fix = card(
    run(factoryHold(), { type: "resolve", fix: true, detail: "in" }),
  );
  assert.equal(lastResolve(fix).title, "Dealt with");
});

// A project with one item at verify in a workspace of its own, and a way to run `factory` in it.
function setup() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "holds-coord-")));
  const root = join(base, "repo");
  mkdirSync(join(root, ".factory"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "holds",
  repo: "me/holds",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, ".home"))} },
};
`,
  );
  const git = (...a) => execFileSync("git", a, { cwd: root, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  git(
    "-c",
    "user.email=f@x",
    "-c",
    "user.name=f",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "start",
  );
  const worktree = join(base, "workspace");
  mkdirSync(worktree, { recursive: true });
  const i1 = {
    ...newItem({ id: "i1", kind: "change", title: "Item i1" }),
    station: "verify",
    branch: "factory/i1",
    worktree,
    pr: 10,
  };
  mkdirSync(join(base, "state"), { recursive: true });
  const statePath = join(base, "state", "state.json");
  writeFileSync(
    statePath,
    JSON.stringify({
      version: 1,
      items: { i1 },
      ranking: [],
      line: "running",
      parallel: 1,
    }),
  );
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("FACTORY_")),
  );
  env.FACTORY_ENGINE_HOME = join(base, "engine");
  env.FACTORY_NO_RETRO = "1";
  const factory = (cwd, ...args) =>
    spawnSync(
      process.execPath,
      [join(import.meta.dirname, "factory.mjs"), ...args, "--project", root],
      {
        cwd,
        env,
        encoding: "utf8",
      },
    );
  const state = () => JSON.parse(readFileSync(statePath, "utf8"));
  return { base, worktree, factory, state };
}

test("factory event resolve from outside every workspace is the coordinator's, in kim's history", () => {
  const p = setup();
  const blocked = p.factory(
    p.worktree,
    "event",
    "i1",
    "blocked",
    "--class",
    "spec",
    "--summary",
    "The spec contradicts the code.",
    "--prevent",
    "a clearer spec",
    "--detail",
    "the two disagree",
    "--no-launch",
  );
  assert.equal(blocked.status, 0, blocked.stderr);
  const resolved = p.factory(
    p.base,
    "event",
    "i1",
    "resolve",
    "--detail",
    "settled",
    "--no-launch",
  );
  assert.equal(resolved.status, 0, resolved.stderr);
  const s = p.state();
  assert.equal(s.items.i1.waiting, null);
  const entry = s.items.i1.history.at(-1);
  assert.equal(entry.event, "resolve");
  assert.equal(entry.by, "coordinator");
  const c = toSnapshot(
    { ...s, gates: {} },
    { plan: { stages: [], ranking: [], pulls: {} } },
  ).items.find((i) => i.id === "i1");
  const h = lastResolve(c);
  assert.equal(h.title, "Dealt with by the coordinator");
  assert.notEqual(h.actor, "owner");
});
