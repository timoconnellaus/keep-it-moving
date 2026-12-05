// The merge queue (merge-queue.mjs): its order, ordinals, main's run, `main-red`, and the
// heartbeat's reconcile with stand-ins for gh, orca and kim and a real git origin.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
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
import {
  apply,
  failingChecks,
  failsOnMain,
  mainRun,
  mergeQueue,
  newItem,
  ordinal,
} from "./machine.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");

// ---- The pure parts ----

const at = (id, station, queuedAt, extra = {}) => ({
  ...newItem({ id, kind: "change", title: id }),
  station,
  verdict: { sha: "1111111", model: "fable", at: queuedAt },
  queuedAt,
  ...extra,
});

test("the queue is first in, first out by arrival at ci, with the item at merge in front", () => {
  const items = {
    i9: at("i9", "ci", "2026-12-05T10:00:03Z"),
    i1: at("i1", "ci", "2026-12-05T10:00:02Z"),
    i5: at("i5", "merge", "2026-12-05T10:00:09Z"),
    i3: at("i3", "ci", "2026-12-05T10:00:01Z"),
    held: at("held", "ci", "2026-12-05T09:00:00Z", {
      waiting: { reason: "x", class: "factory" },
    }),
    unverified: at("unverified", "ci", "2026-12-05T09:00:00Z", {
      verdict: null,
    }),
    building: at("building", "build", "2026-12-05T09:00:00Z"),
  };
  assert.deepEqual(
    mergeQueue(items).map((i) => i.id),
    ["i5", "i3", "i1", "i9"],
  );
});

test("an item records when it arrives at ci, and a re-run goes to the back", () => {
  let item = {
    ...newItem({ id: "i1", kind: "change", title: "x" }),
    station: "verify",
    history: [],
  };
  item = apply(item, { type: "verify-pass", sha: "abcdef1", model: "fable" });
  assert.equal(item.station, "ci");
  assert.equal(item.queuedAt, item.history.at(-1).at);
  item = apply(item, {
    type: "ci-failed",
    sha: "abcdef1",
    detail: "failed against main at 1234567",
  });
  assert.equal(item.station, "ci-fix");
  item = apply(item, { type: "fixed", sha: "abcdef1" });
  assert.equal(item.station, "ci");
  assert.equal(item.queuedAt, item.history.at(-1).at);
});

test("ordinals", () => {
  assert.deepEqual(
    [1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101, 111].map(ordinal),
    [
      "1st",
      "2nd",
      "3rd",
      "4th",
      "11th",
      "12th",
      "13th",
      "21st",
      "22nd",
      "23rd",
      "101st",
      "111th",
    ],
  );
});

test("main's latest run: red, green or neither, and the same failing checks", () => {
  const run = (...r) => ({ total_count: r.length, check_runs: r });
  const c = (name, status, conclusion) => ({ name, status, conclusion });
  assert.equal(mainRun(run()).state, null);
  assert.equal(mainRun({}).state, null);
  assert.equal(mainRun(run(c("test", "in_progress", null))).state, null);
  assert.equal(
    mainRun(
      run(c("test", "completed", "success"), c("lint", "completed", "skipped")),
    ).state,
    "green",
  );
  const red = mainRun(
    run(c("test", "completed", "failure"), c("lint", "completed", "success")),
  );
  assert.deepEqual(red, { state: "red", failing: ["test"] });
  const front = failingChecks([
    { name: "test", status: "COMPLETED", conclusion: "FAILURE" },
    { name: "lint", status: "COMPLETED", conclusion: "SUCCESS" },
  ]);
  assert.deepEqual(front, ["test"]);
  assert.equal(failsOnMain(front, red), true);
  assert.equal(failsOnMain(["test", "lint"], red), false);
  assert.equal(failsOnMain(front, { state: "green", failing: [] }), false);
});

test("main-red waits at ci-fix with no hold; main-green clears it; a hold while main is red is the factory's", () => {
  let item = { ...at("i1", "ci-fix", "2026-12-05T10:00:00Z"), history: [] };
  assert.throws(() =>
    apply({ ...item, station: "ci" }, { type: "main-red", detail: "x" }),
  );
  item = apply(item, { type: "main-red", detail: "test fails on main too" });
  assert.equal(item.station, "ci-fix");
  assert.equal(item.waiting, null);
  assert.equal(item.mainRed.detail, "test fails on main too");
  assert.equal(item.history.at(-1).event, "main-red");
  const held = apply(item, {
    type: "blocked",
    class: "product",
    detail: "x",
    prevent: "y",
  });
  assert.equal(held.waiting.class, "factory");
  item = apply(item, { type: "main-green" });
  assert.equal(item.mainRed, null);
  assert.equal(item.station, "ci-fix");
});

