// Item i32 (issue #32): a merged item waits for the owner's Deploy, through the `factory` command.
// A project with `deploy: { run }` in its config holds merged items at Deployable; kim's Deploy
// reaches the engine as a `deploy.requested` event (`factory kim events`), and the engine runs the
// command once for every waiting item, from its own clean checkout of main at origin's head.
//
// Each test is a project of its own: a git repository with an origin, its state, and stand-ins
// for gh (the PRs), orca (workspaces) and kim (the floor's pushes), which log what they're asked.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";
import { newItem } from "./machine.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const SECRET = "SECRET-i32-7f3a9c";

const tmp = (name) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const git = (cwd, ...a) =>
  execFileSync("git", ["-c", "user.email=f@x", "-c", "user.name=f", ...a], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();

// Every file under a folder, as text.
function filesUnder(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true })
    .map((f) => join(dir, String(f)))
    .filter((f) => statSync(f).isFile())
    .map((f) => ({ file: f, text: readFileSync(f, "utf8") }));
}

const FAKE_GH = (dir) => `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(join(dir, "gh.log"))}, JSON.stringify(args) + "\\n");
if (args[0] === "pr" && args[1] === "view") {
  const prs = JSON.parse(fs.readFileSync(${JSON.stringify(join(dir, "prs.json"))}, "utf8"));
  process.stdout.write(JSON.stringify(prs[args.find((a) => /^\\d+$/.test(a))] ?? { state: "OPEN", headRefOid: "0000000", statusCheckRollup: [], mergeable: "MERGEABLE" }));
} else if (args[1] === "list") process.stdout.write("[]");
else if (args[0] === "issue" && args[1] === "create") process.stdout.write("https://github.com/me/x/issues/99\\n");
else process.stdout.write("{}");
`;

const FAKE_ORCA = (dir) => `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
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
const path = require("node:path");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(join(dir, "kim.log"))}, JSON.stringify(args) + "\\n");
const at = args.indexOf("--file");
if (args[0] === "factory" && args[1] === "push" && at > 0) {
  const pushes = ${JSON.stringify(join(dir, "pushes"))};
  fs.mkdirSync(pushes, { recursive: true });
  fs.copyFileSync(args[at + 1], path.join(pushes, Date.now() + "-" + process.pid + ".json"));
}
process.stdout.write("{}");
`;

// What the deploy command records: where it ran, at which commit, how clean, and how many times.
const DEPLOY_OK = (out, { slow = 0 } = {}) => `#!/bin/sh
echo run >> "${out}/runs"
pwd -P > "${out}/pwd"
git rev-parse HEAD > "${out}/sha"
git status --porcelain > "${out}/status"
touch "${out}/started"
${slow ? `sleep ${slow}` : ""}
echo "deployed"
`;
const DEPLOY_FAILS = (out) => `#!/bin/sh
echo run >> "${out}/runs"
echo "wrangler: token ${SECRET} was refused"
echo "${SECRET}" >&2
exit 1
`;

