// Item i149 (issue #149): an issue item closes its issue when it merges. When the heartbeat's
// reconcile sees an issue item's PR merged, the engine closes the item's issue with a comment
// naming the PR and the item, unless the PR's body says it only builds part of it (`Part of #n`).
// A close that fails is retried by the next heartbeat until it succeeds, without a second comment.
//
// Each test is a project of its own: a git repository with an origin, its state, and stand-ins
// for gh (the PRs and the issues, kept in files), orca and kim, which log what they're asked.
// The gh stand-in behaves as gh does: `gh issue close` on an issue already closed says so and
// posts no comment.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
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

const tmp = (name) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)));
const git = (cwd, ...a) =>
  execFileSync("git", ["-c", "user.email=f@x", "-c", "user.name=f", ...a], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();

// gh: PRs from prs.json, issues from issues.json ({ "<n>": { state, comments: [] } }). While the
// file `gh-down` exists, every `gh issue` command fails as with no network.
const FAKE_GH = (dir) => `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(join(dir, "gh.log"))}, JSON.stringify(args) + "\\n");
const num = args.find((a, i) => i > 1 && /^#?\\d+$/.test(a));
const n = num && num.replace("#", "");
const after = (...flags) => {
  const at = args.findIndex((a) => flags.includes(a));
  if (at >= 0) return args[at + 1];
  const eq = args.find((a) => flags.some((f) => a.startsWith(f + "=")));
  return eq ? eq.slice(eq.indexOf("=") + 1) : undefined;
};
const issuesFile = ${JSON.stringify(join(dir, "issues.json"))};
const issues = () => JSON.parse(fs.readFileSync(issuesFile, "utf8"));
const saveIssues = (v) => fs.writeFileSync(issuesFile, JSON.stringify(v, null, 2));
if (args[0] === "issue" && fs.existsSync(${JSON.stringify(join(dir, "gh-down"))})) {
  process.stderr.write("error connecting to api.github.com\\n");
  process.exit(1);
}
if (args[0] === "pr" && args[1] === "view") {
  const prs = JSON.parse(fs.readFileSync(${JSON.stringify(join(dir, "prs.json"))}, "utf8"));
  process.stdout.write(JSON.stringify(prs[n] ?? { state: "OPEN", headRefOid: "0000000", statusCheckRollup: [], mergeable: "MERGEABLE", body: "" }));
} else if (args[0] === "issue" && args[1] === "view") {
  const all = issues();
  if (!all[n]) { process.stderr.write("no issue " + n + "\\n"); process.exit(1); }
  process.stdout.write(JSON.stringify({ number: Number(n), title: "issue " + n, body: "", labels: [], state: all[n].state, comments: all[n].comments.map((body) => ({ body })) }));
} else if (args[0] === "issue" && args[1] === "close") {
  const all = issues();
  if (!all[n]) { process.stderr.write("no issue " + n + "\\n"); process.exit(1); }
  if (all[n].state === "CLOSED") {
    process.stderr.write("! Issue #" + n + " is already closed\\n");
  } else {
    const comment = after("--comment", "-c");
    if (comment) all[n].comments.push(comment);
    all[n].state = "CLOSED";
    saveIssues(all);
  }
} else if (args[0] === "issue" && args[1] === "comment") {
  const all = issues();
  if (!all[n]) { process.stderr.write("no issue " + n + "\\n"); process.exit(1); }
  all[n].comments.push(after("--body", "-b"));
  saveIssues(all);
} else if (args[1] === "list") process.stdout.write("[]");
else if (args[0] === "issue" && args[1] === "create") process.stdout.write("https://github.com/me/x/issues/999\\n");
else process.stdout.write("{}");
`;

const FAKE_ORCA = (dir) => `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(join(dir, "orca.log"))}, JSON.stringify(args) + "\\n");
if (args[0] === "worktree" && args[1] === "create") {
  const p = ${JSON.stringify(join(dir, "retro-workspace"))};
  fs.mkdirSync(p, { recursive: true });
  require("node:child_process").execFileSync("git", ["init", "-q", p]);
  process.stdout.write(JSON.stringify({ worktree: { path: p } }));
} else process.stdout.write("{}");
`;

const FAKE_KIM = (dir) => `#!/usr/bin/env node
const fs = require("node:fs");
fs.appendFileSync(${JSON.stringify(join(dir, "kim.log"))}, JSON.stringify(process.argv.slice(2)) + "\\n");
process.stdout.write("{}");
`;

// A project with `items` (each { id, title, pr, source }) at merge, the PRs GitHub reports in
// `prs`, and the issues in `issues`. `deploy` puts `deploy: { run }` in its config.
function project(name, { deploy = false, items = [], prs = {}, issues = {} }) {
  const base = tmp(`i149-${name}`);
  const fake = join(base, "fake");
  const out = join(base, "out");
  for (const d of [fake, out, join(base, "engine", "bin")])
    mkdirSync(d, { recursive: true });
  writeFileSync(join(base, "engine", "bin", "guard.mjs"), "");
  for (const [file, body] of [
    ["gh", FAKE_GH(base)],
    ["orca", FAKE_ORCA(base)],
    ["kim", FAKE_KIM(base)],
  ])
    writeFileSync(join(fake, file), body, { mode: 0o755 });
  writeFileSync(join(base, "prs.json"), JSON.stringify(prs));
  writeFileSync(join(base, "issues.json"), JSON.stringify(issues));

  const origin = join(base, "origin.git");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  const root = join(base, "repo");
  execFileSync("git", ["clone", "-q", origin, root], { stdio: "ignore" });
  git(root, "symbolic-ref", "HEAD", "refs/heads/main");
  writeFileSync(join(root, "README.md"), "the project\n");
  git(root, "add", "README.md");
  git(root, "commit", "-q", "-m", "start");
  git(root, "push", "-q", "origin", "main");

  const deploySh = join(base, "deploy.sh");
  writeFileSync(deploySh, `#!/bin/sh\necho run >> "${out}/runs"\n`, {
    mode: 0o755,
  });
  mkdirSync(join(root, ".factory"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: ${JSON.stringify(`close-${name}`)},
  repo: "me/close-${name}",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, ".home"))} },
  ${deploy ? `deploy: { run: ${JSON.stringify(`sh ${deploySh}`)} },` : ""}
};
`,
  );

  const seeded = {};
  for (const i of items) {
    const worktree = join(base, "workspaces", i.id);
    mkdirSync(worktree, { recursive: true });
    seeded[i.id] = {
      ...newItem({
        id: i.id,
        kind: "change",
        title: i.title,
        source: i.source,
      }),
      branch: `factory/${i.id}`,
      worktree,
      pr: i.pr,
      station: "merge",
      verdict: { sha: "1111111", model: "fable", at: new Date().toISOString() },
    };
  }
  mkdirSync(join(base, "state"), { recursive: true });
  writeFileSync(
    join(base, "state", "state.json"),
    JSON.stringify(
      {
        version: 1,
        items: seeded,
        ranking: [],
        line: "running",
        parallel: 1,
        kim: { id: `fac-${name}`, cursor: 0 },
      },
      null,
      2,
    ),
  );

  const env = {
    ...process.env,
    PATH: `${fake}:${process.env.PATH}`,
    FACTORY_ENGINE_HOME: join(base, "engine"),
    FACTORY_NO_RETRO: "1",
  };
  for (const k of [
    "FACTORY_HOME",
    "FACTORY_SHARED",
    "FACTORY_PROJECT",
    "FACTORY_REPO",
  ])
    delete env[k];

  const reconcile = () =>
    spawnSync(process.execPath, [FACTORY, "reconcile", "--project", root], {
      cwd: root,
      env,
      encoding: "utf8",
    });
  const state = () =>
    JSON.parse(readFileSync(join(base, "state", "state.json"), "utf8"));
  const issue = (n) =>
    JSON.parse(readFileSync(join(base, "issues.json"), "utf8"))[n];
  const ghLog = () =>
    existsSync(join(base, "gh.log"))
      ? readFileSync(join(base, "gh.log"), "utf8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l))
      : [];
  const down = (on) =>
    on
      ? writeFileSync(join(base, "gh-down"), "")
      : rmSync(join(base, "gh-down"), { force: true });
  const runs = () =>
    existsSync(join(out, "runs"))
      ? readFileSync(join(out, "runs"), "utf8").trim().split("\n").length
      : 0;
  return { reconcile, state, issue, ghLog, down, runs };
}

const merged = (sha, body) => ({
  state: "MERGED",
  headRefOid: "1111111",
  statusCheckRollup: [],
  mergeCommit: { oid: sha },
  mergeable: "UNKNOWN",
  body,
});

// The gh issue commands about issue n (a view of its state before the close counts: with
// GitHub down it is the try that fails).
const triesOn = (log, n) =>
  log.filter(
    (a) =>
      a[0] === "issue" &&
      a[1] !== "list" &&
      a.some((x) => x === String(n) || x === `#${n}`),
  );

