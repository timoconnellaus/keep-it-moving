// Issue #173, through the real `factory` command in throwaway projects: an item's first step
// routes it to the right factory. A factory's `takes` (factories.ts) names what it takes; a new
// item goes to the first factory whose rule matches, else the project's default; `--factory`
// overrides; `factory move` moves a queued item; the contract sends one back to be routed
// (`reroute`). Stand-ins for gh (a small GitHub kept in a file), orca and kim.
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
import { itemAt, withExamples } from "./test-helpers.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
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
];
const FAST = ["contract", "build", "verify", "ci", "ci-fix", "merge"];

// A factories.ts from factories ({ id, stations?, parallel?, takes? }) and a named default.
function factoriesTs(list, defaultFactory = null) {
  const defs = list
    .map(
      (f) =>
        `  ${JSON.stringify({
          id: f.id,
          name: `${f.id} line`,
          stations: f.stations ?? (f.id === "main" ? TODAY : FAST),
          parallel: f.parallel ?? 3,
          ...(f.takes ? { takes: f.takes } : {}),
        })},`,
    )
    .join("\n");
  return `import { defineFactories } from ${JSON.stringify(TYPES)};

export default defineFactories([
${defs}
]);
${defaultFactory ? `export const defaultFactory = ${JSON.stringify(defaultFactory)};\n` : ""}`;
}

const issue = (number, labels = [], extra = {}) => ({
  number,
  title: `Issue ${number}`,
  labels: ["factory", ...labels].map((name) => ({ name })),
  body: withExamples(`Issue ${number}'s work.`),
  state: "OPEN",
  ...extra,
});

function script(file, body) {
  writeFileSync(file, body);
  chmodSync(file, 0o755);
}

// The stand-in gh: answers `issue view`/`issue list` and the blocked-by links' GraphQL (none).
function standInGh(bin, worldFile) {
  script(
    join(bin, "gh"),
    `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
const world = JSON.parse(fs.readFileSync(${JSON.stringify(worldFile)}, "utf8"));
const find = (n) => world.issues.find((i) => i.number === Number(n));
const node = (i) => ({ number: i.number, title: i.title, blockedBy: { nodes: [] } });
const [a, b] = args;
if (a === "api" && b === "graphql") {
  const one = args.find((x) => x.startsWith("number="));
  if (one) {
    const i = find(one.slice(7));
    console.log(JSON.stringify({ data: { repository: { issue: i ? node(i) : null } } }));
  } else
    console.log(JSON.stringify({ data: { repository: { issues: { nodes: world.issues.map(node) } } } }));
} else if (a === "issue" && b === "list") {
  console.log(JSON.stringify(world.issues.filter((i) => i.state === "OPEN")));
} else if (a === "issue" && b === "view") {
  const i = find(args.slice(2).find((x, k, all) => /^\\d+$/.test(x) && all[k - 1] !== "--repo"));
  if (!i) { console.error("no issue"); process.exit(1); }
  console.log(JSON.stringify(i));
} else if (a === "pr") console.log("[]");
else console.log("{}");
`,
  );
}

// A project with no stages: its issues (the stand-in GitHub), its factories.ts when given, and
// the items given ({ id, station, factory }).
function setup({ factories = null, issues = [], items = [] } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "routing-")));
  const bin = join(base, "bin");
  mkdirSync(bin);
  const ws = join(base, "ws");
  mkdirSync(ws);
  const worldFile = join(base, "world.json");
  writeFileSync(worldFile, JSON.stringify({ issues }));
  standInGh(bin, worldFile);
  script(join(bin, "sandbox-exec"), '#!/bin/sh\nshift 2\nexec "$@"\n');
  script(
    join(bin, "kim"),
    `#!/bin/sh
if [ "$1" = factory ] && [ "$2" = wait ]; then sleep 120; echo '{"type":"events","cursor":null,"events":[]}'
else echo '{}'; fi
`,
  );
  script(
    join(bin, "orca"),
    `#!/bin/sh
if [ "$1" = worktree ] && [ "$2" = create ]; then
  while [ "$#" -gt 0 ]; do
    case "$1" in --name) name="$2";; --branch) branch="$2";; --repo) repo="\${2#path:}";; esac
    shift
  done
  git -C "$repo" worktree add -q -b "$branch" ${JSON.stringify(ws)}/"$name" >&2
  echo "{\\"worktree\\":{\\"path\\":\\"${ws}/$name\\"}}"
else echo '{}'; fi
`,
  );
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
  name: "routing",
  repo: "me/routing",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, "home"))} },
  launchd: { label: "dev.factory.test-routing" },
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
        factory: it.factory ?? "main",
      }),
      station: it.station,
    };
    if (it.station !== "queued") {
      const worktree = join(base, "busy-ws", it.id);
      mkdirSync(worktree, { recursive: true });
      Object.assign(item, { branch: `factory/${it.id}`, worktree });
    }
    all[it.id] = item;
  }
  mkdirSync(join(base, "state"), { recursive: true });
  const stateFile = join(base, "state", "state.json");
  writeFileSync(
    stateFile,
    JSON.stringify({
      version: 1,
      items: all,
      ranking: [],
      line: "running",
      parallel: 3,
    }),
  );
  const factory = (...args) => {
    const r = spawnSync(
      process.execPath,
      [FACTORY, ...args, "--project", root],
      { cwd: base, env, encoding: "utf8" },
    );
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  };
  const state = () => JSON.parse(readFileSync(stateFile, "utf8"));
  const install = () => ok(factory("install", "--no-agent"));
  return { base, root, factory, state, install };
}