test("the snapshot shows each queued item's place, the pause, and an item waiting on main", () => {
  const items = {
    a: at("a", "ci", "2026-12-05T10:00:01Z", { history: [] }),
    b: at("b", "ci", "2026-12-05T10:00:02Z", { history: [] }),
    c: at("c", "ci-fix", "2026-12-05T10:00:03Z", {
      history: [],
      mainRed: { since: "2026-12-05T10:00:04Z", detail: "x" },
    }),
  };
  const snap = (state) =>
    Object.fromEntries(
      toSnapshot(state, { plan: {} }).items.map((i) => [i.id, i]),
    );
  let s = snap({ items, line: "running" });
  assert.equal(s.a.activity, "1st to merge");
  assert.equal(s.b.activity, "2nd to merge");
  assert.deepEqual(
    s.b.summary.find((f) => f.label === "Merge queue"),
    { label: "Merge queue", value: "2nd to merge", detail: null },
  );
  assert.match(s.c.activity, /main is red/);
  assert.equal(s.c.waiting, null);
  s = snap({
    items,
    line: "running",
    mergeQueue: { paused: { main: "1234567", checks: ["test"] } },
  });
  assert.equal(s.a.activity, "1st to merge · paused: main is red");
  assert.equal(
    s.b.summary.find((f) => f.label === "Merge queue").detail,
    "paused: main is red",
  );
  assert.ok(Object.values(s).every((i) => i.waiting === null));
});

// ---- The heartbeat ----

