// Factory item i173: an item's first step routes it to the right factory. Each factory in
// `.factory/factories.ts` may have a `takes` rule over what is known when an item is added (its
// issue's labels, its kind, whether it is a screens item, its source); the first factory listed
// whose rule matches takes it, and the project's default factory (`main` unless it names another)
// takes the rest. `factory add` and the feed route; `--factory` overrides; `factory move` moves a
// queued item; a factory's contract can send an item back to be routed again.
//
// Through the real `factory` command, in throwaway projects: stand-ins for gh (a small GitHub in a
// file), orca (which makes each workspace as a git worktree) and kim (which hands out nothing).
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
const DESIGN = ["contract", "mockup", "build", "verify", "design", "merge"];

// A factory in factories.ts, with its `takes` rule when given.
const def = (id, stations, takes) =>
  `  {
    id: ${JSON.stringify(id)},
    name: ${JSON.stringify(`The ${id} line`)},
    stations: ${JSON.stringify(stations)},
    parallel: 3,${takes ? `\n    takes: ${JSON.stringify(takes)},` : ""}
  },`;
const factoriesTs = (defs, extra = "") =>
  `import { defineFactories } from ${JSON.stringify(TYPES)};
${extra}
export default defineFactories([
${defs.join("\n")}
]);
`;
const MAIN = def("main", TODAY);
const FAST_SMALL = def("fast", FAST, { label: "small" });
const DESIGN_CHANGE = def("design", DESIGN, { kind: "change" });

function script(file, body) {
  writeFileSync(file, body);
  chmodSync(file, 0o755);
}

const issue = (number, labels, extra = {}) => ({
  number,
  title: `Issue ${number}`,
  labels: labels.map((name) => ({ name })),
  body: withExamples(`Issue ${number}'s work.`),
  state: "OPEN",
  ...extra,
});