const i135 = {
  id: "i135",
  title: "Record each session's tokens",
  pr: 139,
  source: { issue: 135 },
};
const BUILT = "Built by #139 (factory item i135).";
const body139 =
  "Records each session's tokens by kind.\n\nFactory-Item: i135\n";

test('1. Given item i135 with source.issue 135 and PR #139 without `Closes #135`, when #139 merges and the item moves to done, then issue #135 is closed with the comment "Built by #139 (factory item i135)."', () => {
  const p = project("one", {
    items: [i135],
    prs: { 139: merged("b139b13", body139) },
    issues: { 135: { state: "OPEN", comments: [] } },
  });
  const r = p.reconcile();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(p.state().items.i135.station, "done");
  assert.equal(p.issue(135).state, "CLOSED", "issue #135 is closed");
  assert.deepEqual(
    p.issue(135).comments,
    [BUILT],
    "one comment, naming the PR and the item",
  );

  // The next heartbeat leaves it be: still one comment.
  assert.equal(p.reconcile().status, 0);
  assert.deepEqual(p.issue(135).comments, [BUILT]);
});

test("2. Given an item whose PR body says `Closes #135`, when it merges, then the engine doesn't add a second comment or fail when the issue is already closed", () => {
  const p = project("closes", {
    items: [i135],
    prs: {
      139: merged(
        "c139c13",
        "Records each session's tokens.\n\nCloses #135\n\nFactory-Item: i135\n",
      ),
    },
    // GitHub closed it itself at the merge, as `Closes #135` asks.
    issues: { 135: { state: "CLOSED", comments: [] } },
  });
  const r = p.reconcile();
  assert.equal(r.status, 0, `reconcile doesn't fail: ${r.stderr}`);
  assert.equal(p.state().items.i135.station, "done");
  assert.equal(p.issue(135).state, "CLOSED");
  assert.deepEqual(p.issue(135).comments, [], "no comment is added");

  const again = p.reconcile();
  assert.equal(again.status, 0, again.stderr);
  assert.deepEqual(p.issue(135).comments, [], "nor on the next heartbeat");
});