const ok = (r) => {
  assert.equal(r.status, 0, r.out);
  return r;
};
const refusedWith = (r, text) => {
  assert.notEqual(r.status, 0, r.out);
  assert.ok(r.out.includes(text), `didn't say "${text}":\n${r.out}`);
};
const routeOf = (item) => item.history[0].detail;

const FAST_SMALL = factoriesTs([
  { id: "main" },
  { id: "fast", takes: { label: "small" } },
]);

test("add issue routes by a label rule, and an item no rule takes goes to the default, saying why in its history", () => {
  const p = setup({
    factories: FAST_SMALL,
    issues: [issue(301, ["small"]), issue(302)],
  });
  ok(p.factory("add", "issue", "301"));
  ok(p.factory("add", "issue", "302"));
  const s = p.state();
  assert.equal(s.items.i301.factory, "fast");
  assert.equal(routeOf(s.items.i301), "to fast: label small");
  assert.equal(s.items.i302.factory, "main");
  assert.equal(routeOf(s.items.i302), "to main: default");
  assert.match(ok(p.factory("status", "i301")).out, /to fast: label small/);
});

test("the first matching rule in the file's order wins, and every part of a rule must hold", () => {
  const p = setup({
    factories: factoriesTs([
      { id: "main" },
      { id: "bugs", takes: { kind: "bug" } },
      { id: "fast", takes: { label: "small" } },
      {
        id: "design",
        takes: { kind: "change", screens: true, source: "issue" },
      },
    ]),
    issues: [issue(1, ["bug", "small"]), issue(2, ["small"]), issue(3)],
  });
  ok(p.factory("add", "issue", "1"));
  ok(p.factory("add", "issue", "2"));
  const s = p.state();
  assert.equal(s.items.i1.factory, "bugs");
  assert.equal(routeOf(s.items.i1), "to bugs: kind bug");
  assert.equal(s.items.i2.factory, "fast");
  ok(p.factory("add", "issue", "3", "--screens"));
  const i3 = p.state().items.i3;
  assert.equal(i3.factory, "design");
  assert.equal(routeOf(i3), "to design: kind change, screens, source issue");
});

test("a named defaultFactory takes what no rule does; with no factories.ts the default is main", () => {
  const named = setup({
    factories: factoriesTs(
      [{ id: "main" }, { id: "fast", takes: { label: "small" } }],
      "fast",
    ),
    issues: [issue(5)],
  });
  ok(named.factory("add", "issue", "5"));
  assert.equal(named.state().items.i5.factory, "fast");
  assert.equal(routeOf(named.state().items.i5), "to fast: default");

  const none = setup({ issues: [issue(6)] });
  ok(none.factory("add", "issue", "6"));
  assert.equal(none.state().items.i6.factory, "main");
  assert.equal(routeOf(none.state().items.i6), "to main: default");
});

test("a brief has no labels and is routed by its source", () => {
  const p = setup({
    factories: factoriesTs([
      { id: "main" },
      { id: "private", takes: { source: "brief" } },
    ]),
  });
  const brief = join(p.base, "brief.md");
  writeFileSync(brief, "# Brief\n");
  ok(p.factory("add", "brief", "sec-fix", "--title", "A fix", "--file", brief));
  const item = p.state().items["sec-fix"];
  assert.equal(item.factory, "private");
  assert.equal(routeOf(item), "to private: source brief");
});