// The stand-in gh: a GitHub of { repo, issues, links } in a file. It answers `issue list`,
// `issue view`, the blocked-by links' GraphQL and an issue's REST lookup; anything else gets [].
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
  } else {
    const open = world.issues.filter((i) => i.state === "OPEN");
    console.log(JSON.stringify({ data: { repository: { issues: { nodes: open.map(node) } } } }));
  }
} else if (a === "api" && /issues\\/(\\d+)/.test(args.join(" "))) {
  const i = find(/issues\\/(\\d+)/.exec(args.join(" "))[1]);
  if (!i) { console.error("gh: Not Found (HTTP 404)"); process.exit(1); }
  console.log((1000 + i.number) + " " + i.state.toLowerCase());
} else if (a === "issue" && b === "list") {
  console.log(JSON.stringify(world.issues.filter((i) => i.state === "OPEN")));
} else if (a === "issue" && b === "view") {
  const i = find(args.slice(2).find((x, k, all) => /^\\d+$/.test(x) && all[k - 1] !== "--repo"));
  if (!i) { console.error("no issue"); process.exit(1); }
  console.log(JSON.stringify(i));
} else console.log("[]");
`,
  );
}

// A project with the given factories.ts text (none when null), open issues and items (each
// `{ id, station, factory }`), linked to a factory in kim.
function setup({ factories = null, issues = [], items = [] } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "i173-")));
  const bin = join(base, "bin");
  mkdirSync(bin);
  const ws = join(base, "ws");
  mkdirSync(ws);
  const worldFile = join(base, "world.json");
  writeFileSync(
    worldFile,
    JSON.stringify({ repo: "me/oneseventhree", issues, links: {} }),
  );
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
  name: "oneseventhree",
  repo: "me/oneseventhree",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, "home"))} },
  launchd: { label: "dev.factory.test-i173" },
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
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  const all = {};
  for (const it of items) {
    const item = {
      ...newItem({
        id: it.id,
        kind: "change",
        title: `Issue ${it.id.slice(1)}`,
        source: { issue: Number(it.id.slice(1)) },
        factory: it.factory,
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
    JSON.stringify(
      {
        version: 1,
        items: all,
        ranking: [],
        line: "running",
        parallel: 3,
        kim: { id: "f-i173", url: "https://kim.test/f/f-i173", cursor: 1 },
      },
      null,
      2,
    ),
  );
  const factory = (...args) => {
    const r = spawnSync(
      process.execPath,
      [FACTORY, ...args, "--project", root],
      { cwd: base, env, encoding: "utf8" },
    );
    return { status: r.status, out: `${r.stdout}\n${r.stderr}` };
  };
  const state = () => JSON.parse(readFileSync(stateFile, "utf8"));
  const install = () => ok(factory("install", "--no-agent"));
  return { base, root, factory, state, install };
}

const ok = (r) => {
  assert.equal(r.status, 0, r.out);
  return r;
};
// The details in an item's history.
const details = (item) => item.history.map((h) => h.detail).filter(Boolean);

test('1. Given fast takes label small and main is the default, when issue #300 labelled factory and small is added, then i300 is in fast and its history says "to fast: label small"', () => {
  const p = setup({
    factories: factoriesTs([MAIN, FAST_SMALL]),
    issues: [issue(300, ["factory", "small"])],
  });
  ok(p.factory("add", "issue", "300"));
  const item = p.state().items.i300;
  assert.equal(item.factory, "fast");
  assert.equal(item.station, "queued");
  assert.ok(
    details(item).includes("to fast: label small"),
    JSON.stringify(item.history),
  );
  // Its history, as the status shows it.
  const status = ok(p.factory("status", "i300"));
  assert.match(status.out, /factory: fast/);
  assert.match(status.out, /to fast: label small/);
});

test('2. Given the same rules, when issue #301 with no small label is added, then i301 is in main ("to main: default"); a factory with no rule takes nothing by routing', () => {
  const p = setup({
    // A factory with no rule, listed first, takes nothing.
    factories: factoriesTs([def("design", DESIGN), MAIN, FAST_SMALL]),
    issues: [issue(301, ["factory"]), issue(303, ["factory", "small"])],
  });
  ok(p.factory("add", "issue", "301"));
  const item = p.state().items.i301;
  assert.equal(item.factory, "main");
  assert.ok(
    details(item).includes("to main: default"),
    JSON.stringify(item.history),
  );
  ok(p.factory("add", "issue", "303"));
  assert.equal(p.state().items.i303.factory, "fast");
});

test('2b. Given a project that names fast its default factory and no rules, when an issue is added, then it is in fast ("to fast: default"); with no factories.ts it is in main', () => {
  const p = setup({
    factories: factoriesTs(
      [MAIN, def("fast", FAST)],
      'export const defaultFactory = "fast";\n',
    ),
    issues: [issue(304, ["factory"])],
  });
  ok(p.factory("add", "issue", "304"));
  const item = p.state().items.i304;
  assert.equal(item.factory, "fast");
  assert.ok(details(item).includes("to fast: default"));

  const plain = setup({ issues: [issue(305, ["factory", "small"])] });
  ok(plain.factory("add", "issue", "305"));
  const one = plain.state().items.i305;
  assert.equal(one.factory, "main");
  assert.ok(details(one).includes("to main: default"));
});

test("3. Given design takes kind change and fast takes label small, when an issue has both, then it goes to whichever factory is listed first", () => {
  const designFirst = setup({
    factories: factoriesTs([MAIN, DESIGN_CHANGE, FAST_SMALL]),
    issues: [issue(310, ["factory", "small"])],
  });
  ok(designFirst.factory("add", "issue", "310"));
  const a = designFirst.state().items.i310;
  assert.equal(a.kind, "change");
  assert.equal(a.factory, "design");
  assert.ok(details(a).includes("to design: kind change"));

  const fastFirst = setup({
    factories: factoriesTs([MAIN, FAST_SMALL, DESIGN_CHANGE]),
    issues: [issue(310, ["factory", "small"])],
  });
  ok(fastFirst.factory("add", "issue", "310"));
  const b = fastFirst.state().items.i310;
  assert.equal(b.factory, "fast");
  assert.ok(details(b).includes("to fast: label small"));
});

test("3b. Given design takes kind change, when a bug is added, then the rule doesn't match it and it goes to main", () => {
  const p = setup({
    factories: factoriesTs([MAIN, DESIGN_CHANGE]),
    issues: [issue(311, ["factory", "bug"])],
  });
  ok(p.factory("add", "issue", "311"));
  const item = p.state().items.i311;
  assert.equal(item.kind, "bug");
  assert.equal(item.factory, "main");
  assert.ok(details(item).includes("to main: default"));
});

test("4. Given fast takes label small and main is the default, when `factory add issue 302 --factory design` runs, then i302 is in design whatever the rules say; a factory the project doesn't have is refused", () => {
  const p = setup({
    factories: factoriesTs([MAIN, FAST_SMALL, def("design", DESIGN)]),
    issues: [issue(302, ["factory", "small"]), issue(306, ["factory"])],
  });
  ok(p.factory("add", "issue", "302", "--factory", "design"));
  const item = p.state().items.i302;
  assert.equal(item.factory, "design");
  assert.ok(
    details(item).some((d) => d.startsWith("to design")),
    JSON.stringify(item.history),
  );

  const r = p.factory("add", "issue", "306", "--factory", "nope");
  assert.notEqual(r.status, 0, r.out);
  assert.match(r.out, /no factory nope/);
  assert.match(r.out, /main, fast, design/);
  assert.equal(p.state().items.i306, undefined, "nothing added");
});

test("5. Given i300 queued in fast, when `factory move i300 main` runs, then i300 is in main, still queued, and its history says it was moved", () => {
  const p = setup({
    factories: factoriesTs([MAIN, FAST_SMALL]),
    items: [{ id: "i300", station: "queued", factory: "fast" }],
  });
  ok(p.factory("move", "i300", "main"));
  const item = p.state().items.i300;
  assert.equal(item.factory, "main");
  assert.equal(item.station, "queued");
  const last = item.history.at(-1);
  assert.equal(last.event, "move");
  assert.equal(last.detail, "from fast to main");
  // The status lists it under main now.
  const status = ok(p.factory("status", "i300"));
  assert.match(status.out, /factory: main/);
});

test("5b. Given i300 queued in fast, when it is moved to a factory the project doesn't have, then it refuses, naming the project's factories, and i300 stays in fast", () => {
  const p = setup({
    factories: factoriesTs([MAIN, FAST_SMALL]),
    items: [{ id: "i300", station: "queued", factory: "fast" }],
  });
  const r = p.factory("move", "i300", "nope");
  assert.notEqual(r.status, 0, r.out);
  assert.match(r.out, /no factory nope/);
  assert.match(r.out, /main, fast/);
  const item = p.state().items.i300;
  assert.equal(item.factory, "fast");
  assert.equal(item.history.at(-1).event, "queued");
});

test('6. Given i300 at build, when `factory move i300 main` runs, then it refuses: "i300 is at build; only a queued item moves"', () => {
  const p = setup({
    factories: factoriesTs([MAIN, FAST_SMALL]),
    items: [{ id: "i300", station: "build", factory: "fast" }],
  });
  const r = p.factory("move", "i300", "main");
  assert.notEqual(r.status, 0, r.out);
  assert.match(r.out, /i300 is at build; only a queued item moves/);
  const item = p.state().items.i300;
  assert.equal(item.factory, "fast");
  assert.equal(item.station, "build");
});

// An item at the contract in fast, as a real one is there, in a project with main and fast.
function atContractInFast(opts = {}) {
  const w = itemAt("contract", {
    ...opts,
    item: { factory: "fast", pr: null, ...(opts.item ?? {}) },
  });
  writeFileSync(
    join(w.root, ".factory", "factories.ts"),
    factoriesTs([MAIN, FAST_SMALL]),
  );
  return w;
}

test('7. Given an item at the contract in fast, when its contract sends it back as not small, then it goes to main at queued with "back from fast: adds a screen" in its history, and the feed would start it again in main', () => {
  const w = atContractInFast();
  assert.equal(w.state().factory, "fast");
  const r = w.run(
    w.work,
    "event",
    w.id,
    "reroute",
    "--detail",
    "adds a screen",
  );
  assert.equal(r.status, 0, r.stderr);
  let item = w.state();
  assert.equal(item.station, "queued");
  assert.equal(item.factory, "main");
  assert.equal(item.history.at(-1).event, "reroute");
  assert.equal(item.history.at(-1).detail, "back from fast: adds a screen");
  assert.equal(item.waiting ?? null, null, "no hold");
  // On to the next station: the feed would start it, in main.
  const feed = w.run(w.dir, "feed", "--dry-run", "--no-gh");
  assert.equal(feed.status, 0, feed.stderr);
  assert.match(feed.stdout, new RegExp(`would start ${w.id}`));
  const status = w.run(w.dir, "status");
  assert.equal(status.status, 0, status.stderr);
  const mainBlock = status.stdout.split(/^factory fast /m)[0];
  assert.match(mainBlock, /^factory main /m);
  assert.match(mainBlock, new RegExp(`^${w.id}\\s`, "m"));
  item = w.state();
  assert.equal(item.factory, "main");
});

test("7b. Given an item past the contract, or a send-back with no reason, when the contract sends it back, then it refuses and the item stays where it was", () => {
  const w = atContractInFast();
  let r = w.run(w.work, "event", w.id, "reroute");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /reroute needs --detail/);
  assert.equal(w.state().station, "contract");
  assert.equal(w.state().factory, "fast");

  const v = itemAt("verify", { item: { factory: "fast" } });
  writeFileSync(
    join(v.root, ".factory", "factories.ts"),
    factoriesTs([MAIN, FAST_SMALL]),
  );
  r = v.run(v.dir, "event", v.id, "reroute", "--detail", "adds a screen");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /only an item at the contract with no PR/);
  assert.equal(v.state().station, "verify");
  assert.equal(v.state().factory, "fast");
});

test('8. Given fast takes label small and main is the default, when the feed adds issue #300 labelled small, then it starts in fast with "to fast: label small" in its history', () => {
  const p = setup({
    factories: factoriesTs([MAIN, FAST_SMALL]),
    issues: [issue(300, ["factory", "small"])],
  });
  p.install();
  const feed = ok(p.factory("feed"));
  const item = p.state().items.i300;
  assert.ok(item, feed.out);
  assert.equal(item.factory, "fast");
  assert.equal(item.station, "contract", feed.out);
  assert.ok(
    details(item).includes("to fast: label small"),
    JSON.stringify(item.history),
  );
});

test("9. Given a rule naming a kind the engine doesn't have, when the engine loads the project, then it refuses, naming the factory and the kind", () => {
  const p = setup({
    factories: factoriesTs([MAIN, def("design", DESIGN, { kind: "feature" })]),
    items: [{ id: "i1", station: "build", factory: "main" }],
  });
  for (const args of [["status"], ["config"]]) {
    const r = p.factory(...args);
    assert.notEqual(r.status, 0, `factory ${args.join(" ")} ran:\n${r.out}`);
    assert.match(r.out, /factory design: .*feature/);
  }
  assert.equal(p.state().items.i1.station, "build", "nothing moved");
});

test("10. Given a factories.ts with takes rules, when the project's typecheck runs, then `takes: { label: \"small\" }` passes and a kind the engine doesn't have fails", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "i173-tsc-")));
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
  const text = (takes) =>
    [
      `import { defineFactories } from ${JSON.stringify(TYPES)};`,
      `export const defaultFactory = "main";`,
      `export default defineFactories([`,
      `  { id: "main", name: "Main", stations: ["contract", "build"], parallel: 3 },`,
      `  { id: "fast", name: "Fast", stations: ["contract", "build"], parallel: 2, takes: ${takes} },`,
      `  { id: "design", name: "Design", stations: ["contract", "mockup"], parallel: 1, takes: { kind: "change", screens: true, source: "issue" } },`,
      `]);`,
      ``,
    ].join("\n");
  const tsc = () =>
    spawnSync(TSC, ["-p", dir, "--pretty", "false"], {
      cwd: dir,
      encoding: "utf8",
    });
  const file = join(dir, "factories.ts");
  writeFileSync(file, text('{ label: "small" }'));
  const good = tsc();
  assert.equal(
    good.status,
    0,
    `a good definition fails:\n${good.stdout}${good.stderr}`,
  );
  writeFileSync(file, text('{ kind: "feature" }'));
  const bad = tsc();
  assert.notEqual(bad.status, 0, "kind feature typechecks");
  assert.match(`${bad.stdout}${bad.stderr}`, /feature/);
});