test('3. Given an item whose PR body has the line `Part of #59`, when it merges, then #59 stays open and the item\'s history has an event "issue #59 left open: part of it"', () => {
  const p = project("part", {
    items: [
      {
        id: "i160",
        title: "The first half of the plan's search",
        pr: 160,
        source: { issue: 59 },
      },
    ],
    prs: {
      160: merged(
        "d160d16",
        "Adds the first half of the search.\n\nPart of #59\n\nFactory-Item: i160\n",
      ),
    },
    issues: { 59: { state: "OPEN", comments: [] } },
  });
  const r = p.reconcile();
  assert.equal(r.status, 0, r.stderr);
  const item = p.state().items.i160;
  assert.equal(item.station, "done", "the item is done all the same");
  assert.equal(p.issue(59).state, "OPEN", "#59 stays open");
  assert.deepEqual(p.issue(59).comments, [], "and gets no Built-by comment");
  assert.ok(
    item.history.some((h) =>
      [h.event, h.detail].some(
        (t) =>
          typeof t === "string" &&
          t.includes("issue #59 left open: part of it"),
      ),
    ),
    `the history says why: ${JSON.stringify(item.history)}`,
  );

  assert.equal(p.reconcile().status, 0);
  assert.equal(p.issue(59).state, "OPEN", "still open on the next heartbeat");
  assert.deepEqual(p.issue(59).comments, []);
});