test("--factory on add puts the item there whatever the rules say; an id the project doesn't have is refused, nothing added", () => {
  const p = setup({
    factories: factoriesTs([
      { id: "main" },
      { id: "fast", takes: { label: "small" } },
      { id: "design" },
    ]),
    issues: [issue(302, ["small"]), issue(303)],
  });
  ok(p.factory("add", "issue", "302", "--factory", "design"));
  const item = p.state().items.i302;
  assert.equal(item.factory, "design");
  assert.equal(routeOf(item), "to design: --factory");
  refusedWith(
    p.factory("add", "issue", "303", "--factory", "nope"),
    "no factory nope: this project's are main, fast, design",
  );
  assert.equal(p.state().items.i303, undefined);
});

test("factory move moves a queued item; one past queued, or to a factory the project doesn't have, is refused unchanged", () => {
  const p = setup({
    factories: factoriesTs([{ id: "main" }, { id: "fast" }]),
    items: [
      { id: "i301", station: "queued", factory: "fast" },
      { id: "i300", station: "build", factory: "fast" },
    ],
  });
  const r = ok(p.factory("move", "i301", "main"));
  assert.match(r.out, /i301/);
  let item = p.state().items.i301;
  assert.equal(item.factory, "main");
  assert.equal(item.station, "queued");
  assert.deepEqual(
    { event: item.history.at(-1).event, detail: item.history.at(-1).detail },
    { event: "move", detail: "from fast to main" },
  );
  refusedWith(
    p.factory("move", "i300", "main"),
    "i300 is at build; only a queued item moves",
  );
  assert.equal(p.state().items.i300.factory, "fast");
  refusedWith(
    p.factory("move", "i301", "nope"),
    "no factory nope: this project's are main, fast",
  );
  item = p.state().items.i301;
  assert.equal(item.factory, "main");
});

test("feed routes the issues it adds and starts them in their factory", () => {
  const p = setup({
    factories: FAST_SMALL,
    issues: [issue(7, ["small"])],
  });
  p.install();
  const r = ok(p.factory("feed"));
  const item = p.state().items.i7;
  assert.ok(item, r.out);
  assert.equal(item.factory, "fast");
  assert.equal(routeOf(item), "to fast: label small");
  assert.equal(item.station, "contract", r.out);
});

test("feed starts a new item in its routed factory while main is full, and waits, saying so, when that factory is full", () => {
  const rules = factoriesTs([
    { id: "main", parallel: 1 },
    { id: "fast", parallel: 1, takes: { label: "small" } },
  ]);
  const p = setup({
    factories: rules,
    issues: [issue(7, ["small"])],
    items: [{ id: "i50", station: "build", factory: "main" }],
  });
  p.install();
  const r = ok(p.factory("feed"));
  const item = p.state().items.i7;
  assert.ok(item, r.out);
  assert.equal(item.factory, "fast");
  assert.equal(item.station, "contract", r.out);
  assert.equal(p.state().items.i50.station, "build");

  // Fast full (main has room): the small issue isn't started; the feed says fast's reason.
  const q = setup({
    factories: rules,
    issues: [issue(8, ["small"])],
    items: [{ id: "i60", station: "build", factory: "fast" }],
  });
  q.install();
  const waits = ok(q.factory("feed"));
  assert.match(waits.out, /At capacity \(1\/1\) in fast/);
  assert.notEqual(q.state().items.i8?.station ?? "queued", "contract");
});

test("a takes with a kind outside the four stops every command, naming the factory and the value", () => {
  const p = setup({
    factories: factoriesTs([
      { id: "main" },
      { id: "design", takes: { kind: "feature" } },
    ]),
  });
  for (const args of [["status"], ["config"]])
    refusedWith(
      p.factory(...args),
      "factory design: takes kind feature, not one of bug, change, factory, step",
    );
  const missing = setup({
    factories: factoriesTs([{ id: "fast" }], "nope"),
  });
  refusedWith(missing.factory("status"), "defaultFactory nope");
});

test("the project's typecheck refuses a takes kind outside the four and accepts a label or a full rule", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "routing-tsc-")));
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
  const file = join(dir, "factories.ts");
  const tsc = (takes) => {
    writeFileSync(
      file,
      `import { defineFactories } from ${JSON.stringify(TYPES)};
export default defineFactories([
  { id: "fast", name: "Fast", stations: ["contract", "build"], parallel: 1, takes: ${takes} },
]);
`,
    );
    return spawnSync(TSC, ["-p", dir, "--pretty", "false"], {
      cwd: dir,
      encoding: "utf8",
    });
  };
  assert.equal(tsc(`{ label: "small" }`).status, 0);
  assert.equal(
    tsc(`{ kind: "change", screens: true, source: "issue" }`).status,
    0,
  );
  const bad = tsc(`{ kind: "feature" }`);
  assert.notEqual(bad.status, 0);
  assert.match(`${bad.stdout}${bad.stderr}`, /feature/);
});

