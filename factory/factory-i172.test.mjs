// Factory item i172: a project has several factories, defined in `.factory/factories.ts`, each its
// own ordered list of the engine's stations and its own number at a time. No file means one
// factory, `main`, with today's stations. An item belongs to one factory and moves through its
// list; the feed fills each factory to its own number; a bad definition stops the engine.
//
// Through the real `factory` command, in throwaway projects: stand-ins for orca (which makes each
// workspace as a git worktree), gh (no issues, no PRs) and kim (which hands out nothing).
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
import { newItem } from "./machine.mjs";
import { itemAt } from "./test-helpers.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
// The engine's types and helper for a project's factories.ts.
const TYPES = join(import.meta.dirname, "factories.ts");
const TSC = join(import.meta.dirname, "..", "node_modules", ".bin", "tsc");

const TODAY = [
  "contract",
  "mockup",
  "build",
  "verify",
  "design",
  "walkthrough",
  "ci",
  "ci-fix",
  "merge",
  "retro",
];
const FAST = ["contract", "build", "verify", "ci", "ci-fix", "merge"];
const TERMINAL = ["deployable", "done", "dropped"];

// A factories.ts: `defs` is the list's TypeScript text inside defineFactories([...]).
const factoriesTs = (defs) =>
  `import { defineFactories } from ${JSON.stringify(TYPES)};

export default defineFactories([
${defs}
]);
`;
const def = (id, name, stations, parallel) =>
  `  {
    id: ${JSON.stringify(id)},
    name: ${JSON.stringify(name)},
    stations: ${JSON.stringify(stations)},
    parallel: ${parallel},
  },`;
const MAIN_AND_FAST = factoriesTs(
  [def("main", "Main line", TODAY, 3), def("fast", "Fast track", FAST, 2)].join(
    "\n",
  ),
);

function script(file, body) {
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
}

