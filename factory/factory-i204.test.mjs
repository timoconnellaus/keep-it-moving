// Item i204 (issue #204): the merge station is a merge queue. Items ready to merge (at ci with a
// verdict) wait in the order they arrived. Only the front is brought up to main (origin/main merged
// into its branch and pushed, which makes GitHub run CI once on it): green, it goes on to merge and
// the next comes forward; red, it leaves for ci-fix with "failed against main at <sha>". When the
// front fails on checks that also fail on main's latest run, main is red: the queue pauses, with no
// hold, and resumes on the first beat after main's CI is green. A CI fixer whose failures are on
// main too sends `main-red`: it waits without a hold and is relaunched once main is green.
//
// Each test is a project of its own: a git repository with a bare origin (the PR branches live
// there), each item's workspace a clone on its branch, and stand-ins for gh, orca and kim that log
// what they're asked. The gh stand-in reads a PR's head from origin's branch, and the checks of any
// commit from checks.json, as GitHub would report them.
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
import { apply, newItem } from "./machine.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");

const tmp = (name) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)));
const git = (cwd, ...a) =>
  execFileSync(
    "git",
    ["-c", "user.email=f@example.com", "-c", "user.name=f", ...a],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  ).trim();
const pause = (ms) =>
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// gh: PRs from prs.json ({ "<n>": { branch, state, mergeCommit } }), each PR's head read from
// origin's branch; the checks of a commit from checks.json ({ "<sha>": [{ name, conclusion }] }),
// for a PR's statusCheckRollup and for `gh api repos/<repo>/commits/<ref>/check-runs`.
const FAKE_GH = (dir, origin) => `#!/usr/bin/env node
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(join(dir, "gh.log"))}, JSON.stringify(args) + "\\n");
const read = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return d; } };
const prs = read(${JSON.stringify(join(dir, "prs.json"))}, {});
const checks = read(${JSON.stringify(join(dir, "checks.json"))}, {});
const rev = (ref) => { try { return execFileSync("git", ["--git-dir", ${JSON.stringify(origin)}, "rev-parse", ref], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return null; } };
const shaOf = (ref) => /^[0-9a-f]{40}$/.test(ref) ? ref : rev("refs/heads/" + ref) ?? rev(ref);
const num = args.find((a, i) => i > 1 && /^#?\\d+$/.test(a));
const n = num && num.replace("#", "");
if (args[0] === "pr" && args[1] === "view") {
  const pr = prs[n];
  if (!pr) { process.stderr.write("no pull request " + n + "\\n"); process.exit(1); }
  const head = rev("refs/heads/" + pr.branch) ?? "0000000";
  process.stdout.write(JSON.stringify({
    number: Number(n),
    state: pr.state ?? "OPEN",
    headRefName: pr.branch,
    headRefOid: pr.state === "MERGED" ? pr.head ?? head : head,
    baseRefName: "main",
    statusCheckRollup: (checks[head] ?? []).map((c) => ({ __typename: "CheckRun", name: c.name, status: "COMPLETED", conclusion: c.conclusion.toUpperCase() })),
    mergeCommit: pr.mergeCommit ?? null,
    mergeable: "MERGEABLE",
    body: "",
  }));
} else if (args[0] === "api") {
  const path = args.find((a) => /commits\\//.test(a)) ?? "";
  const m = path.match(/commits\\/([^/?]+)\\/(check-runs|status)/);
  const sha = m && shaOf(decodeURIComponent(m[1]));
  const list = (sha && checks[sha]) ?? [];
  if (m && m[2] === "check-runs")
    process.stdout.write(JSON.stringify({ total_count: list.length, check_runs: list.map((c, k) => ({ id: k + 1, name: c.name, head_sha: sha, status: "completed", conclusion: c.conclusion.toLowerCase() })) }));
  else if (m)
    process.stdout.write(JSON.stringify({ sha, state: list.length === 0 ? "pending" : list.some((c) => c.conclusion.toLowerCase() !== "success") ? "failure" : "success", statuses: [] }));
  else process.stdout.write("{}");
} else if (args[0] === "issue" && args[1] === "view") {
  process.stdout.write(JSON.stringify({ number: Number(n), title: "issue " + n, body: "", labels: [{ name: "factory" }], state: "OPEN", comments: [] }));
} else if (args[1] === "list") process.stdout.write("[]");
else process.stdout.write("");
`;

