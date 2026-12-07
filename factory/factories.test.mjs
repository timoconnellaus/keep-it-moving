// A project's factories (factories.mjs, README.md "Factories"): the definition's checks, the next
// station in an item's factory, each factory's number at a time, and, through the real `factory`
// command in a throwaway project, the refusals, `status`, the feed and kim's `parallel.changed`.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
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
import {
  factoryOf,
  mainFactory,
  parallelOf,
  route,
  validateFactories,
  workingIn,
} from "./factories.mjs";
import { toSnapshot } from "./kim.mjs";
import { apply, DEFAULT_STATIONS, newItem, nextStation } from "./machine.mjs";

const FAST = ["contract", "build", "verify", "ci", "ci-fix", "merge"];
const SHA = "abc1234";
const item = (fields = {}) => ({
  ...newItem({ id: "i1", kind: "change", title: "One" }),
  ...fields,
});

test("main's stations are today's line", () => {
  const main = mainFactory();
  assert.equal(main.id, "main");
  assert.deepEqual(main.stations.slice(0, 9), [
    "contract",
    "mockup",
    "build",
    "verify",
    "design",
    "walkthrough",
    "ci",
    "ci-fix",
    "merge",
  ]);
  assert.equal(
    newItem({ id: "i1", kind: "change", title: "x" }).factory,
    "main",
  );
});

test("the next station follows the item's factory, skipping the screens-only stations for other items", () => {
  const screens = item({ screens: true });
  const plain = item();
  assert.equal(nextStation(screens, "contract", FAST), "build");
  assert.equal(nextStation(screens, "verify", FAST), "ci");
  assert.equal(nextStation(screens, "contract"), "mockup");
  assert.equal(
    nextStation({ ...screens, mockupAgreed: true }, "contract"),
    "build",
  );
  assert.equal(nextStation(screens, "verify"), "design");
  assert.equal(nextStation(plain, "verify"), "ci");
  assert.equal(nextStation(plain, "contract"), "build");
  assert.equal(nextStation(plain, "ci"), "merge");
  assert.equal(nextStation(plain, "queued", FAST), "contract");
  assert.equal(
    nextStation(plain, "verify", ["contract", "build", "verify"]),
    "done",
  );
});

test("events move an item through its factory's stations", () => {
  const screens = item({ screens: true, station: "contract" });
  assert.equal(
    apply(screens, { type: "contract-ok", stations: FAST }).station,
    "build",
  );
  const verifying = item({ screens: true, station: "verify" });
  const fast = apply(verifying, {
    type: "verify-pass",
    sha: SHA,
    stations: FAST,
  });
  assert.equal(fast.station, "ci");
  assert.equal(fast.verdict.sha, SHA);
  assert.equal(
    apply(verifying, {
      type: "verify-pass",
      sha: SHA,
      stations: DEFAULT_STATIONS,
    }).station,
    "design",
  );
  // A factory with the design check but no walkthrough goes straight on after it.
  const design = item({ screens: true, station: "design" });
  const noWalk = ["contract", "build", "verify", "design", "ci", "merge"];
  const passed = apply(design, { type: "design-pass", stations: noWalk });
  assert.equal(passed.station, "ci");
  assert.equal(passed.waiting, null);
  assert.equal(apply(design, { type: "design-pass" }).station, "walkthrough");
});

test("a bad definition is refused, naming the factory and the problem", () => {
  const f = (fields) => ({
    id: "fast",
    name: "Fast",
    stations: FAST,
    parallel: 2,
    ...fields,
  });
  assert.deepEqual(validateFactories([f()]), []);
  assert.deepEqual(
    validateFactories([f({ stations: ["contract", "buidl"] })]),
    ["factory fast: unknown station buidl"],
  );
  assert.deepEqual(
    validateFactories([f({ stations: ["contract", "build", "build"] })]),
    ["factory fast: station build is listed twice"],
  );
  assert.deepEqual(validateFactories([f({ stations: [] })]), [
    "factory fast: no stations",
  ]);
  assert.deepEqual(validateFactories([f(), f()]), [
    "factory id fast is used twice",
  ]);
});

