// Issue #48, through the `factory` command: an issue whose Needs: line names a stage step not yet
// built isn't fed, next'd or started, shows what it waits on, and is fed once the step is built.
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
import { withExamples } from "./test-helpers.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const tmp = (name) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)));

const step = (id, state) => ({ id: String(id), text: `Step ${id}.`, state });
const STAGES = (state5) => [
  {
    stage: 89,
    name: "Trades",
    file: "docs/stages/89-trades.md",
    built: state5 === "built" ? 5 : 4,
    total: 6,
    inProgress: 0,
    next: [],
    steps: [
      step(1, "built"),
      step(2, "built"),
      step(3, "built"),
      step(4, "built"),
      step(5, state5),
      step(6, "not built"),
    ],
  },
];

const ISSUES = [
  {
    number: 720,
    title: "Parties' screens",
    labels: [{ name: "factory" }],
    body: withExamples("The parties' screens.\n\nNeeds: stage 89 step 5\n"),
  },
];

// A project with stages, read (as the engine does since #73) from the main branch of its origin:
// `stages.json` in a bare origin's main, which a second clone moves on ("the step is built" is a
// push to it). The installed checkout (`root`) is a clone of the origin. A stand-in `gh` answers
// from the issues given, and a stand-in `orca`.
const GIT_ENV = {
  GIT_AUTHOR_NAME: "f",
  GIT_AUTHOR_EMAIL: "f@x",
  GIT_COMMITTER_NAME: "f",
  GIT_COMMITTER_EMAIL: "f@x",
};
function setup({
  issues = ISSUES,
  state5 = "not built",
  items = {},
  stages = STAGES(state5),
  ranking = [89],
} = {}) {
  const base = tmp("i48");
  const origin = join(base, "origin.git");
  const upstream = join(base, "upstream");
  const root = join(base, "repo");
  const git = (cwd, ...a) =>
    execFileSync("git", a, {
      cwd,
      env: { ...process.env, ...GIT_ENV },
      stdio: "ignore",
    });
  git(base, "init", "-q", "--bare", "-b", "main", origin);
  git(base, "clone", "-q", origin, upstream);
  git(upstream, "checkout", "-q", "-B", "main");
  mkdirSync(join(upstream, ".factory"), { recursive: true });
  writeFileSync(
    join(upstream, ".factory", "config.mjs"),
    `import { readFileSync } from "node:fs";
import { join } from "node:path";
export default {
  name: "fortyeight",
  repo: "me/fortyeight",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, "hidden"))} },
  stages: { read: (root) => JSON.parse(readFileSync(join(root, "stages.json"), "utf8")) },
};
`,
  );
  const push = (x, message) => {
    writeFileSync(join(upstream, "stages.json"), JSON.stringify(x));
    git(upstream, "add", "-A");
    git(upstream, "commit", "-q", "-m", message);
    git(upstream, "push", "-q", "origin", "main");
  };
  push(stages, "the stages");
  git(base, "clone", "-q", origin, root);
  mkdirSync(join(base, "state"), { recursive: true });
  const stateFile = join(base, "state", "state.json");
  writeFileSync(
    stateFile,
    JSON.stringify({
      version: 1,
      items,
      ranking,
      line: "running",
      parallel: 2,
    }),
  );
  const bin = join(base, "bin");
  mkdirSync(bin);
  const issuesFile = join(base, "issues.json");
  const ghLog = join(base, "gh.log");
  writeFileSync(ghLog, "");
  writeFileSync(issuesFile, JSON.stringify(issues));
  writeFileSync(
    join(bin, "gh"),
    `#!/usr/bin/env node
const issues = JSON.parse(require("node:fs").readFileSync(${JSON.stringify(issuesFile)}, "utf8"));
require("node:fs").appendFileSync(${JSON.stringify(ghLog)}, process.argv.slice(2).join(" ") + "\\n");
const [a, b, ...rest] = process.argv.slice(2);
if (process.argv[2] === "api" && process.argv[3] === "graphql") { console.log(JSON.stringify({ data: { repository: { issues: { nodes: [] }, issue: { number: 1, title: "", blockedBy: { nodes: [] } } } } })); process.exit(0); }
const n = rest.find((x) => /^\\d+$/.test(x));
if (a === "issue" && b === "list") console.log(JSON.stringify(issues));
else if (a === "issue" && b === "view") console.log(JSON.stringify(issues.find((i) => i.number === Number(n))));
else process.exit(1);
`,
  );
  writeFileSync(join(bin, "orca"), `#!/bin/sh\necho '{}'\n`);
  chmodSync(join(bin, "gh"), 0o755);
  chmodSync(join(bin, "orca"), 0o755);
  // None of the factory's own variables from the session running the tests.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("FACTORY_")),
  );
  Object.assign(env, {
    PATH: `${bin}:${process.env.PATH}`,
    FACTORY_ENGINE_HOME: join(base, "engine"),
    FACTORY_NO_RETRO: "1",
  });
  const factory = (...args) =>
    spawnSync(process.execPath, [FACTORY, ...args, "--project", root], {
      cwd: base,
      env,
      encoding: "utf8",
    });
  const state = () => JSON.parse(readFileSync(stateFile, "utf8"));
  // Built on main: a merged PR moves origin/main; the installed checkout is never touched.
  const build5 = () => push(STAGES("built"), "step 5 built");
  // The origin can't be reached: every fetch fails, so the stages aren't read.
  const offline = () =>
    git(root, "remote", "set-url", "origin", join(base, "gone.git"));
  const ghCalls = () => readFileSync(ghLog, "utf8").split("\n").filter(Boolean);
  return { factory, state, build5, offline, ghCalls };
}