const FAKE_ORCA = (dir) => `#!/usr/bin/env node
const fs = require("node:fs");
fs.appendFileSync(${JSON.stringify(join(dir, "orca.log"))}, JSON.stringify(process.argv.slice(2)) + "\\n");
process.stdout.write("{}");
`;

const FAKE_KIM = (dir) => `#!/usr/bin/env node
const fs = require("node:fs");
fs.appendFileSync(${JSON.stringify(join(dir, "kim.log"))}, JSON.stringify(process.argv.slice(2)) + "\\n");
process.stdout.write("{}");
`;

const GREEN = [{ name: "test", conclusion: "success" }];
const RED = [{ name: "test", conclusion: "failure" }];

// A project whose `items` ({ id, pr, at }) are brought, in the order given, by the events a real
// item has, to `at` ("ci" by default; "ci-fix" after a CI failure). Each item's build is on its
// own branch, cut from main and pushed, with green checks from its build. The items are stored in
// the reverse order, so neither the state's order nor their ids say which came first.
function project(name, items) {
  const base = tmp(`i204-${name}`);
  const fake = join(base, "fake");
  for (const d of [fake, join(base, "engine", "bin"), join(base, ".home")])
    mkdirSync(d, { recursive: true });
  writeFileSync(join(base, "engine", "bin", "guard.mjs"), "");
  const origin = join(base, "origin.git");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  for (const [file, body] of [
    ["gh", FAKE_GH(base, origin)],
    ["orca", FAKE_ORCA(base)],
    ["kim", FAKE_KIM(base)],
  ])
    writeFileSync(join(fake, file), body, { mode: 0o755 });

  const root = join(base, "repo");
  execFileSync("git", ["clone", "-q", origin, root], { stdio: "ignore" });
  git(root, "symbolic-ref", "HEAD", "refs/heads/main");
  git(root, "config", "user.email", "f@example.com");
  git(root, "config", "user.name", "f");
  writeFileSync(join(root, "README.md"), "the project\n");
  writeFileSync(join(root, ".gitignore"), ".factory/\n");
  git(root, "add", "README.md", ".gitignore");
  git(root, "commit", "-q", "-m", "start");
  git(root, "push", "-q", "origin", "main");
  mkdirSync(join(root, ".factory", "roles"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: ${JSON.stringify(`queue-${name}`)},
  repo: "me/queue-${name}",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, ".home"))} },
};
`,
  );
  for (const r of ["ci-fixer", "contract"])
    writeFileSync(join(root, ".factory", "roles", `${r}.md`), `# Role: ${r}\n`);

  const prs = {};
  const checks = {};
  const seeded = [];
  for (const i of items) {
    const branch = `factory/${i.id}`;
    const worktree = join(base, "workspaces", i.id);
    execFileSync("git", ["clone", "-q", origin, worktree], {
      stdio: "ignore",
    });
    git(worktree, "config", "user.email", "f@example.com");
    git(worktree, "config", "user.name", "f");
    git(worktree, "checkout", "-q", "-b", branch);
    writeFileSync(join(worktree, `${i.id}.js`), `export const ${i.id} = 1;\n`);
    git(worktree, "add", ".");
    git(worktree, "commit", "-q", "-m", `${i.id}: the build`);
    git(worktree, "push", "-q", "-u", "origin", branch);
    const sha = git(worktree, "rev-parse", "HEAD");
    prs[i.pr] = { branch, state: "OPEN" };
    checks[sha] = GREEN;

    let item = newItem({
      id: i.id,
      kind: "change",
      title: `Item ${i.id}`,
      source: { issue: Number(i.id.slice(1)) },
    });
    item = apply(item, { type: "start", branch, worktree });
    item = apply(item, {
      type: "contract-ok",
      work: { kind: "routine", size: "normal" },
      detail: "1 scenario",
    });
    item = apply(item, { type: "built", sha, pr: i.pr });
    item = {
      ...item,
      scenarioRun: {
        sha,
        passed: true,
        at: new Date().toISOString(),
        started: new Date().toISOString(),
      },
    };
    item = apply(item, { type: "verify-pass", sha, model: "fable" });
    if (i.at === "ci-fix")
      item = apply(item, { type: "ci-failed", detail: "CI failed: test" });
    seeded.push(item);
    pause(20); // each arrives after the one before
  }
  mkdirSync(join(base, "state"), { recursive: true });
  writeFileSync(
    join(base, "state", "state.json"),
    JSON.stringify(
      {
        version: 1,
        items: Object.fromEntries(seeded.reverse().map((i) => [i.id, i])),
        ranking: [],
        line: "running",
        parallel: 5,
        kim: { id: `fac-${name}`, cursor: 0 },
      },
      null,
      2,
    ),
  );
  const writePrs = () =>
    writeFileSync(join(base, "prs.json"), JSON.stringify(prs, null, 2));
  const writeChecks = () =>
    writeFileSync(join(base, "checks.json"), JSON.stringify(checks, null, 2));
  writePrs();
  writeChecks();

  const env = { ...process.env, PATH: `${fake}:${process.env.PATH}` };
  for (const k of Object.keys(env)) if (k.startsWith("FACTORY_")) delete env[k];
  Object.assign(env, {
    FACTORY_ENGINE_HOME: join(base, "engine"),
    FACTORY_NO_RETRO: "1",
  });

  const run = (cwd, ...args) =>
    spawnSync(process.execPath, [FACTORY, ...args, "--project", root], {
      cwd,
      env,
      encoding: "utf8",
    });
  const factory = (cwd, ...args) => {
    const r = run(cwd, ...args);
    assert.equal(
      r.status,
      0,
      `factory ${args.join(" ")} exited ${r.status}:\n${r.stdout}\n${r.stderr}`,
    );
    return r.stdout;
  };
  // One beat of the heartbeat: the reconcile it runs after each batch of events.
  const beat = () => factory(root, "reconcile");
  const all = () =>
    JSON.parse(readFileSync(join(base, "state", "state.json"), "utf8"));
  const item = (id) => all().items[id];
  // The branch's head on origin: what GitHub has, and runs CI on.
  const head = (id) =>
    git(root, "--git-dir", origin, "rev-parse", `refs/heads/factory/${id}`);
  const mainHead = () =>
    git(root, "--git-dir", origin, "rev-parse", "refs/heads/main");
  const contains = (id, sha) =>
    spawnSync(
      "git",
      ["--git-dir", origin, "merge-base", "--is-ancestor", sha, head(id)],
      { stdio: "ignore" },
    ).status === 0;
  // Main moves: a commit pushed to origin's main, with `ci` its checks ([] for none yet).
  let moves = 0;
  const moveMain = (ci = GREEN) => {
    moves++;
    git(root, "fetch", "-q", "origin");
    git(root, "reset", "-q", "--hard", "origin/main");
    writeFileSync(join(root, `main-${moves}.txt`), `main moved ${moves}\n`);
    git(root, "add", `main-${moves}.txt`);
    git(root, "commit", "-q", "-m", `main moves (${moves})`);
    git(root, "push", "-q", "origin", "main");
    const sha = git(root, "rev-parse", "HEAD");
    setChecks(sha, ci);
    return sha;
  };
  const setChecks = (sha, list) => {
    checks[sha] = list;
    writeChecks();
  };
  // GitHub merges the item's PR: its branch squashed onto main, the PR marked merged.
  const mergeOnGitHub = (id, pr, ci = GREEN) => {
    git(root, "fetch", "-q", "origin");
    git(root, "reset", "-q", "--hard", "origin/main");
    git(root, "merge", "-q", "--squash", `origin/factory/${id}`);
    git(root, "commit", "-q", "-m", `${id} (#${pr})`);
    git(root, "push", "-q", "origin", "main");
    const sha = git(root, "rev-parse", "HEAD");
    prs[pr] = {
      ...prs[pr],
      state: "MERGED",
      head: head(id),
      mergeCommit: { oid: sha },
    };
    writePrs();
    setChecks(sha, ci);
    return sha;
  };
  // What kim is sent: the floor's cards (`activity`) and each item page's Summary (`summary`).
  const snapshot = () => {
    const out = factory(root, "kim", "push", "--dry-run");
    return JSON.parse(out.slice(out.indexOf("{")));
  };
  const card = (snap, id) => snap.items.find((i) => i.id === id);
  const facts = (snap, id) =>
    (card(snap, id).summary ?? [])
      .map((f) => `${f.label}: ${f.value}${f.detail ? ` ${f.detail}` : ""}`)
      .join("\n");
  const log = (file) =>
    existsSync(join(base, file))
      ? readFileSync(join(base, file), "utf8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l))
      : [];
  return {
    base,
    root,
    origin,
    factory,
    run,
    beat,
    all,
    item,
    head,
    mainHead,
    contains,
    moveMain,
    setChecks,
    mergeOnGitHub,
    snapshot,
    card,
    facts,
    ghLog: () => log("gh.log"),
    orcaLog: () => log("orca.log"),
    worktree: (id) => join(base, "workspaces", id),
  };
}