test("a factory's number is the owner's, then its definition's, then the state's", () => {
  const fast = { id: "fast", name: "Fast", stations: FAST, parallel: 2 };
  assert.equal(parallelOf({ parallel: 5 }, fast), 2);
  assert.equal(parallelOf({ parallel: 5, parallels: { fast: 1 } }, fast), 1);
  assert.equal(parallelOf({ parallel: 5 }, mainFactory()), 5);
});

test("an item from before factories belongs to main; the snapshot carries each factory", () => {
  const old = item({ station: "build" });
  delete old.factory;
  const project = {
    factories: [
      { id: "main", name: "Main", stations: DEFAULT_STATIONS, parallel: 3 },
      { id: "fast", name: "Fast", stations: FAST, parallel: 2 },
    ],
  };
  assert.equal(factoryOf(project, old).id, "main");
  const state = {
    items: {
      i1: old,
      i2: { ...item({ station: "verify" }), id: "i2", factory: "fast" },
      i3: { ...item({ station: "queued" }), id: "i3", factory: "fast" },
    },
    parallels: { fast: 1 },
    ranking: [],
    line: "running",
  };
  assert.equal(workingIn(state, project, project.factories[1]).length, 1);
  const snap = toSnapshot(state, {
    plan: { ranking: [], pulls: {}, waits: {}, stages: [] },
    machine: { pools: [], sessions: { busy: 0, max: 4 } },
    factories: project.factories,
  });
  assert.deepEqual(
    snap.factories.map(({ id, parallel, working }) => ({
      id,
      parallel,
      working,
    })),
    [
      { id: "main", parallel: 3, working: 1 },
      { id: "fast", parallel: 1, working: 1 },
    ],
  );
  assert.deepEqual(
    Object.fromEntries(snap.items.map((i) => [i.id, i.factory])),
    { i1: "main", i2: "fast", i3: "fast" },
  );
});