// A project with the given items (each `{ id, station, factory?, screens? }`; a station of
// "queued" is waiting to start), its state's parallel as given, its factories.ts when given (no
// file otherwise), linked to a factory in kim.
function setup({ factories = null, items = [], parallel = 3 }) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "i172-")));
  const bin = join(base, "bin");
  mkdirSync(bin);
  const ws = join(base, "ws");
  mkdirSync(ws);
  const orcaLog = join(base, "orca.log");
  writeFileSync(orcaLog, "");
  script(join(bin, "sandbox-exec"), 'shift 2\nexec "$@"');
  script(join(bin, "gh"), "echo '[]'");
  script(
    join(bin, "kim"),
    `if [ "$1" = factory ] && [ "$2" = wait ]; then sleep 120; echo '{"type":"events","cursor":null,"events":[]}'
else echo '{}'; fi`,
  );
  script(
    join(bin, "orca"),
    `echo "$*" >> ${JSON.stringify(orcaLog)}
if [ "$1" = worktree ]; then
  while [ "$#" -gt 0 ]; do
    case "$1" in --name) name="$2";; --branch) branch="$2";; --repo) repo="\${2#path:}";; esac
    shift
  done
  git -C "$repo" worktree add -q -b "$branch" ${JSON.stringify(ws)}/"$name" >&2
  echo "{\\"worktree\\":{\\"path\\":\\"${ws}/$name\\"}}"
else echo '{}'; fi`,
  );
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    FACTORY_ENGINE_HOME: join(base, "engine"),
    FACTORY_COMMAND: join(base, "cmd", "factory"),
    FACTORY_LAUNCH_AGENTS: join(base, "agents"),
    FACTORY_NO_RETRO: "1",
    FACTORY_NO_PROOF: "1",
  };
  for (const k of Object.keys(env)) {
    if (
      [
        "FACTORY_HOME",
        "FACTORY_SHARED",
        "FACTORY_PROJECT",
        "FACTORY_REPO",
        "FACTORY_PARENT_WORKTREE",
        "FACTORY_BOT",
      ].includes(k)
    )
      delete env[k];
  }
  const root = join(base, "repo");
  mkdirSync(join(root, ".factory"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "onesevenseventwo",
  repo: "me/onesevenseventwo",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, "home"))} },
  launchd: { label: "dev.factory.test-i172" },
};
`,
  );
  if (factories !== null)
    writeFileSync(join(root, ".factory", "factories.ts"), factories);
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
  const all = {};
  for (const it of items) {
    const n = Number(it.id.replace(/\D/g, ""));
    const item = {
      ...newItem({
        id: it.id,
        kind: "change",
        title: `Item ${it.id}`,
        source: { issue: n },
        screens: Boolean(it.screens),
      }),
      station: it.station,
    };
    if (it.station !== "queued") {
      const worktree = join(base, "busy-ws", it.id);
      mkdirSync(worktree, { recursive: true });
      Object.assign(item, { branch: `factory/${it.id}`, worktree });
    }
    // An item from before factories carries no `factory` at all.
    if (it.factory) item.factory = it.factory;
    else delete item.factory;
    all[it.id] = item;
  }
  mkdirSync(join(base, "state"), { recursive: true });
  const stateFile = join(base, "state", "state.json");
  writeFileSync(
    stateFile,
    JSON.stringify(
      {
        version: 1,
        items: all,
        ranking: [],
        line: "running",
        parallel,
        kim: { id: "f-i172", url: "https://kim.test/f/f-i172", cursor: 1 },
      },
      null,
      2,
    ),
  );
  const factory = (...args) =>
    spawnSync(process.execPath, [FACTORY, ...args, "--project", root], {
      cwd: base,
      env,
      encoding: "utf8",
    });
  const state = () => JSON.parse(readFileSync(stateFile, "utf8"));
  const editState = (fn) => {
    const s = state();
    fn(s);
    writeFileSync(stateFile, JSON.stringify(s, null, 2));
  };
  let next = 10;
  // Applies kim's events as the heartbeat does (`factory kim events --file`).
  const events = (...list) => {
    const file = join(base, `events-${next}.json`);
    writeFileSync(
      file,
      JSON.stringify({
        type: "events",
        cursor: next + list.length,
        events: list.map(([type, payload]) => ({
          id: ++next,
          type,
          payload,
          at: new Date().toISOString(),
        })),
      }),
    );
    return factory("kim", "events", "--file", file);
  };
  const launches = () =>
    readFileSync(orcaLog, "utf8")
      .split("\n")
      .filter((l) => l && !l.startsWith("worktree"));
  // Installs the factory on this throwaway machine (its guard and command, no agent), as a feed
  // that starts an item launches its station's session, and a launch needs the guard installed.
  const install = () => {
    const installed = factory("install", "--no-agent");
    assert.equal(
      installed.status,
      0,
      `${installed.stdout}\n${installed.stderr}`,
    );
  };
  return { base, root, factory, state, editState, events, launches, install };
}

const out = (r) => `${r.stdout}\n${r.stderr}`;
const ok = (r) => {
  assert.equal(r.status, 0, out(r));
  return r;
};
const snapshot = (p) =>
  JSON.parse(ok(p.factory("kim", "push", "--dry-run")).stdout);
const byId = (list) => Object.fromEntries(list.map((x) => [x.id, x]));

// `factory status`'s factories: each heading (`factory <id> (<name>): <n> at a time, …`) with the
// item ids printed under it, before the next heading.
function statusByFactory(text) {
  const groups = {};
  let current = null;
  for (const line of text.split("\n")) {
    const h = line.match(/^factory (\S+) \((.*)\): (\d+) at a time/);
    if (h) {
      current = h[1];
      groups[current] = { name: h[2], parallel: Number(h[3]), items: [] };
      continue;
    }
    const i = line.match(/^(i\d+)\s/);
    if (i && current) groups[current].items.push(i[1]);
  }
  return groups;
}

test("1. Given a project with no factories.ts, when the engine runs, then it has one factory `main` with today's stations and the state's parallel, and the line feeds as it does today", () => {
  const p = setup({
    parallel: 3,
    items: [
      { id: "i1", station: "contract" },
      { id: "i2", station: "build" },
      { id: "i3", station: "verify" },
      { id: "i101", station: "queued" },
    ],
  });
  const snap = snapshot(p);
  assert.ok(Array.isArray(snap.factories), "the snapshot carries factories");
  assert.equal(snap.factories.length, 1);
  const [main] = snap.factories;
  assert.equal(main.id, "main");
  assert.equal(typeof main.name, "string");
  assert.deepEqual(main.stations.slice(0, TODAY.length), TODAY);
  assert.ok(
    main.stations.length === TODAY.length ||
      (main.stations.length === TODAY.length + 1 &&
        main.stations.at(-1) === "deployable"),
    `main's stations: ${main.stations.join(", ")}`,
  );
  assert.equal(main.parallel, 3);
  assert.equal(main.working, 3);
  for (const i of snap.items) assert.equal(i.factory, "main");
  // Today's line: full at 3, so nothing is fed.
  const feed = ok(p.factory("feed", "--no-gh"));
  assert.match(out(feed), /At capacity \(3\/3\)/);
  assert.equal(p.state().items.i101.station, "queued");
});