// A, B and C reach ci in that order. Their ids sort otherwise (i5 < i7 < i9) and the state stores
// them C, B, A, so only the order they arrived in says A is first.
const A = { id: "i7", pr: 71 };
const B = { id: "i5", pr: 51 };
const C = { id: "i9", pr: 91 };

// The gh commands that would make GitHub run CI on the PR (or its branch) without the engine
// pushing a commit to it: updating the branch, re-running or dispatching a workflow.
const reruns = (log, pr, branch) =>
  log.filter(
    (a) =>
      ((a[0] === "pr" && a[1] === "update-branch") ||
        (a[0] === "run" && a[1] === "rerun") ||
        (a[0] === "workflow" && a[1] === "run") ||
        (a[0] === "api" &&
          a.some((x) => /rerun|dispatches|update-branch/.test(x)))) &&
      a.some(
        (x) =>
          x === String(pr) ||
          x === `#${pr}` ||
          x.includes(branch) ||
          x.includes(`/pulls/${pr}/`),
      ),
  );

test("1. Given three items ready to merge, A then B then C, when the queue runs, then only A's branch is brought up to main and CI runs on A alone", () => {
  const p = project("one", [A, B, C]);
  const b0 = p.head(B.id);
  const c0 = p.head(C.id);
  const a0 = p.head(A.id);
  const m1 = p.moveMain();

  p.beat();
  assert.ok(
    p.contains(A.id, m1),
    "A, first to arrive, is brought up to main: origin/main merged into its branch and pushed",
  );
  assert.notEqual(
    p.head(A.id),
    a0,
    "A's branch has a new commit for CI to run on",
  );
  assert.ok(p.contains(A.id, a0), "A's branch keeps its build");
  assert.equal(
    p.item(A.id).station,
    "ci",
    "A waits for its one CI run at ci: the queue's merge of main is not a new build to verify",
  );
  assert.ok(!p.item(A.id).waiting, "A is not held");
  assert.equal(p.head(B.id), b0, "B's branch is untouched: no CI runs on it");
  assert.equal(p.head(C.id), c0, "C's branch is untouched: no CI runs on it");

  // A's one run passes: A goes on to merge. B and C, green from their builds, stay queued.
  p.setChecks(p.head(A.id), GREEN);
  p.beat();
  assert.equal(
    p.item(A.id).station,
    "merge",
    "A's run on main passed: on to merge",
  );
  for (const [x, was] of [
    [B, b0],
    [C, c0],
  ]) {
    assert.equal(
      p.item(x.id).station,
      "ci",
      `${x.id} still waits in the queue`,
    );
    assert.equal(p.head(x.id), was, `${x.id}'s branch is still untouched`);
  }
  assert.deepEqual(
    reruns(p.ghLog(), B.pr, "factory/i5"),
    [],
    "no CI rerun asked for B",
  );
  assert.deepEqual(
    reruns(p.ghLog(), C.pr, "factory/i9"),
    [],
    "no CI rerun asked for C",
  );
});