const tmp = (name) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)));
const git = (cwd, ...a) =>
  execFileSync("git", ["-c", "user.email=f@x", "-c", "user.name=f", ...a], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();

// gh: a PR's head is its branch's head on the origin; its checks come from checks.json by
// commit ({ "<sha>": [rollup] }), and main's runs from runs.json by commit.
const FAKE_GH = (dir, origin) => `#!/usr/bin/env node
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(join(dir, "gh.log"))}, JSON.stringify(args) + "\\n");
const read = (f) => JSON.parse(fs.readFileSync(${JSON.stringify(dir)} + "/" + f, "utf8"));
if (args[0] === "pr" && args[1] === "view") {
  const pr = read("prs.json")[args.find((a) => /^\\d+$/.test(a))];
  const head = execFileSync("git", ["rev-parse", pr.branch], { cwd: ${JSON.stringify(origin)}, encoding: "utf8" }).trim();
  process.stdout.write(JSON.stringify({ state: pr.state ?? "OPEN", headRefOid: head, statusCheckRollup: read("checks.json")[head] ?? [], mergeable: "MERGEABLE", mergeCommit: pr.mergeCommit ?? null, body: "" }));
} else if (args[0] === "api") {
  const sha = args[1].split("/")[4];
  const runs = read("runs.json")[sha] ?? [];
  process.stdout.write(JSON.stringify({ total_count: runs.length, check_runs: runs }));
} else if (args[1] === "list") process.stdout.write("[]");
else process.stdout.write("{}");
`;

const LOGGER = (file) => `#!/usr/bin/env node
require("node:fs").appendFileSync(${JSON.stringify(file)}, JSON.stringify(process.argv.slice(2)) + "\\n");
process.stdout.write("{}");
`;

function project(name, ids, { station = "ci" } = {}) {
  const base = tmp(`mq-${name}`);
  const fake = join(base, "fake");
  for (const d of [fake, join(base, "engine", "bin"), join(base, "state")])
    mkdirSync(d, { recursive: true });
  writeFileSync(join(base, "engine", "bin", "guard.mjs"), "");
  const origin = join(base, "origin.git");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  for (const [file, body] of [
    ["gh", FAKE_GH(base, origin)],
    ["orca", LOGGER(join(base, "orca.log"))],
    ["kim", LOGGER(join(base, "kim.log"))],
  ])
    writeFileSync(join(fake, file), body, { mode: 0o755 });
  const root = join(base, "repo");
  execFileSync("git", ["clone", "-q", origin, root], { stdio: "ignore" });
  git(root, "symbolic-ref", "HEAD", "refs/heads/main");
  writeFileSync(join(root, "README.md"), "the project\n");
  git(root, "add", "README.md");
  git(root, "commit", "-q", "-m", "start");
  git(root, "push", "-q", "origin", "main");
  mkdirSync(join(root, ".factory"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "mq-${name}",
  repo: "me/mq-${name}",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, ".home"))} },
};
`,
  );
  const prs = {};
  const items = {};
  ids.forEach((id, n) => {
    const work = join(base, "workspaces", id);
    execFileSync("git", ["clone", "-q", origin, work], { stdio: "ignore" });
    git(work, "checkout", "-q", "-b", `factory/${id}`);
    writeFileSync(join(work, `${id}.txt`), `${id}\n`);
    git(work, "add", ".");
    git(work, "commit", "-q", "-m", id);
    git(work, "push", "-q", "origin", "HEAD");
    const head = git(work, "rev-parse", "HEAD");
    const when = new Date(Date.UTC(2026, 11, 5, 10, n)).toISOString();
    prs[100 + n] = { branch: `factory/${id}` };
    items[id] = {
      ...newItem({ id, kind: "change", title: `Item ${id}` }),
      branch: `factory/${id}`,
      worktree: work,
      pr: 100 + n,
      station,
      verdict: { sha: head, model: "fable", at: when },
      queuedAt: when,
      history: [{ at: when, event: "verify-pass", station }],
    };
  });
  writeFileSync(join(base, "prs.json"), JSON.stringify(prs));
  writeFileSync(join(base, "checks.json"), "{}");
  writeFileSync(join(base, "runs.json"), "{}");
  const stateFile = join(base, "state", "state.json");
  writeFileSync(
    stateFile,
    JSON.stringify({
      version: 1,
      items,
      ranking: [],
      line: "running",
      parallel: 3,
      kim: { id: `fac-${name}`, cursor: 0 },
    }),
  );
  // Nothing of the caller's factory (a check or a session) reaches the project's.
  const env = { ...process.env, PATH: `${fake}:${process.env.PATH}` };
  for (const k of Object.keys(env)) if (k.startsWith("FACTORY_")) delete env[k];
  env.FACTORY_ENGINE_HOME = join(base, "engine");
  env.FACTORY_NO_RETRO = "1";
  const factory = (...args) =>
    spawnSync(process.execPath, [FACTORY, ...args, "--project", root], {
      cwd: root,
      env,
      encoding: "utf8",
    });
  const json = (f) => JSON.parse(readFileSync(join(base, f), "utf8"));
  const edit = (f, fn) => {
    const v = json(f);
    fn(v);
    writeFileSync(join(base, f), JSON.stringify(v));
  };
  const branch = (id) => git(origin, "rev-parse", `factory/${id}`);
  const main = () => git(origin, "rev-parse", "main");
  const lines = (f) =>
    existsSync(join(base, f))
      ? readFileSync(join(base, f), "utf8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l))
      : [];
  return {
    reconcile: () => {
      const r = factory("reconcile");
      assert.equal(r.status, 0, r.stderr);
      return r;
    },
    factory,
    state: () => JSON.parse(readFileSync(stateFile, "utf8")),
    setState: (fn) => {
      const s = JSON.parse(readFileSync(stateFile, "utf8"));
      fn(s);
      writeFileSync(stateFile, JSON.stringify(s));
    },
    // Main moves: a commit pushed to it from the project's checkout.
    moveMain: (file) => {
      git(root, "pull", "-q", "origin", "main");
      writeFileSync(join(root, file), `${file}\n`);
      git(root, "add", file);
      git(root, "commit", "-q", "-m", file);
      git(root, "push", "-q", "origin", "main");
      return main();
    },
    checks: (sha, rollup) => edit("checks.json", (v) => (v[sha] = rollup)),
    runs: (sha, runs) => edit("runs.json", (v) => (v[sha] = runs)),
    merge: (id, pr) => {
      // GitHub squashes the PR onto main.
      const work = join(base, "workspaces", id);
      git(root, "pull", "-q", "origin", "main");
      git(root, "fetch", "-q", "origin");
      git(root, "merge", "-q", "--squash", `origin/factory/${id}`);
      git(root, "commit", "-q", "-m", `merge ${id}`);
      git(root, "push", "-q", "origin", "main");
      edit("prs.json", (v) => {
        v[pr].state = "MERGED";
        v[pr].mergeCommit = { oid: main() };
      });
      return work;
    },
    branch,
    main,
    contains: (id, sha) =>
      spawnSync("git", ["merge-base", "--is-ancestor", sha, `factory/${id}`], {
        cwd: origin,
      }).status === 0,
    gh: () => lines("gh.log"),
    orca: () => lines("orca.log"),
  };
}

const GREEN = [{ name: "test", status: "COMPLETED", conclusion: "SUCCESS" }];
const RED = [{ name: "test", status: "COMPLETED", conclusion: "FAILURE" }];
const run = (conclusion) => [
  { name: "test", head_sha: "x", status: "completed", conclusion },
];
const RERUNS = (log) =>
  log.filter(
    (a) =>
      (a[0] === "pr" && a[1] === "update-branch") ||
      (a[0] === "run" && a[1] === "rerun") ||
      (a[0] === "workflow" && a[1] === "run"),
  );

test("only the front is brought up to main; on its green CI it merges and the next comes forward", () => {
  const p = project("flow", ["a", "b", "c"]);
  const m1 = p.moveMain("one.txt");
  const [b0, c0] = [p.branch("b"), p.branch("c")];
  p.reconcile();
  assert.ok(p.contains("a", m1), "the front is brought up to main");
  assert.equal(p.branch("b"), b0);
  assert.equal(p.branch("c"), c0);
  const a1 = p.branch("a");
  assert.equal(p.state().items.a.verdict.sha, a1, "the verdict carries");
  assert.equal(p.state().items.a.station, "ci");
  // Its run is going: it isn't pushed again, and B and C stay put even with green checks.
  p.checks(p.branch("b"), GREEN);
  p.reconcile();
  assert.equal(p.branch("a"), a1);
  assert.equal(p.state().items.b.station, "ci");
  // Main moves three times: nothing behind the front is pushed to or re-run.
  for (const f of ["two", "three", "four"]) p.moveMain(`${f}.txt`);
  p.checks(p.branch("a"), GREEN); // the old run
  p.reconcile();
  assert.ok(p.contains("a", p.main()), "the front follows main");
  assert.equal(p.branch("b"), b0);
  assert.equal(p.branch("c"), c0);
  p.checks(p.branch("a"), GREEN);
  p.reconcile();
  assert.equal(p.state().items.a.station, "merge");
  p.merge("a", 100);
  p.reconcile();
  const s = p.state();
  assert.equal(s.items.a.station, "done");
  assert.ok(p.contains("b", p.main()), "B is brought up to the new main");
  assert.equal(p.branch("c"), c0, "C's branch is untouched");
  assert.deepEqual(RERUNS(p.gh()), []);
});

test("a red front with main green goes to ci-fix with the main commit, and the next comes forward", () => {
  const p = project("red", ["a", "b"]);
  const m = p.main();
  p.runs(m, run("success"));
  p.checks(p.branch("a"), RED);
  p.reconcile();
  const a = p.state().items.a;
  assert.equal(a.station, "ci-fix");
  assert.match(
    a.history.at(-1).detail,
    new RegExp(`failed against main at ${m.slice(0, 7)}`),
  );
  assert.equal(
    p.state().items.b.queue?.frontAt != null,
    true,
    "B is the front",
  );
});

test("a front failing on the same checks as main pauses the queue with no hold; main green resumes it", () => {
  const p = project("pause", ["a", "b"]);
  const m = p.main();
  p.runs(m, run("failure"));
  p.checks(p.branch("a"), RED);
  p.reconcile();
  let s = p.state();
  assert.equal(s.items.a.station, "ci");
  assert.equal(s.items.a.waiting, null);
  assert.equal(s.items.a.ciFixes ?? 0, 0);
  assert.equal(s.mergeQueue.paused.main, m);
  const dry = JSON.parse(p.factory("kim", "push", "--dry-run").stdout);
  const a = dry.items.find((i) => i.id === "a");
  assert.equal(a.activity, "1st to merge · paused: main is red");
  assert.equal(
    dry.items.find((i) => i.id === "b").activity,
    "2nd to merge · paused: main is red",
  );
  assert.ok(dry.items.every((i) => i.waiting === null));
  // Still red: nothing moves.
  const a0 = p.branch("a");
  p.reconcile();
  assert.equal(p.branch("a"), a0);
  // The fix lands on main and its run is green: the front is brought up and runs again.
  const fix = p.moveMain("fix.txt");
  p.runs(fix, run("success"));
  p.reconcile();
  s = p.state();
  assert.equal(s.mergeQueue, undefined);
  assert.ok(p.contains("a", fix));
  assert.equal(s.items.a.station, "ci");
});

test("a CI fixer's main-red waits, and its fixer is relaunched once when main goes green", () => {
  const p = project("mainred", ["a"], { station: "ci-fix" });
  p.setState((s) => {
    s.items.a.history.push({
      at: new Date().toISOString(),
      event: "ci-failed",
      station: "ci-fix",
    });
  });
  const r = p.factory(
    "event",
    "a",
    "main-red",
    "--detail",
    "test fails on main too",
  );
  assert.equal(r.status, 0, r.stderr);
  const m = p.main();
  p.runs(m, run("failure"));
  p.reconcile();
  const launches = () => p.orca().filter((a) => a[0] === "agent").length;
  assert.equal(launches(), 0);
  assert.ok(p.state().items.a.mainRed);
  p.runs(m, run("success"));
  p.reconcile();
  assert.equal(p.state().items.a.mainRed, null);
  assert.equal(launches(), 1);
  p.reconcile();
  assert.equal(launches(), 1, "launched once");
});