test("4. Given a project whose config says deploy, when an issue item merges and moves to deployable, then its issue is closed at the merge, not at the deploy", () => {
  const p = project("deploy", {
    deploy: true,
    items: [i135],
    prs: { 139: merged("e139e13", body139) },
    issues: { 135: { state: "OPEN", comments: [] } },
  });
  const r = p.reconcile();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(p.state().items.i135.station, "deployable");
  assert.equal(p.runs(), 0, "nothing has deployed");
  assert.equal(p.issue(135).state, "CLOSED", "closed at the merge");
  assert.deepEqual(p.issue(135).comments, [BUILT]);
});

test("5. Given a stage-step item (no source.issue), when it merges, then no issue is closed and no gh issue command runs", () => {
  const p = project("stage", {
    items: [
      {
        id: "s91-2",
        title: "Step 91.2",
        pr: 170,
        source: { stage: 91, step: 2 },
      },
    ],
    prs: { 170: merged("f170f17", "Step 91.2.\n\nFactory-Item: s91-2\n") },
    issues: {
      91: { state: "OPEN", comments: [] },
      2: { state: "OPEN", comments: [] },
    },
  });
  const r = p.reconcile();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(p.state().items["s91-2"].station, "done", "it merged");
  assert.deepEqual(
    p
      .ghLog()
      .filter((a) => a[0] === "issue")
      // The doctor's read of the open factory-fix issues (every beat) only reads.
      .filter((a) => !(a[1] === "list" && a.includes("factory-fix"))),
    [],
    "no gh issue command ran",
  );
  assert.equal(p.issue(91).state, "OPEN");
  assert.equal(p.issue(2).state, "OPEN");
});

test("6. Given gh issue close fails (network), when the item merges, then the item still moves to done, and the next heartbeat retries the close until it succeeds, without a second comment", () => {
  const p = project("down", {
    items: [i135],
    prs: { 139: merged("a139a13", body139) },
    issues: { 135: { state: "OPEN", comments: [] } },
  });
  p.down(true);
  p.reconcile();
  assert.equal(
    p.state().items.i135.station,
    "done",
    "the item is done though the close failed",
  );
  assert.equal(p.issue(135).state, "OPEN");
  const first = triesOn(p.ghLog(), 135).length;
  assert.ok(first > 0, "the close was tried at the merge");

  // Still down at the next heartbeat: it tries again.
  p.reconcile();
  assert.equal(p.state().items.i135.station, "done");
  assert.equal(p.issue(135).state, "OPEN");
  assert.ok(
    triesOn(p.ghLog(), 135).length > first,
    "the next heartbeat tried the close again",
  );

  // Back up: the next heartbeat closes it, with one comment.
  p.down(false);
  const r = p.reconcile();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(p.issue(135).state, "CLOSED", "closed once gh works again");
  assert.deepEqual(p.issue(135).comments, [BUILT]);

  // And after that it is left be.
  assert.equal(p.reconcile().status, 0);
  assert.equal(p.issue(135).state, "CLOSED");
  assert.deepEqual(p.issue(135).comments, [BUILT], "no second comment");
  assert.equal(p.state().items.i135.station, "done");
});