// A's run passed and it merged: the queue's next beat brings B up to the new main.
function aMerged(name) {
  const p = project(name, [A, B, C]);
  const c0 = p.head(C.id);
  p.moveMain();
  p.beat();
  p.setChecks(p.head(A.id), GREEN);
  p.beat();
  assert.equal(p.item(A.id).station, "merge");
  const m2 = p.mergeOnGitHub(A.id, A.pr);
  return { p, c0, m2 };
}

test("2. Given A merges, when B comes to the front, then B is brought up to the new main and CI runs once on B; C's CI hasn't run again", () => {
  const { p, c0, m2 } = aMerged("two");
  const b0 = p.head(B.id);

  p.beat();
  // B comes forward on the beat that sees A merged, or the next.
  if (p.head(B.id) === b0) p.beat();
  assert.ok(
    ["done", "deployable"].includes(p.item(A.id).station),
    "A is merged and off the line",
  );
  assert.ok(
    p.contains(B.id, m2),
    "B is brought up to the new main, with A in it",
  );
  assert.notEqual(
    p.head(B.id),
    b0,
    "B's branch has a new commit for its one CI run",
  );
  assert.equal(
    p.item(B.id).station,
    "ci",
    "B waits for that run at ci, not sent to verify",
  );
  assert.ok(!p.item(B.id).waiting);
  assert.equal(
    p.head(C.id),
    c0,
    "C's branch is untouched: its CI hasn't run again",
  );

  // The next beat, B's run still going: B isn't brought up again, so CI runs once on it.
  const b1 = p.head(B.id);
  p.beat();
  assert.equal(
    p.head(B.id),
    b1,
    "one CI run on B: no second push while it runs",
  );
  assert.equal(p.head(C.id), c0, "C still untouched");
  assert.deepEqual(
    reruns(p.ghLog(), C.pr, "factory/i9"),
    [],
    "no CI rerun asked for C",
  );

  // B's run passes: on to merge.
  p.setChecks(b1, GREEN);
  p.beat();
  assert.equal(p.item(B.id).station, "merge");
  assert.equal(p.head(C.id), c0);
});

