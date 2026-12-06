// Issue #70, through the `factory` command: issues are built in order by GitHub's blocked-by
// links. A stand-in `gh` keeps a small GitHub (issues, their states and links) in a file: it
// answers `issue list`/`issue view`, the links' GraphQL query, and the REST calls that add one.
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
const tmp = (name) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)));

const issue = (number, extra = {}) => ({
  number,
  title: `Issue ${number}`,
  labels: [{ name: "factory" }],
  body: withExamples(`Issue ${number}'s work.`),
  state: "OPEN",
  ...extra,
});

// The stand-in gh: the world is { repo, issues, links: { "<n>": [m, ...] }, fail }.
function standInGh(bin, worldFile, log) {
  writeFileSync(
    join(bin, "gh"),
    `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, args.join(" ") + "\\n");
const world = JSON.parse(fs.readFileSync(${JSON.stringify(worldFile)}, "utf8"));
const find = (n) => world.issues.find((i) => i.number === Number(n));
const node = (i) => ({
  number: i.number,
  title: i.title,
  blockedBy: {
    nodes: (world.links[i.number] ?? []).map((m) => ({
      number: m,
      state: find(m)?.state ?? "OPEN",
      repository: { nameWithOwner: world.repo },
    })),
  },
});
const [a, b] = args;
if (a === "api" && b === "graphql") {
  if (world.fail) { console.error("HTTP 502: Bad Gateway (https://api.github.com/graphql)"); process.exit(1); }
  const one = args.find((x) => x.startsWith("number="));
  if (one) {
    const i = find(one.slice(7));
    console.log(JSON.stringify({ data: { repository: { issue: i ? node(i) : null } } }));
  } else {
    const open = world.issues.filter((i) => i.state === "OPEN" && i.labels.some((l) => l.name === "factory"));
    console.log(JSON.stringify({ data: { repository: { issues: { nodes: open.map(node) } } } }));
  }
} else if (a === "api" && args.includes("POST")) {
  const n = Number(/issues\\/(\\d+)\\/dependencies\\/blocked_by/.exec(args.join(" "))[1]);
  const id = Number(args.find((x) => x.startsWith("issue_id=")).slice(9));
  world.links[n] = [...(world.links[n] ?? []), id - 1000];
  fs.writeFileSync(${JSON.stringify(worldFile)}, JSON.stringify(world));
  console.log("{}");
} else if (a === "api") {
  const m = /issues\\/(\\d+)/.exec(args.join(" "));
  const i = m && find(m[1]);
  if (!i) { console.error("gh: Not Found (HTTP 404)"); process.exit(1); }
  console.log((1000 + i.number) + " " + i.state.toLowerCase());
} else if (a === "issue" && b === "list") {
  console.log(JSON.stringify(world.issues.filter((i) => i.state === "OPEN")));
} else if (a === "issue" && b === "view") {
  const i = find(args.slice(2).find((x, k, all) => /^\\d+$/.test(x) && all[k - 1] !== "--repo"));
  if (!i) { console.error("no issue"); process.exit(1); }
  console.log(JSON.stringify(i));
} else process.exit(1);
`,
  );
  chmodSync(join(bin, "gh"), 0o755);
}