test("2. Given factories.ts defines main (today's stations, 3 at a time) and fast (contract, build, verify, ci, ci-fix, merge; 2 at a time), when `factory status` runs, then it lists both factories with their numbers and each item under its factory", () => {
  const p = setup({
    factories: MAIN_AND_FAST,
    items: [
      { id: "i1", station: "contract", factory: "main" },
      { id: "i2", station: "build", factory: "fast" },
      { id: "i3", station: "verify", factory: "main" },
      { id: "i101", station: "queued", factory: "main" },
      { id: "i102", station: "queued", factory: "fast" },
    ],
  });
  const r = ok(p.factory("status"));
  const groups = statusByFactory(r.stdout);
  assert.deepEqual(Object.keys(groups).sort(), ["fast", "main"], r.stdout);
  assert.equal(groups.main.name, "Main line");
  assert.equal(groups.main.parallel, 3);
  assert.equal(groups.fast.name, "Fast track");
  assert.equal(groups.fast.parallel, 2);
  assert.deepEqual(groups.main.items.sort(), ["i1", "i101", "i3"], r.stdout);
  assert.deepEqual(groups.fast.items.sort(), ["i102", "i2"], r.stdout);

  // One item's status names its factory.
  const one = ok(p.factory("status", "i2"));
  assert.match(one.stdout, /^factory: fast$/m);

  // The snapshot kim receives carries both factories, as defined, with what each works now.
  const snap = snapshot(p);
  const f = byId(snap.factories);
  assert.deepEqual(
    snap.factories.map((x) => x.id),
    ["main", "fast"],
  );
  assert.deepEqual(f.main, {
    id: "main",
    name: "Main line",
    stations: TODAY,
    parallel: 3,
    working: 2,
  });
  assert.deepEqual(f.fast, {
    id: "fast",
    name: "Fast track",
    stations: FAST,
    parallel: 2,
    working: 1,
  });
  const items = byId(snap.items);
  assert.equal(items.i2.factory, "fast");
  assert.equal(items.i102.factory, "fast");
  assert.equal(items.i1.factory, "main");
});

test("3. Given screens item i200 in fast at verify, when it passes verify, then it moves to ci (fast has no design station) with its verdict on the new head", () => {
  const p = itemAt("verify", {
    id: "i200",
    item: { factory: "fast", screens: true },
  });
  writeFileSync(join(p.root, ".factory", "factories.ts"), MAIN_AND_FAST);
  p.factory(p.work, "event", p.id, "verify-pass", "--no-launch");
  const item = p.state();
  assert.equal(item.station, "ci");
  assert.equal(item.factory, "fast");
  assert.equal(item.verdict.sha, p.head());
});