const queued720 = (extra = {}) => ({
  i720: {
    ...newItem({
      id: "i720",
      kind: "change",
      title: "Parties' screens",
      source: { issue: 720 },
    }),
    ...extra,
  },
});

test("an open issue that needs an unbuilt step isn't fed, and the feed says what it waits on", () => {
  const p = setup();
  const r = p.factory("feed", "--dry-run");
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /would add and start i720/);
  assert.match(r.stdout, /i720 waits on 89\.5/);
  assert.deepEqual(p.state().items, {});
});

test("the same issue is fed once the step is built", () => {
  const p = setup();
  p.build5();
  const r = p.factory("feed", "--dry-run");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /would add and start i720/);
});

test("a queued issue item isn't named by next or started while it waits, and status shows it waiting", () => {
  const p = setup({ items: queued720() });
  const next = p.factory("next");
  assert.equal(next.status, 0, next.stderr);
  assert.match(
    next.stdout,
    /Nothing queued that can start \(i720 waits on 89\.5\)/,
  );
  const start = p.factory("start", "i720", "--dry-run");
  assert.notEqual(start.status, 0);
  assert.match(start.stderr, /i720 waits on 89\.5/);
  assert.equal(p.state().items.i720.station, "queued");
  const status = p.factory("status");
  assert.match(status.stdout, /i720 +waits on 89\.5 +Parties' screens/);
  // Its needs were read from the issue, once, and kept.
  assert.deepEqual(p.state().items.i720.needs, [
    { stage: 89, step: "5", raw: "89.5" },
  ]);
  const feed = p.factory("feed", "--dry-run");
  assert.doesNotMatch(feed.stdout, /would start i720/);
});

test("once the step is built, the queued item is next and feed starts it, with nobody re-adding it", () => {
  const p = setup({ items: queued720() });
  p.build5();
  assert.match(p.factory("next").stdout, /^i720 +queued/);
  assert.match(p.factory("feed", "--dry-run").stdout, /would start i720/);
});

test("queue shows a waiting issue as waiting", () => {
  const p = setup();
  const r = p.factory("queue");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /i720 .*\(waits on 89\.5\)/);
});

test("adding an issue keeps its needs; one naming a step no spec has is refused", () => {
  const p = setup({
    issues: [
      ...ISSUES,
      {
        number: 721,
        title: "Something else",
        labels: [{ name: "factory" }],
        body: withExamples("Needs: stage 89 step 9"),
      },
    ],
  });
  const ok = p.factory("add", "issue", "720");
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /waits on 89\.5/);
  assert.deepEqual(p.state().items.i720.needs, [
    { stage: 89, step: "5", raw: "89.5" },
  ]);
  const bad = p.factory("add", "issue", "721");
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /needs 89\.9, which no spec has/);
  assert.equal(p.state().items.i721, undefined);
});

// Stage 89 unranked, its step 5 ready; stage 91 ranked, its step 1 ready. Issue #720 (open, not
// an item) waits on 89.5, so 89.5 is pulled forward for it, before the ranked stage.
const TWO_STAGES = [
  {
    ...STAGES("not built")[0],
    next: [{ id: "5", text: "Step 5." }],
  },
  {
    stage: 91,
    name: "Parties",
    file: "docs/stages/91-parties.md",
    built: 0,
    total: 2,
    inProgress: 0,
    next: [{ id: "1", text: "Step 1." }],
    steps: [step(1, "not built"), step(2, "not built")],
  },
];
const stepItem = (stage, n) =>
  newItem({
    id: `s${stage}-${n}`,
    kind: "step",
    title: `Step ${stage}.${n}`,
    source: { stage, step: n },
  });

test("next, status and feed work in feed's order: a step an un-added issue waits on goes first", () => {
  const p = setup({
    stages: TWO_STAGES,
    ranking: [91],
    items: { "s91-1": stepItem(91, 1), "s89-5": stepItem(89, 5) },
  });
  const feed = p.factory("feed", "--dry-run");
  assert.equal(feed.status, 0, feed.stderr);
  assert.match(feed.stdout, /would start s89-5/);
  // feed read the open issues and kept their needs, so next and status plan as it does.
  assert.deepEqual(p.state().issueNeeds, [
    {
      issue: 720,
      title: "Parties' screens",
      needs: [{ stage: 89, step: "5", raw: "89.5" }],
    },
  ]);
  const calls = p.ghCalls().length;
  assert.match(p.factory("next").stdout, /^s89-5 /);
  const status = p.factory("status").stdout;
  assert.ok(status.indexOf("s89-5") < status.indexOf("s91-1"), status);
  assert.match(
    status,
    /i720 +waits on 89\.5 +Parties' screens \(open issue, not added yet\)/,
  );
  assert.equal(p.ghCalls().length, calls, "next and status asked GitHub");
});