// A project with no stages, whose issues and links are the world given.
function setup({ issues, links = {}, items = {}, fail = false }) {
  const base = tmp("i70");
  const root = join(base, "repo");
  mkdirSync(join(root, ".factory"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "seventy",
  repo: "me/seventy",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, "hidden"))} },
};
`,
  );
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  mkdirSync(join(base, "state"));
  const stateFile = join(base, "state", "state.json");
  writeFileSync(
    stateFile,
    JSON.stringify({
      version: 1,
      items,
      ranking: [],
      line: "running",
      parallel: 2,
    }),
  );
  const bin = join(base, "bin");
  mkdirSync(bin);
  const worldFile = join(base, "world.json");
  const world = (w) => writeFileSync(worldFile, JSON.stringify(w));
  world({ repo: "me/seventy", issues, links, fail });
  const ghLog = join(base, "gh.log");
  writeFileSync(ghLog, "");
  standInGh(bin, worldFile, ghLog);
  writeFileSync(join(bin, "orca"), "#!/bin/sh\necho '{}'\n");
  chmodSync(join(bin, "orca"), 0o755);
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("FACTORY_")),
  );
  Object.assign(env, {
    PATH: `${bin}:${process.env.PATH}`,
    FACTORY_ENGINE_HOME: join(base, "engine"),
    FACTORY_NO_RETRO: "1",
  });
  const factory = (...args) => {
    const r = spawnSync(
      process.execPath,
      [FACTORY, ...args, "--project", root],
      {
        cwd: base,
        env,
        encoding: "utf8",
      },
    );
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  };
  const read = () => JSON.parse(readFileSync(worldFile, "utf8"));
  const change = (fn) => {
    const w = read();
    fn(w);
    world(w);
  };
  const close = (n) =>
    change((w) => {
      w.issues.find((i) => i.number === n).state = "CLOSED";
    });
  const state = () => JSON.parse(readFileSync(stateFile, "utf8"));
  return { factory, state, close, change, read };
}

const queued = (n, extra = {}) => ({
  [`i${n}`]: {
    ...newItem({
      id: `i${n}`,
      kind: "change",
      title: `Issue ${n}`,
      source: { issue: n },
    }),
    ...extra,
  },
});

test("an issue with an open blocker isn't fed, and is fed once the blocker closes", () => {
  // #10 would go first (the oldest), but #16 blocks it.
  const p = setup({ issues: [issue(10), issue(16)], links: { 10: [16] } });
  let r = p.factory("feed", "--dry-run");
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /would add and start i16/);
  assert.match(r.out, /i10 waits on #16/);
  // The queue shows it in its own section.
  r = p.factory("queue");
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /i16 .*\(frees 1 waiting\)/);
  assert.match(r.out, /waiting:\ni10 .*\(waits on #16\)/);
  p.close(16);
  r = p.factory("feed", "--dry-run");
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /would add and start i10/);
});

test("a queued issue item waits on its blocker; start refuses it without --force; feed starts it once the blocker closes", () => {
  const p = setup({
    issues: [issue(10), issue(16)],
    links: { 10: [16] },
    items: { ...queued(10), ...queued(16, { station: "contract" }) },
  });
  let r = p.factory("feed", "--dry-run");
  assert.equal(r.status, 0, r.out);
  assert.doesNotMatch(r.out, /would start i10/);
  assert.match(r.out, /Nothing to feed: .*i10 waits on #16/);
  r = p.factory("start", "i10", "--dry-run");
  assert.notEqual(r.status, 0);
  assert.match(r.out, /i10 waits on #16: it starts once they close/);
  r = p.factory("start", "i10", "--dry-run", "--force");
  assert.equal(r.status, 0, r.out);
  p.close(16);
  r = p.factory("feed", "--dry-run");
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /would start i10/);
});

test("a blocker whose item is merged counts as closed, though its issue is still open", () => {
  const p = setup({
    issues: [issue(10), issue(16)],
    links: { 10: [16] },
    items: queued(16, { station: "done" }),
  });
  const r = p.factory("feed", "--dry-run");
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /would add and start i10/);
  assert.doesNotMatch(r.out, /waits on #16/);
});

test("among issues that can go, the one that frees the most waiting issues goes first; a bug still goes before it", () => {
  // #9 blocks #12, which blocks #13: #9 frees 2. #5 frees nothing.
  const p = setup({
    issues: [issue(5), issue(9), issue(12), issue(13)],
    links: { 12: [9], 13: [12] },
  });
  let r = p.factory("feed", "--dry-run");
  assert.match(r.out, /would add and start i9/);
  r = p.factory("queue");
  assert.match(r.out, /i9 .*\(frees 2 waiting\)\ni5 /);
  // The order's own keys first: a bug beats an issue that frees more.
  p.change((w) => {
    w.issues.find((i) => i.number === 5).labels.push({ name: "bug" });
  });
  r = p.factory("feed", "--dry-run");
  assert.match(r.out, /would add and start i5/);
});

test("a cycle of links is reported in the queue, and neither side is fed", () => {
  const p = setup({
    issues: [issue(20), issue(21)],
    links: { 20: [21], 21: [20] },
  });
  let r = p.factory("queue");
  assert.equal(r.status, 0, r.out);
  assert.match(
    r.out,
    /cycle: #20 → #21 → #20 are blocked by each other on GitHub/,
  );
  r = p.factory("feed", "--dry-run");
  assert.equal(r.status, 0, r.out);
  assert.doesNotMatch(r.out, /would add and start/);
  assert.match(r.out, /Nothing to feed/);
});

test("add issue refuses an issue with an open blocker, naming it; --force adds it to wait queued", () => {
  const p = setup({
    issues: [issue(10), issue(16), issue(22)],
    links: { 10: [16, 22] },
  });
  let r = p.factory("add", "issue", "10");
  assert.notEqual(r.status, 0);
  assert.match(r.out, /issue 10 waits on #16, #22 \(blocked by on GitHub\)/);
  assert.equal(p.state().items.i10, undefined);
  r = p.factory("add", "issue", "10", "--force");
  assert.equal(r.status, 0, r.out);
  assert.equal(p.state().items.i10.station, "queued");
  r = p.factory("status");
  assert.match(r.out, /waits on #16, #22/);
});

test("when the links can't be read, no issue is fed, queued or new, and add issue refuses", () => {
  const p = setup({
    issues: [issue(5)],
    fail: true,
    items: queued(6),
  });
  let r = p.factory("feed", "--dry-run");
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /blocked-by links couldn't be read on GitHub: HTTP 502/);
  assert.doesNotMatch(r.out, /would (add and )?start/);
  r = p.factory("add", "issue", "5");
  assert.notEqual(r.status, 0);
  assert.match(
    r.out,
    /can't be added yet: its blocked-by links couldn't be read/,
  );
  assert.equal(p.state().items.i5, undefined);
});

test("add issue on an issue whose only item is dropped makes a fresh item; feed never re-adds it", () => {
  const p = setup({
    issues: [issue(5)],
    items: queued(5, { station: "dropped" }),
  });
  let r = p.factory("feed", "--dry-run");
  assert.equal(r.status, 0, r.out);
  assert.doesNotMatch(r.out, /would (add and )?start i5/);
  r = p.factory("add", "issue", "5");
  assert.equal(r.status, 0, r.out);
  const item = p.state().items.i5;
  assert.equal(item.station, "queued");
  assert.equal(item.previous.station, "dropped");
  // One that isn't dropped is still refused.
  r = p.factory("add", "issue", "5");
  assert.notEqual(r.status, 0);
  assert.match(r.out, /i5 is already an item/);
});

test("needs-issue from the contract links the issue on GitHub and sends the item back to wait, with its workspace cleaned up and no retro; it is fed again once the blocker closes", () => {
  // A world for the item's issue (#1, from itemAt) and the issue it needs (#40).
  const base = tmp("i70-needs");
  const bin = join(base, "bin");
  mkdirSync(bin);
  const worldFile = join(base, "world.json");
  writeFileSync(
    worldFile,
    JSON.stringify({
      repo: "me/item-at",
      issues: [issue(1), issue(40)],
      links: {},
      fail: false,
    }),
  );
  const ghLog = join(base, "gh.log");
  writeFileSync(ghLog, "");
  standInGh(bin, worldFile, ghLog);
  const orcaLog = join(base, "orca.log");
  writeFileSync(orcaLog, "");
  writeFileSync(
    join(bin, "orca"),
    `#!/bin/sh\necho "$@" >> ${JSON.stringify(orcaLog)}\necho '{}'\n`,
  );
  chmodSync(join(bin, "orca"), 0o755);
  const PATH = process.env.PATH;
  process.env.PATH = `${bin}:${PATH}`;
  let w;
  try {
    w = itemAt("contract", { item: { pr: null } });
  } finally {
    process.env.PATH = PATH;
  }
  // The contract, from its workspace: refused without the issue it needs, or for a closed one.
  let r = w.run(w.work, "event", "i1", "needs-issue");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /needs-issue needs the issue it waits on/);
  r = w.run(
    w.work,
    "event",
    "i1",
    "needs-issue",
    "#40",
    "--detail",
    "the API it calls",
  );
  assert.equal(r.status, 0, r.stderr);
  const world = JSON.parse(readFileSync(worldFile, "utf8"));
  assert.deepEqual(world.links[1], [40]);
  let item = w.state();
  assert.equal(item.station, "queued");
  assert.equal(item.history.at(-1).event, "needs-issue");
  assert.equal(item.history.at(-1).detail, "waits on #40: the API it calls");
  assert.equal(item.waiting ?? null, null);
  // The next command outside the workspace that is not a look (status changes nothing) cleans it
  // up, as a drop's is, with no retro (no FACTORY_NO_RETRO here: a retro would be launched if one
  // were due).
  r = w.run(w.dir, "feed", "--dry-run");
  assert.equal(r.status, 0, r.stderr);
  item = w.state();
  assert.equal(item.worktree, null);
  assert.equal(item.retro ?? null, null);
  const orca = readFileSync(orcaLog, "utf8");
  assert.match(orca, /worktree rm --worktree path:/);
  assert.doesNotMatch(orca, /retro/);
  assert.match(r.stdout, /i1 .*waits on #40/);
  // It isn't fed while #40 is open, and is once it closes.
  r = w.run(w.dir, "feed", "--dry-run");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /i1 waits on #40 \(not fed until then\)/);
  const closed = JSON.parse(readFileSync(worldFile, "utf8"));
  closed.issues.find((i) => i.number === 40).state = "CLOSED";
  writeFileSync(worldFile, JSON.stringify(closed));
  r = w.run(w.dir, "feed", "--dry-run");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /would start i1/);
});