test("3b. Given screens item i202 in fast at contract with no agreed mockup, when the contract is ok, then it moves to build (fast has no mockup station)", () => {
  const p = itemAt("contract", {
    id: "i202",
    item: { factory: "fast", screens: true, mockupAgreed: false },
  });
  writeFileSync(join(p.root, ".factory", "factories.ts"), MAIN_AND_FAST);
  // A screen item's scenarios record a walkthrough at both widths.
  const manifest = JSON.parse(
    readFileSync(join(p.hidden, "manifest.json"), "utf8"),
  );
  manifest.walkthrough = {
    command:
      "npx playwright test e2e/factory-i202.spec.ts --project=desktop --project=phone",
    videos: "test-results",
  };
  writeFileSync(
    join(p.hidden, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  p.factory(
    p.work,
    "event",
    p.id,
    "contract-ok",
    "--kind",
    "routine",
    "--size",
    "small",
    "--detail",
    "1 scenario",
    "--no-launch",
  );
  assert.equal(p.state().station, "build");
});

test("4. Given screens item i201 in main at verify, when it passes verify, then it moves to design, as today", () => {
  const p = itemAt("verify", {
    id: "i201",
    item: { factory: "main", screens: true },
  });
  writeFileSync(join(p.root, ".factory", "factories.ts"), MAIN_AND_FAST);
  p.factory(p.work, "event", p.id, "verify-pass", "--no-launch");
  const item = p.state();
  assert.equal(item.station, "design");
  assert.equal(item.verdict.sha, p.head());
});

test("5. Given main at 3 with 3 working and fast at 2 with 0 working, when the feed runs with a queued item in each, then it starts the fast item and not the main one", () => {
  const p = setup({
    factories: MAIN_AND_FAST,
    items: [
      { id: "i1", station: "contract", factory: "main" },
      { id: "i2", station: "build", factory: "main" },
      { id: "i3", station: "verify", factory: "main" },
      // The main item is first in order: only its factory being full keeps it back.
      { id: "i101", station: "queued", factory: "main" },
      { id: "i102", station: "queued", factory: "fast" },
    ],
  });
  p.install();
  const feed = ok(p.factory("feed", "--no-gh"));
  const s = p.state();
  assert.equal(s.items.i102.station, "contract", out(feed));
  assert.equal(s.items.i102.factory, "fast");
  assert.equal(s.items.i101.station, "queued");
  // Fed again: main is still full and fast has nothing queued, so nothing more starts.
  const again = ok(p.factory("feed", "--no-gh"));
  assert.equal(p.state().items.i101.station, "queued", out(again));
  assert.match(out(again), /At capacity \(3\/3\) in main/);
});

const refused = (factories, message) => {
  const p = setup({
    factories,
    items: [{ id: "i1", station: "build", factory: "main" }],
  });
  for (const args of [["status"], ["config"], ["feed", "--no-gh"]]) {
    const r = p.factory(...args);
    assert.notEqual(r.status, 0, `factory ${args.join(" ")} ran:\n${out(r)}`);
    assert.ok(
      out(r).includes(message),
      `factory ${args.join(" ")} didn't say "${message}":\n${out(r)}`,
    );
  }
  assert.equal(p.state().items.i1.station, "build", "nothing moved");
};

test("6. Given a factory that lists `buidl`, when the engine loads the project, then it refuses with `factory fast: unknown station buidl`", () => {
  refused(
    factoriesTs(
      [
        def("main", "Main line", TODAY, 3),
        def("fast", "Fast track", ["contract", "buidl", "verify"], 2),
      ].join("\n"),
    ),
    "factory fast: unknown station buidl",
  );
});

test("6b. Given a factory that lists `buidl`, when the project's typecheck runs, then it fails on the line with buidl; with `build` it passes", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "i172-tsc-")));
  writeFileSync(
    join(dir, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "ESNext",
        moduleResolution: "Bundler",
        strict: true,
        noEmit: true,
        allowImportingTsExtensions: true,
        skipLibCheck: true,
        types: [],
      },
      files: ["factories.ts"],
    }),
  );
  const lines = [
    `import { defineFactories } from ${JSON.stringify(TYPES)};`,
    `import type { Factory } from ${JSON.stringify(TYPES)};`,
    ``,
    `const fast: Factory = {`,
    `  id: "fast",`,
    `  name: "Fast track",`,
    `  stations: ["contract", "STATION", "verify", "ci", "merge"],`,
    `  parallel: 2,`,
    `};`,
    ``,
    `export default defineFactories([`,
    `  { id: "main", name: "Main line", stations: ["contract", "build"], parallel: 3 },`,
    `  fast,`,
    `]);`,
  ];
  const tsc = () =>
    spawnSync(TSC, ["-p", dir, "--pretty", "false"], {
      cwd: dir,
      encoding: "utf8",
    });
  const file = join(dir, "factories.ts");
  writeFileSync(file, lines.join("\n").replace("STATION", "build") + "\n");
  const good = tsc();
  assert.equal(good.status, 0, `a good definition fails:\n${out(good)}`);

  writeFileSync(file, lines.join("\n").replace("STATION", "buidl") + "\n");
  const bad = tsc();
  assert.notEqual(bad.status, 0, "buidl typechecks");
  const line = lines.findIndex((l) => l.includes("STATION")) + 1;
  assert.match(
    out(bad),
    new RegExp(`factories\\.ts\\(${line},\\d+\\): error`),
    out(bad),
  );
  assert.match(out(bad), /buidl/);
});