test("feed says what waits whatever it starts", () => {
  const p = setup({
    stages: TWO_STAGES,
    ranking: [91],
  });
  const add = p.factory("feed", "--dry-run");
  assert.equal(add.status, 0, add.stderr);
  assert.match(add.stdout, /i720 waits on 89\.5/);
  assert.match(add.stdout, /would add and start s89-5/);
  // And when it starts a queued item.
  const q = setup({
    stages: TWO_STAGES,
    ranking: [91],
    items: { "s91-1": stepItem(91, 1) },
  });
  const start = q.factory("feed", "--dry-run");
  assert.match(start.stdout, /i720 waits on 89\.5/);
  assert.match(start.stdout, /would start s91-1/);
});

test("an issue whose Needs: line can't be read is held at feed and refused at add", () => {
  const p = setup({
    stages: TWO_STAGES,
    ranking: [91],
    issues: [
      {
        number: 722,
        title: "Vague",
        labels: [{ name: "factory" }],
        body: withExamples("Needs: step 5"),
      },
    ],
  });
  const feed = p.factory("feed", "--dry-run");
  assert.equal(feed.status, 0, feed.stderr);
  assert.match(
    feed.stdout,
    /i722 has a Needs: line the factory can't read \("step 5"\)/,
  );
  assert.match(feed.stdout, /would add and start s91-1/);
  const add = p.factory("add", "issue", "722");
  assert.notEqual(add.status, 0);
  assert.match(add.stderr, /can't read/);
});

test("an issue that needs a whole stage waits until every step of it is built", () => {
  const p = setup({
    issues: [{ ...ISSUES[0], body: withExamples("Needs: stage 89") }],
  });
  assert.match(p.factory("feed", "--dry-run").stdout, /i720 waits on stage 89/);
});

test("feed --no-gh asks GitHub nothing", () => {
  const p = setup({ items: queued720() });
  const r = p.factory("feed", "--no-gh", "--dry-run");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(p.ghCalls(), []);
});

// The same Needs: line, once with origin unreachable and once with a spec that lacks the step: only
// the second is a step no spec has. Unread stages hold the issue and refuse add, and say why.
const NEEDS_89_9 = [
  {
    number: 721,
    title: "Something else",
    labels: [{ name: "factory" }],
    body: withExamples("Needs: stage 89 step 9"),
  },
];

test("when the stages can't be read, an issue's needs aren't called unknown: it waits and isn't added", () => {
  const p = setup({ issues: [...ISSUES, ...NEEDS_89_9] });
  p.offline();
  const feed = p.factory("feed", "--dry-run");
  assert.equal(feed.status, 0, feed.stderr);
  assert.match(feed.stderr, /the stages weren't read/);
  assert.doesNotMatch(feed.stdout, /which no spec has/);
  assert.doesNotMatch(feed.stdout, /would add and start i72[01]/);
  assert.match(
    feed.stdout,
    /i720 waits on 89\.5, not checked: the stages weren't read/,
  );
  assert.match(
    feed.stdout,
    /i721 waits on 89\.9, not checked: the stages weren't read/,
  );
  for (const n of ["720", "721"]) {
    const add = p.factory("add", "issue", n);
    assert.notEqual(add.status, 0);
    assert.doesNotMatch(add.stderr, /which no spec has|fix its Needs: line/);
    assert.match(
      add.stderr,
      new RegExp(
        `issue ${n} can't be added yet: .*the stages weren't read from origin/main.*Try again`,
      ),
    );
  }
  assert.deepEqual(p.state().items, {});
});

test("with the stages read, the same Needs: line naming a step the spec lacks is one no spec has", () => {
  const p = setup({ issues: NEEDS_89_9 });
  const feed = p.factory("feed", "--dry-run");
  assert.equal(feed.status, 0, feed.stderr);
  assert.match(feed.stdout, /i721 needs 89\.9, which no spec has/);
  const add = p.factory("add", "issue", "721");
  assert.notEqual(add.status, 0);
  assert.match(
    add.stderr,
    /needs 89\.9, which no spec has: fix its Needs: line/,
  );
});

test("a queued issue item isn't started while the stages can't be read", () => {
  const p = setup({ items: queued720() });
  p.build5();
  p.offline();
  const start = p.factory("start", "i720", "--dry-run");
  assert.notEqual(start.status, 0);
  assert.match(start.stderr, /i720 waits on 89\.5, not checked/);
  assert.equal(p.state().items.i720.station, "queued");
  assert.doesNotMatch(
    p.factory("feed", "--dry-run").stdout,
    /would start i720/,
  );
});