test("3. Given main's last run is green, when B's CI fails at the front, then B goes to ci-fix with \"failed against main at <sha>\", and C comes forward", () => {
  const { p, c0, m2 } = aMerged("three");
  p.beat();
  if (!p.contains(B.id, m2)) p.beat();
  assert.ok(p.contains(B.id, m2), "B is brought up to the new main");
  const ciFixes = p.item(B.id).ciFixes ?? 0;

  p.setChecks(p.head(B.id), RED); // main's run at m2 is green
  p.beat();
  const b = p.item(B.id);
  assert.equal(
    b.station,
    "ci-fix",
    "B's failure is its own: it goes to the CI fixer",
  );
  assert.ok(!b.waiting, "B is not held");
  assert.equal(b.ciFixes, ciFixes + 1, "a CI fix round starts");
  const said = b.history
    .map((h) => `${h.detail ?? ""} ${h.summary ?? ""}`)
    .join("\n");
  const at = said.match(/failed against main at ([0-9a-f]{7,40})/);
  assert.ok(
    at,
    `B's history says it failed against main at a commit:\n${said}`,
  );
  assert.ok(
    m2.startsWith(at[1]),
    `the commit named is the main B was brought up to (${m2})`,
  );

  // C comes forward (this beat or the next) and is brought up to main.
  if (p.head(C.id) === c0) p.beat();
  assert.ok(
    p.contains(C.id, m2),
    "C, next in the queue, is brought up to main",
  );
  assert.notEqual(p.head(C.id), c0);
  assert.equal(p.item(C.id).station, "ci");
  assert.ok(!p.item(C.id).waiting);
});