test("5b. Given two factories with the same id, a factory listing a station twice, or a factory with no stations, when the engine loads the project, then it refuses, naming the factory and the problem", () => {
  refused(
    factoriesTs(
      [
        def("main", "Main line", TODAY, 3),
        def("fast", "Fast track", FAST, 2),
        def("fast", "Fast again", ["contract", "build"], 1),
      ].join("\n"),
    ),
    "factory id fast is used twice",
  );
  refused(
    factoriesTs(
      [
        def("main", "Main line", TODAY, 3),
        def("fast", "Fast track", ["contract", "build", "verify", "build"], 2),
      ].join("\n"),
    ),
    "factory fast: station build is listed twice",
  );
  refused(
    factoriesTs(
      [
        def("main", "Main line", TODAY, 3),
        def("fast", "Fast track", [], 2),
      ].join("\n"),
    ),
    "factory fast: no stations",
  );
});

test("7. Given state from before factories (items with no factory), when the engine loads it with main and fast defined, then each item belongs to main and keeps its station", () => {
  const p = setup({
    factories: MAIN_AND_FAST,
    items: [
      { id: "i1", station: "build" },
      { id: "i2", station: "verify" },
      { id: "i101", station: "queued" },
    ],
  });
  const r = ok(p.factory("status"));
  const groups = statusByFactory(r.stdout);
  assert.ok(groups.main, `no main factory in the status:\n${r.stdout}`);
  assert.deepEqual(groups.main.items.sort(), ["i1", "i101", "i2"], r.stdout);
  assert.deepEqual(groups.fast?.items ?? [], [], r.stdout);
  const items = byId(snapshot(p).items);
  assert.equal(items.i1.factory, "main");
  assert.equal(items.i2.factory, "main");
  assert.equal(items.i101.factory, "main");
  const s = p.state();
  assert.equal(s.items.i1.station, "build");
  assert.equal(s.items.i2.station, "verify");
  assert.equal(s.items.i101.station, "queued");
  const f = byId(snapshot(p).factories);
  assert.equal(f.main.working, 2);
  assert.equal(f.fast.working, 0);
});

test("8. Given fast at 2 with 2 working, when the owner lowers fast to 1, then both carry on and no new fast item starts until one finishes; a change naming no factory sets main", () => {
  const p = setup({
    factories: MAIN_AND_FAST,
    items: [
      { id: "i1", station: "contract", factory: "fast" },
      { id: "i2", station: "build", factory: "fast" },
      { id: "i102", station: "queued", factory: "fast" },
    ],
  });
  p.install();
  const working = () =>
    Object.fromEntries(
      Object.values(p.state().items)
        .filter((i) => i.station !== "queued" && !TERMINAL.includes(i.station))
        .map((i) => [i.id, [i.station, i.history.length, i.waiting]]),
    );
  const before = working();
  ok(p.events(["parallel.changed", { to: 1, factory: "fast" }]));
  let f = byId(snapshot(p).factories);
  assert.equal(f.fast.parallel, 1);
  assert.equal(f.fast.working, 2);
  assert.equal(f.main.parallel, 3, "main's number is its own");
  assert.deepEqual(working(), before, "the working items are as they were");
  assert.deepEqual(p.launches(), [], "no session was launched or relaunched");

  const queued = () => p.state().items.i102.station === "queued";
  const feed = ok(p.factory("feed", "--no-gh"));
  assert.ok(queued(), out(feed));
  assert.match(out(feed), /At capacity \(2\/1\) in fast/);

  // One finishes: 1 working = 1, still nothing fed.
  p.editState((s) => (s.items.i1.station = "done"));
  const full = ok(p.factory("feed", "--no-gh"));
  assert.ok(queued(), out(full));
  assert.match(out(full), /At capacity \(1\/1\) in fast/);
  // The second finishes: room, and the fast item starts.
  p.editState((s) => (s.items.i2.station = "done"));
  ok(p.factory("feed", "--no-gh"));
  assert.equal(p.state().items.i102.station, "contract");

  // A change with no factory named is main's.
  ok(p.events(["parallel.changed", { to: 4 }]));
  f = byId(snapshot(p).factories);
  assert.equal(f.main.parallel, 4);
  assert.equal(f.fast.parallel, 1);
});