// An item (itemAt) in fast, in a project whose factories are main and fast (or `factories`, a
// factories.ts), with stand-ins for gh and orca on its PATH; orca's calls go to `w.orcaLog`.
function inFast(station, item = {}, factories = null) {
  const bin = realpathSync(mkdtempSync(join(tmpdir(), "routing-bin-")));
  const worldFile = join(bin, "world.json");
  writeFileSync(worldFile, JSON.stringify({ issues: [issue(1)] }));
  standInGh(bin, worldFile);
  const orcaLog = join(bin, "orca.log");
  writeFileSync(orcaLog, "");
  script(
    join(bin, "orca"),
    `#!/bin/sh\necho "$@" >> ${JSON.stringify(orcaLog)}\necho '{}'\n`,
  );
  const PATH = process.env.PATH;
  process.env.PATH = `${bin}:${PATH}`;
  let w;
  try {
    w = itemAt(station, { item: { factory: "fast", ...item } });
  } finally {
    process.env.PATH = PATH;
  }
  writeFileSync(
    join(w.dir, "project", ".factory", "factories.ts"),
    factories ?? factoriesTs([{ id: "main" }, { id: "fast" }]),
  );
  return { ...w, orcaLog };
}

test("reroute from the contract sends the item back, queued in the default factory, with why; feed starts it at main's contract", () => {
  const w = inFast("contract", { pr: null });
  let r = w.run(w.work, "event", "i1", "reroute", "--detail", "adds a screen");
  assert.equal(r.status, 0, r.stderr);
  const item = w.state();
  assert.equal(item.station, "queued");
  assert.equal(item.factory, "main");
  assert.equal(item.waiting ?? null, null);
  assert.deepEqual(
    { event: item.history.at(-1).event, detail: item.history.at(-1).detail },
    { event: "reroute", detail: "back from fast: adds a screen" },
  );
  r = w.run(w.dir, "start", "i1", "--dry-run", "--no-gh");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout + r.stderr, /contract/);
});

test("reroute sends the item to the project's named defaultFactory, not main, and its workspace is cleaned up as after needs-issue", () => {
  const w = inFast(
    "contract",
    { pr: null },
    factoriesTs([{ id: "main" }, { id: "fast" }, { id: "slow" }], "slow"),
  );
  let r = w.run(w.work, "event", "i1", "reroute", "--detail", "adds a screen");
  assert.equal(r.status, 0, r.stderr);
  let item = w.state();
  assert.equal(item.station, "queued");
  assert.equal(item.factory, "slow");
  assert.equal(item.history.at(-1).detail, "back from fast: adds a screen");
  // Sent from the workspace, it is cleaned up by the next command outside it that is not a look.
  r = w.run(w.dir, "feed", "--dry-run");
  assert.equal(r.status, 0, r.stderr);
  item = w.state();
  assert.equal(item.worktree, null);
  assert.equal(item.retro ?? null, null);
  assert.match(readFileSync(w.orcaLog, "utf8"), /worktree rm --worktree path:/);
});

test("reroute needs --detail, and is refused from any station but the contract with no PR", () => {
  const w = inFast("contract", { pr: null });
  let r = w.run(w.dir, "event", "i1", "reroute");
  assert.notEqual(r.status, 0);
  assert.match(
    r.stderr,
    /reroute needs --detail: why the item isn't this factory's/,
  );
  assert.equal(w.state().station, "contract");
  const v = inFast("verify");
  r = v.run(v.dir, "event", "i1", "reroute", "--detail", "adds a screen");
  assert.notEqual(r.status, 0);
  assert.match(
    r.stderr,
    /i1 is at verify.*: only an item at the contract with no PR is sent back to be routed/,
  );
  assert.equal(v.state().station, "verify");
  assert.equal(v.state().factory, "fast");
  // At the contract with a PR: refused the same way, unchanged.
  const c = inFast("contract", { pr: 12 });
  r = c.run(c.dir, "event", "i1", "reroute", "--detail", "adds a screen");
  assert.notEqual(r.status, 0);
  assert.match(
    r.stderr,
    /i1 is at contract: only an item at the contract with no PR is sent back to be routed/,
  );
  assert.equal(c.state().station, "contract");
  assert.equal(c.state().factory, "fast");
  assert.equal(c.state().pr, 12);
});