// The front's run fails on the same checks as main's latest run: the queue pauses.
function paused(name) {
  const p = project(name, [A, B, C]);
  const b0 = p.head(B.id);
  const c0 = p.head(C.id);
  const m1 = p.moveMain();
  p.beat();
  assert.ok(p.contains(A.id, m1));
  const a1 = p.head(A.id);
  p.setChecks(m1, RED); // main's latest run is red
  p.setChecks(a1, RED); // and the front fails on the same check
  p.beat();
  return { p, a1, b0, c0, m1 };
}

test("4. Given main's latest CI run is red, when the front's CI fails on the same tests, then the queue shows \"paused: main is red\", no item is held, and nothing appears in Waiting for you", () => {
  const { p, a1, b0, c0 } = paused("four");
  const a = p.item(A.id);
  assert.equal(
    a.station,
    "ci",
    "A stays at the front: not sent to the CI fixer",
  );
  assert.ok(!a.waiting, "A is not held");
  assert.equal(a.ciFixes ?? 0, 0, "no CI fix round is counted against A");
  for (const [x, was] of [
    [B, b0],
    [C, c0],
  ]) {
    assert.equal(p.item(x.id).station, "ci");
    assert.ok(!p.item(x.id).waiting);
    assert.equal(
      p.head(x.id),
      was,
      `${x.id} doesn't come forward while main is red`,
    );
  }

  const snap = p.snapshot();
  const card = (x, id) => p.card(x, id);
  assert.match(
    card(snap, A.id).activity,
    /paused: main is red/,
    "the floor's card for the front says the queue is paused",
  );
  assert.match(
    p.facts(snap, A.id),
    /paused: main is red/,
    "and so does its page",
  );
  for (const x of [A, B, C])
    assert.equal(
      card(snap, x.id).waiting ?? null,
      null,
      `${x.id} is not in Waiting for you`,
    );
  assert.ok(
    !Object.values(p.all().gates ?? {}).some((g) => g.status === "open"),
    "no gate is opened for the owner",
  );

  // Main still red on the next beat: nothing moves, and the queue still says why.
  p.beat();
  assert.equal(p.head(A.id), a1, "no new run on A while main is red");
  assert.equal(p.item(A.id).station, "ci");
  assert.ok(!p.item(A.id).waiting);
  assert.match(card(p.snapshot(), A.id).activity, /paused: main is red/);
});

test("5. Given the queue is paused, when main's next CI run passes, then the front's CI runs again on the next beat", () => {
  const { p, a1, b0, c0 } = paused("five");
  assert.match(p.card(p.snapshot(), A.id).activity, /paused: main is red/);

  const m2 = p.moveMain(GREEN); // main's fix lands, and its run passes
  p.beat();
  assert.ok(p.contains(A.id, m2), "the front is brought up to main's fix");
  assert.notEqual(p.head(A.id), a1, "a new commit on A: its CI runs again");
  assert.equal(p.item(A.id).station, "ci");
  assert.ok(!p.item(A.id).waiting);
  assert.doesNotMatch(
    p.card(p.snapshot(), A.id).activity,
    /paused: main is red/,
    "the queue is no longer paused",
  );
  assert.equal(p.head(B.id), b0);
  assert.equal(p.head(C.id), c0);

  // That run passes: A goes on to merge.
  p.setChecks(p.head(A.id), GREEN);
  p.beat();
  assert.equal(p.item(A.id).station, "merge");
});