// A project: its repository (a clone of a bare origin), its config, its state with `items`, and
// the stand-ins. `deploy` puts `deploy: { run }` in its config.
function project(name, { deploy = true, items = [], prs = {} } = {}) {
  const base = tmp(`i32-${name}`);
  const fake = join(base, "fake");
  const out = join(base, "out");
  for (const d of [fake, out, join(base, "engine", "bin")])
    mkdirSync(d, { recursive: true });
  // The retro needs the installed guard.
  writeFileSync(join(base, "engine", "bin", "guard.mjs"), "");
  for (const [file, body] of [
    ["gh", FAKE_GH(base)],
    ["orca", FAKE_ORCA(base)],
    ["kim", FAKE_KIM(base)],
  ])
    writeFileSync(join(fake, file), body, { mode: 0o755 });
  writeFileSync(join(base, "prs.json"), JSON.stringify(prs));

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
  writeFileSync(deploySh, DEPLOY_OK(out), { mode: 0o755 });
  mkdirSync(join(root, ".factory"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: ${JSON.stringify(`deploy-${name}`)},
  repo: "me/deploy-${name}",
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
        source: { issue: i.pr },
      }),
      branch: `factory/${i.id}`,
      worktree,
      pr: i.pr,
      ...i.extra,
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

  const factory = (args, extraEnv = {}) =>
    spawnSync(process.execPath, [FACTORY, ...args, "--project", root], {
      cwd: root,
      env: { ...env, ...extraEnv },
      encoding: "utf8",
    });
  const factoryAsync = (args) =>
    spawn(process.execPath, [FACTORY, ...args, "--project", root], {
      cwd: root,
      env,
      stdio: "ignore",
    });
  const state = () =>
    JSON.parse(readFileSync(join(base, "state", "state.json"), "utf8"));
  const snapshot = () => {
    const r = factory(["kim", "push", "--dry-run"]);
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  let cursor = 0;
  const batchFile = join(base, "batch.json");
  // kim's Deploy (or Retry), as `kim factory wait` hands it to the engine.
  const requestDeploy = (n = 1) => {
    const events = [];
    for (let k = 0; k < n; k++)
      events.push({
        id: ++cursor,
        type: "deploy.requested",
        payload: {},
        at: new Date().toISOString(),
      });
    writeFileSync(batchFile, JSON.stringify({ cursor, events }));
    return batchFile;
  };
  const log = (file) =>
    existsSync(join(base, file))
      ? readFileSync(join(base, file), "utf8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l))
      : [];
  const runs = () =>
    existsSync(join(out, "runs"))
      ? readFileSync(join(out, "runs"), "utf8").trim().split("\n").length
      : 0;
  return {
    base,
    root,
    origin,
    out,
    deploySh,
    factory,
    factoryAsync,
    state,
    snapshot,
    requestDeploy,
    log,
    runs,
  };
}

const merged = (sha) => ({
  state: "MERGED",
  headRefOid: "1111111",
  statusCheckRollup: [],
  mergeCommit: { oid: sha },
  mergeable: "UNKNOWN",
});

const atMerge = (verdictSha) => ({
  station: "merge",
  verdict: { sha: verdictSha, model: "fable", at: new Date().toISOString() },
});

// Two items at merge whose PRs GitHub has merged.
const twoMerged = () => ({
  items: [
    { id: "i41", title: "Search the plans", pr: 41, extra: atMerge("1111111") },
    {
      id: "i42",
      title: "Undo a deleted comment",
      pr: 42,
      extra: atMerge("1111111"),
    },
  ],
  prs: { 41: merged("a41a41a"), 42: merged("a42a42a") },
});

async function until(what, check, ms = 60_000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = check();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(250);
  }
}

const done = (p, ...ids) =>
  until(`${ids.join(", ")} to be done`, () =>
    ids.every((id) => p.state().items[id].station === "done"),
  );

// A merged item, then a Deploy: the shared start of the deploy tests.
function mergedAndWaiting(name, opts = {}) {
  const p = project(name, { ...twoMerged(), ...opts });
  const r = p.factory(["reconcile"]);
  assert.equal(r.status, 0, r.stderr);
  for (const id of ["i41", "i42"])
    assert.equal(p.state().items[id].station, "deployable");
  return p;
}

test("1. Given a project with no deploy, when an item's PR merges, then it is done, as today; given one with deploy, then it waits at Deployable, cleaned up and its retro run", () => {
  const item = {
    id: "i50",
    title: "Rename a plan",
    pr: 50,
    extra: { ...atMerge("1111111"), bounces: 1 },
  };
  const prs = { 50: merged("b50b50b") };

  // A bounce is trouble: the merged item waits at retro until its retro is recorded (README.md,
  // "Retros"), then it is done, or waits at Deployable.
  const plain = project("plain", { deploy: false, items: [item], prs });
  assert.equal(plain.factory(["reconcile"]).status, 0);
  assert.equal(plain.state().items.i50.station, "retro");
  assert.equal(plain.factory(["retro", "i50", "--cause", "none"]).status, 0);
  assert.equal(plain.state().items.i50.station, "done");

  const gated = project("gated", { items: [item], prs });
  const r = gated.factory(["reconcile"], { FACTORY_NO_RETRO: "" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(gated.state().items.i50.station, "retro");
  assert.ok(
    gated.state().items.i50.retro?.launchedAt,
    `its retro was launched at merge ${r.stderr}`,
  );
  const rec = gated.factory(["retro", "i50", "--cause", "none"]);
  assert.equal(rec.status, 0, rec.stderr);
  const after = gated.state().items.i50;
  assert.equal(after.station, "deployable");
  assert.equal(after.waiting, null, "waiting to deploy is not held");
  assert.equal(
    after.history.filter((h) => h.event === "merged").length,
    1,
    "the merge is in its history",
  );
  // Clean-up still runs once it is past the retro.
  assert.ok(after.cleanedAt, "its workspace is cleaned up");
  assert.ok(
    gated.log("orca.log").some((a) => a[0] === "worktree" && a[1] === "rm"),
    "orca was asked to remove its workspace",
  );
});

test("2. Given an item waiting at Deployable, when the heartbeat reconciles again, then it stays at Deployable, merged once", () => {
  const p = mergedAndWaiting("again");
  assert.equal(p.factory(["reconcile"]).status, 0);
  const item = p.state().items.i41;
  assert.equal(item.station, "deployable");
  assert.equal(item.history.filter((h) => h.event === "merged").length, 1);
  assert.equal(p.runs(), 0, "nothing deploys without the owner's Deploy");
});

test("3. Given items waiting at Deployable, when the floor is pushed to kim, then Deployable is a station between Merge and Done and the snapshot lists what waits", () => {
  const p = mergedAndWaiting("floor");
  const snap = p.snapshot();
  const ids = snap.stations.map((s) => s.id);
  const at = ids.indexOf("deployable");
  assert.ok(at > 0, "Deployable is a station");
  assert.equal(snap.stations[at].label, "Deployable");
  assert.ok(at > ids.indexOf("merge") && at < ids.indexOf("done"));
  assert.equal(snap.stations[at].terminal, false);
  assert.deepEqual([...snap.deploy.waiting].sort(), ["i41", "i42"]);
  assert.equal(snap.deploy.running, false);
  assert.deepEqual(
    snap.items
      .filter((i) => i.station === "deployable")
      .map((i) => i.id)
      .sort(),
    ["i41", "i42"],
  );
});

test(
  "4. Given two items waiting, when the owner presses Deploy, then the command runs once, from a clean checkout of main at origin's head, and both are done",
  { timeout: 120_000 },
  async () => {
    const p = mergedAndWaiting("deploy");
    // Main has moved on origin with a commit that isn't a factory item, and the project's own
    // checkout is behind it, with a local commit and a stray file: the deploy takes neither.
    const other = join(p.base, "other");
    execFileSync("git", ["clone", "-q", p.origin, other], { stdio: "ignore" });
    writeFileSync(join(other, "hotfix.txt"), "by hand\n");
    git(other, "add", "hotfix.txt");
    git(other, "commit", "-q", "-m", "a hand-made fix, not a factory item");
    git(other, "push", "-q", "origin", "HEAD:main");
    const head = git(p.origin, "rev-parse", "main");
    writeFileSync(join(p.root, "local.txt"), "not pushed\n");
    git(p.root, "add", "local.txt");
    git(p.root, "commit", "-q", "-m", "local only");
    writeFileSync(join(p.root, "stray.txt"), "untracked\n");

    const r = p.factory(["kim", "events", "--file", p.requestDeploy()]);
    assert.equal(r.status, 0, r.stderr);
    await done(p, "i41", "i42");

    assert.equal(p.runs(), 1, "one Deploy, one run, for every waiting item");
    assert.equal(readFileSync(join(p.out, "sha"), "utf8").trim(), head);
    const where = readFileSync(join(p.out, "pwd"), "utf8").trim();
    assert.ok(
      relative(p.root, where).startsWith(".."),
      `it ran outside the project's checkout, not in ${where}`,
    );
    assert.equal(
      readFileSync(join(p.out, "status"), "utf8").trim(),
      "",
      "the checkout was clean",
    );
    const snap = p.snapshot();
    assert.deepEqual(snap.deploy.waiting, []);
    assert.equal(snap.deploy.running, false);
    assert.equal(snap.deploy.last.ok, true);
    assert.equal(snap.deploy.last.sha, head);
    assert.ok(!Number.isNaN(Date.parse(snap.deploy.last.at)));
    assert.equal(p.state().kim.cursor, 1, "the event is acknowledged");
  },
);

test(
  "5. Given nothing waiting to deploy, when a Deploy comes, then nothing runs",
  { timeout: 60_000 },
  async () => {
    const p = project("empty", {
      items: [
        { id: "i60", title: "Already out", pr: 60, extra: { station: "done" } },
      ],
    });
    const r = p.factory(["kim", "events", "--file", p.requestDeploy()]);
    assert.equal(r.status, 0, r.stderr);
    await sleep(3_000);
    assert.equal(p.runs(), 0);
    assert.equal(p.state().kim.cursor, 1, "the event is still acknowledged");
  },
);

test(
  "6. Given a deploy running, when Deploy is pressed again (and twice in one batch), then the second request is ignored and the command runs once",
  { timeout: 120_000 },
  async () => {
    const p = mergedAndWaiting("twice");
    writeFileSync(p.deploySh, DEPLOY_OK(p.out, { slow: 4 }), { mode: 0o755 });
    const first = p.factoryAsync([
      "kim",
      "events",
      "--file",
      p.requestDeploy(),
    ]);
    const firstExit = new Promise((r) => first.on("exit", r));
    await until("the deploy to start", () =>
      existsSync(join(p.out, "started")),
    );
    // While it runs, the floor says so.
    assert.equal(p.snapshot().deploy.running, true);
    const again = p.factory(["kim", "events", "--file", p.requestDeploy(2)]);
    assert.equal(again.status, 0, again.stderr);
    await firstExit;
    await done(p, "i41", "i42");
    assert.equal(p.runs(), 1);
  },
);

test(
  "7. Given a deploy that fails, then the items stay at Deployable, the line runs on, and its log stays in the hidden home; when Retry is pressed and it works, they are done",
  { timeout: 120_000 },
  async () => {
    const p = mergedAndWaiting("fails");
    writeFileSync(p.deploySh, DEPLOY_FAILS(p.out), { mode: 0o755 });
    const r = p.factory(["kim", "events", "--file", p.requestDeploy()]);
    assert.equal(r.status, 0, r.stderr);
    const failed = await until("the failed deploy to show on the floor", () => {
      const d = p.snapshot().deploy;
      return d?.last && !d.running ? d : null;
    });
    assert.equal(p.runs(), 1);
    assert.equal(failed.last.ok, false);
    assert.ok(!Number.isNaN(Date.parse(failed.last.at)), "when it failed");
    assert.deepEqual([...failed.waiting].sort(), ["i41", "i42"]);

    const s = p.state();
    assert.equal(s.line, "running", "the line keeps running");
    for (const id of ["i41", "i42"]) {
      assert.equal(s.items[id].station, "deployable");
      assert.equal(s.items[id].waiting, null, "not held for the owner");
    }
    // The log, which may hold secrets, is in the hidden home only: not in the state (which every
    // session can read), not in what went to kim, not on GitHub.
    assert.ok(
      filesUnder(join(p.base, ".home")).some((f) => f.text.includes(SECRET)),
      "the deploy's log is kept in the hidden home",
    );
    for (const dir of ["state", "pushes"])
      for (const f of filesUnder(join(p.base, dir)))
        assert.ok(!f.text.includes(SECRET), `${f.file} holds the deploy's log`);
    assert.ok(!JSON.stringify(p.snapshot()).includes(SECRET));
    assert.ok(
      !p.log("gh.log").some((a) => a[0] === "issue" && a[1] === "create"),
      "no issue is filed",
    );

    // Retry: the same Deploy again, and this time it works.
    writeFileSync(p.deploySh, DEPLOY_OK(p.out), { mode: 0o755 });
    const retry = p.factory(["kim", "events", "--file", p.requestDeploy()]);
    assert.equal(retry.status, 0, retry.stderr);
    await done(p, "i41", "i42");
    assert.equal(p.runs(), 2);
    const snap = p.snapshot();
    assert.equal(snap.deploy.last.ok, true);
    assert.deepEqual(snap.deploy.waiting, []);
  },
);