test("needs-issue changes nothing when the link can't be made, or when the item is past the contract", () => {
  const base = tmp("i70-needs-fail");
  const bin = join(base, "bin");
  mkdirSync(bin);
  const worldFile = join(base, "world.json");
  // #41 doesn't exist: the id lookup fails.
  writeFileSync(
    worldFile,
    JSON.stringify({
      repo: "me/item-at",
      issues: [issue(1)],
      links: {},
      fail: false,
    }),
  );
  const ghLog = join(base, "gh.log");
  writeFileSync(ghLog, "");
  standInGh(bin, worldFile, ghLog);
  writeFileSync(join(bin, "orca"), "#!/bin/sh\necho '{}'\n");
  chmodSync(join(bin, "orca"), 0o755);
  const PATH = process.env.PATH;
  process.env.PATH = `${bin}:${PATH}`;
  let w;
  let v;
  try {
    w = itemAt("contract", { item: { pr: null } });
    v = itemAt("verify");
  } finally {
    process.env.PATH = PATH;
  }
  let r = w.run(w.dir, "event", "i1", "needs-issue", "41");
  assert.notEqual(r.status, 0);
  assert.match(
    r.stderr,
    /#41 couldn't be linked on GitHub as blocking #1, so i1 stays at the contract/,
  );
  assert.equal(w.state().station, "contract");
  assert.ok(w.state().worktree);
  r = v.run(v.dir, "event", "i1", "needs-issue", "41");
  assert.notEqual(r.status, 0);
  assert.match(
    r.stderr,
    /only an item at the contract with no PR goes back to wait/,
  );
  assert.equal(v.state().station, "verify");
  assert.equal(readFileSync(ghLog, "utf8").includes("POST"), false);
});