test("6. Given an item at ci-fix whose failures are on main too, when its fixer sends main-red, then it waits without a hold and is relaunched after main goes green", () => {
  const X = { id: "i3", pr: 31, at: "ci-fix" };
  const p = project("six", [X]);
  const m0 = p.mainHead();
  p.setChecks(m0, RED); // main's latest run fails, as the item's did

  p.factory(
    p.worktree(X.id),
    "event",
    X.id,
    "main-red",
    "--detail",
    "The failing test fails on main's latest run too.",
    "--no-launch",
  );
  let x = p.item(X.id);
  assert.equal(x.station, "ci-fix", "it stays with the CI fixer");
  assert.ok(!x.waiting, "it is not held");
  let snap = p.snapshot();
  assert.equal(
    p.card(snap, X.id).waiting ?? null,
    null,
    "nothing in Waiting for you",
  );
  assert.match(
    p.card(snap, X.id).activity,
    /main is red/,
    "its card says it waits on main",
  );

  // Main still red: no fixer is launched.
  const launches = () =>
    p
      .orcaLog()
      .filter(
        (a) =>
          a[0] === "agent" &&
          a[1] === "launch" &&
          a.includes(`path:${p.worktree(X.id)}`),
      ).length;
  p.beat();
  assert.equal(launches(), 0, "no fixer while main is red");
  assert.ok(!p.item(X.id).waiting);

  // Main's next run passes: the next beat relaunches the fixer.
  p.moveMain(GREEN);
  p.beat();
  assert.equal(launches(), 1, "the CI fixer is relaunched once main is green");
  x = p.item(X.id);
  assert.equal(x.station, "ci-fix");
  assert.ok(!x.waiting);
  snap = p.snapshot();
  assert.doesNotMatch(p.card(snap, X.id).activity, /main is red/);

  // A later beat doesn't launch it again.
  p.beat();
  assert.equal(launches(), 1, "relaunched once, not on every beat");
});

test('7. Given an item 2nd in the queue, when the floor or its page is opened, then its card and its page say "2nd to merge"', () => {
  const p = project("seven", [A, B, C]);
  p.moveMain();
  p.beat();
  const snap = p.snapshot();
  assert.match(p.card(snap, A.id).activity, /1st to merge/);
  assert.match(
    p.card(snap, B.id).activity,
    /2nd to merge/,
    "B's card on the floor",
  );
  assert.match(p.card(snap, C.id).activity, /3rd to merge/);
  assert.match(p.facts(snap, B.id), /2nd to merge/, "B's page, in its Summary");
  assert.match(p.facts(snap, C.id), /3rd to merge/);

  // A merges: B is 1st, C 2nd.
  p.setChecks(p.head(A.id), GREEN);
  p.beat();
  p.mergeOnGitHub(A.id, A.pr);
  p.beat();
  p.beat();
  const after = p.snapshot();
  assert.match(p.card(after, B.id).activity, /1st to merge/);
  assert.match(p.card(after, C.id).activity, /2nd to merge/);
  assert.match(p.facts(after, C.id), /2nd to merge/);
});

test("8. Given a queued item, when main moves 3 times, then the item has had no CI runs since it joined the queue", () => {
  const p = project("eight", [A, B, C]);
  p.beat();
  const c0 = p.head(C.id);
  const b0 = p.head(B.id);
  for (let k = 0; k < 3; k++) {
    p.moveMain(GREEN);
    p.beat();
  }
  assert.equal(p.head(C.id), c0, "no commit pushed to C: no CI run on it");
  assert.equal(p.head(B.id), b0, "nor to B, waiting ahead of it");
  for (const x of [B, C]) {
    assert.equal(
      p.item(x.id).station,
      "ci",
      `${x.id} still waits in the queue`,
    );
    assert.ok(!p.item(x.id).waiting);
  }
  assert.deepEqual(
    reruns(p.ghLog(), C.pr, "factory/i9"),
    [],
    "no CI rerun asked for C",
  );
  assert.match(
    p.card(p.snapshot(), C.id).activity,
    /3rd to merge/,
    "C keeps its place",
  );
});