// A throwaway project (stand-in gh, orca and kim) with `items` in state and, when given, a
// factories.ts with `definition` as its source.
function setup({ items = {}, definition = null, parallel = 3 }) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "factories-")));
  const bin = join(base, "bin");
  mkdirSync(bin);
  const ws = join(base, "ws");
  mkdirSync(ws);
  const script = (name, body) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  script("sandbox-exec", 'shift 2\nexec "$@"');
  script("gh", "echo '[]'");
  script("kim", "echo '{}'");
  script(
    "orca",
    `if [ "$1" = worktree ]; then
  while [ "$#" -gt 0 ]; do
    case "$1" in --name) name="$2";; --branch) branch="$2";; --repo) repo="\${2#path:}";; esac
    shift
  done
  git -C "$repo" worktree add -q -b "$branch" ${JSON.stringify(ws)}/"$name" >&2
  echo "{\\"worktree\\":{\\"path\\":\\"${ws}/$name\\"}}"
else echo '{}'; fi`,
  );
  // The session's own factory settings are left out: the throwaway project is the only one.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("FACTORY_")),
  );
  Object.assign(env, {
    PATH: `${bin}:${process.env.PATH}`,
    FACTORY_ENGINE_HOME: join(base, "engine"),
    FACTORY_COMMAND: join(base, "cmd", "factory"),
    FACTORY_LAUNCH_AGENTS: join(base, "agents"),
    FACTORY_NO_RETRO: "1",
  });
  const root = join(base, "repo");
  mkdirSync(join(root, ".factory"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "factories-test",
  repo: "me/factories-test",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, "secret"))} },
  launchd: { label: "dev.factory.test-factories" },
};
`,
  );
  if (definition)
    writeFileSync(join(root, ".factory", "factories.ts"), definition);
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
  mkdirSync(join(base, "state"), { recursive: true });
  const stateFile = join(base, "state", "state.json");
  writeFileSync(
    stateFile,
    JSON.stringify({
      version: 1,
      items,
      ranking: [],
      line: "running",
      parallel,
      kim: { id: "f-test", url: "https://kim.test/f/f-test", cursor: 1 },
    }),
  );
  const factory = (...args) =>
    spawnSync(
      process.execPath,
      [join(import.meta.dirname, "factory.mjs"), ...args, "--project", root],
      { cwd: base, env, encoding: "utf8" },
    );
  const installed = factory("install", "--no-agent");
  assert.equal(installed.status, 0, installed.stderr);
  const state = () => JSON.parse(readFileSync(stateFile, "utf8"));
  const define = (src) =>
    writeFileSync(join(root, ".factory", "factories.ts"), src);
  return { base, factory, state, define };
}

const ENGINE_TYPES = JSON.stringify(join(import.meta.dirname, "factories.ts"));
const definition = (fastStations = FAST, fastParallel = 2) => `
import { defineFactories, type Factory } from ${ENGINE_TYPES};
const fast: Factory = {
  id: "fast",
  name: "Fast track",
  stations: ${JSON.stringify(fastStations)},
  parallel: ${fastParallel},
};
export default defineFactories([
  { id: "main", name: "Main line", stations: ["contract", "mockup", "build", "verify", "design", "walkthrough", "ci", "ci-fix", "merge"], parallel: 3 },
  fast,
]);
`;
const at = (id, station, factory) => ({
  ...newItem({
    id,
    kind: "change",
    title: `Item ${id}`,
    source: { issue: Number(id.slice(1)) },
  }),
  station,
  factory,
  ...(station === "queued"
    ? {}
    : { branch: `factory/${id}`, worktree: `/nowhere/${id}` }),
});
const said = (r) => `${r.stdout}\n${r.stderr}`;

test("a bad factories.ts stops every command that loads the project, naming the problem", () => {
  const p = setup({});
  p.define(definition(["contract", "buidl"]));
  for (const cmd of [["status"], ["config"], ["feed", "--no-gh"]]) {
    const r = p.factory(...cmd);
    assert.notEqual(r.status, 0, said(r));
    assert.match(said(r), /factory fast: unknown station buidl/);
  }
});

test("status heads each factory with its number and working count, its items under it", () => {
  const p = setup({
    definition: definition(),
    items: {
      i1: at("i1", "build", "main"),
      i2: at("i2", "verify", "fast"),
      i3: at("i3", "queued", "fast"),
    },
  });
  const r = p.factory("status");
  assert.equal(r.status, 0, said(r));
  const lines = r.stdout.split("\n");
  const main = lines.findIndex((l) =>
    l.startsWith("factory main (Main line): 3 at a time, 1 working"),
  );
  const fast = lines.findIndex((l) =>
    l.startsWith("factory fast (Fast track): 2 at a time, 1 working"),
  );
  assert.ok(main >= 0 && fast > main, r.stdout);
  assert.ok(lines.slice(main, fast).some((l) => l.startsWith("i1 ")));
  assert.ok(lines.slice(fast).some((l) => l.startsWith("i2 ")));
  assert.ok(lines.slice(fast).some((l) => l.startsWith("i3 ")));
  const one = p.factory("status", "i2");
  assert.match(one.stdout, /^factory: fast$/m);
});

test("the feed starts a queued item whose factory has room, passing over a full one", () => {
  const p = setup({
    definition: definition(),
    items: {
      i1: at("i1", "build", "main"),
      i2: at("i2", "verify", "main"),
      i3: at("i3", "ci", "main"),
      i10: at("i10", "queued", "main"),
      i20: at("i20", "queued", "fast"),
    },
  });
  const r = p.factory("feed", "--no-gh");
  assert.equal(r.status, 0, said(r));
  assert.equal(p.state().items.i20.station, "contract");
  assert.equal(p.state().items.i10.station, "queued");
});

test("kim's parallel.changed sets one factory's number; a full factory starts nothing new", () => {
  const p = setup({
    definition: definition(),
    items: {
      i1: at("i1", "build", "fast"),
      i2: at("i2", "verify", "fast"),
      i20: at("i20", "queued", "fast"),
    },
  });
  const file = join(p.base, "events.json");
  writeFileSync(
    file,
    JSON.stringify({
      type: "events",
      cursor: 5,
      events: [
        {
          id: 5,
          type: "parallel.changed",
          payload: { to: 1, factory: "fast" },
          at: new Date().toISOString(),
        },
      ],
    }),
  );
  const r = p.factory("kim", "events", "--file", file);
  assert.equal(r.status, 0, said(r));
  assert.equal(p.state().parallels.fast, 1);
  assert.equal(p.state().parallel, 3);
  const fed = p.factory("feed", "--no-gh");
  assert.match(said(fed), /At capacity \(2\/1\) in fast: i1, i2/);
  assert.equal(p.state().items.i20.station, "queued");
  const snap = JSON.parse(p.factory("kim", "push", "--dry-run").stdout);
  assert.deepEqual(
    snap.factories.map((f) => [f.id, f.parallel, f.working]),
    [
      ["main", 3, 0],
      ["fast", 1, 2],
    ],
  );
});

test("route sends a new item to the first factory whose takes matches, else the default, with the reason", () => {
  const project = {
    factories: [
      { ...mainFactory() },
      { id: "bugs", stations: FAST, parallel: 1, takes: { kind: "bug" } },
      { id: "fast", stations: FAST, parallel: 1, takes: { label: "small" } },
      {
        id: "design",
        stations: FAST,
        parallel: 1,
        takes: { kind: "change", screens: true, source: "issue" },
      },
    ],
  };
  const r = (x) => route(project, x);
  assert.deepEqual(
    r({ labels: ["bug", "small"], kind: "bug", source: "issue" }),
    {
      factory: "bugs",
      reason: "to bugs: kind bug",
    },
  );
  assert.deepEqual(r({ labels: ["small"], kind: "change", source: "issue" }), {
    factory: "fast",
    reason: "to fast: label small",
  });
  assert.equal(
    r({ kind: "change", screens: true, source: "issue" }).reason,
    "to design: kind change, screens, source issue",
  );
  // Every part must hold: a screens brief isn't design's.
  assert.deepEqual(r({ kind: "change", screens: true, source: "brief" }), {
    factory: "main",
    reason: "to main: default",
  });
  assert.equal(
    route(
      { ...project, defaultFactory: "fast" },
      { kind: "step", source: "step" },
    ).reason,
    "to fast: default",
  );
  assert.equal(route(null, { kind: "change" }).factory, "main");
});

test("a factory's takes is checked: an object of label, kind, screens and source, each a good value", () => {
  const f = (takes) => [
    { id: "fast", name: "Fast", stations: FAST, parallel: 1, takes },
  ];
  assert.deepEqual(validateFactories(f({ label: "small" })), []);
  assert.deepEqual(
    validateFactories(f({ kind: "change", screens: true, source: "issue" })),
    [],
  );
  assert.deepEqual(validateFactories(f({ kind: "feature" })), [
    "factory fast: takes kind feature, not one of bug, change, factory, step",
  ]);
  assert.deepEqual(validateFactories(f({ source: "pr" })), [
    "factory fast: takes source pr, not one of issue, brief, step",
  ]);
  assert.equal(validateFactories(f({ screens: "yes" })).length, 1);
  assert.equal(validateFactories(f({ label: "" })).length, 1);
  assert.equal(validateFactories(f({ size: "small" })).length, 1);
  assert.equal(validateFactories(f("small")).length, 1);
});
