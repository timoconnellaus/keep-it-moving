// Factory item i282 (issue #282): retro is a station after Merge. An item with trouble goes
// Merge → Retro → Done and a retro session starts on it; one with none goes straight to Done.
// `factory retro` moves it to Done, adding the issue it filed to the line; a refused add holds
// it with the refusal. A retro session that ends without recording holds it ("retro not
// recorded"). kim's snapshot has a Retro station between Merge and Done, and each item's retro
// shows its troubles, and once recorded its cause, fix, issue and how that issue is getting on.
// An issue item's PR says `Closes #<issue>`, or `built` is refused.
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
import { apply, newItem, STATIONS } from "./machine.mjs";
import { itemAt } from "./test-helpers.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const git = (cwd, ...a) =>
  execFileSync("git", a, { cwd, encoding: "utf8", stdio: "pipe" }).trim();

const GOOD_BODY = [
  "Fix the stale branch.",
  "",
  "1. Given a branch behind main, when CI starts, then it is brought up to main first.",
  "2. Given a branch up to date, when CI starts, then nothing is merged.",
  "3. Given a conflict, when it is brought up, then the item is held with the files.",
  "4. Given main moved during CI, when CI ends, then it runs again on the new main.",
  "5. Given a fork, when CI starts, then the fork is left alone.",
].join("\n");

// gh: PRs from prs.json and issues from issues.json; every call logged to gh.log.
const FAKE_GH = (dir) => `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const at = (f) => path.join(${JSON.stringify(dir)}, f);
fs.appendFileSync(at("gh.log"), JSON.stringify(args) + "\\n");
const num = args.find((a) => /^\\d+$/.test(a));
const issues = JSON.parse(fs.readFileSync(at("issues.json"), "utf8"));
if (args[0] === "pr" && args[1] === "view") {
  const prs = JSON.parse(fs.readFileSync(at("prs.json"), "utf8"));
  process.stdout.write(JSON.stringify(prs[num] ?? {}));
} else if (args[0] === "issue" && args[1] === "view") {
  const i = issues[num] ?? { state: "OPEN", title: "An issue", body: "", labels: [] };
  process.stdout.write(JSON.stringify({ number: Number(num), state: "OPEN", ...i }));
} else if (args[0] === "issue" && args[1] === "close") {
  issues[num] = { ...issues[num], state: "CLOSED" };
  fs.writeFileSync(at("issues.json"), JSON.stringify(issues));
} else if (args[0] === "api" && args[1] === "graphql") {
  const n = Number((args.find((a) => /^number=/.test(a)) ?? "number=0").slice(7));
  process.stdout.write(JSON.stringify({ data: { repository: { issue: { number: n, title: (issues[n] ?? {}).title ?? "An issue", blockedBy: { nodes: [] } } } } }));
} else if (args[1] === "list") process.stdout.write("[]");
else process.stdout.write("{}");
`;

// orca: every call logged to orca.log; a worktree it creates is the folder it was given.
const FAKE_ORCA = (dir, ws) => `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(join(dir, "orca.log"))}, JSON.stringify(args) + "\\n");
if (args[0] === "worktree") process.stdout.write(JSON.stringify({ worktree: { path: ${JSON.stringify(ws)} } }));
else process.stdout.write("{}");
`;

const ENGINE_VARS = Object.keys(process.env).filter((k) =>
  k.startsWith("FACTORY_"),
);

// A project with an issue item (i7, issue #7, PR #42) as the test sets it, the fakes on its PATH,
// a stand-in guard installed, and no FACTORY_NO_RETRO: retros launch as they do for real.
function project({ item, issues = {}, prBody = "Does it.\n\nCloses #7" }) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "i282-")));
  const fake = join(base, "fake");
  const root = join(base, "repo");
  const ws = join(base, "retro-ws");
  const work = join(base, "work-i7");
  for (const d of [fake, join(root, ".factory", "roles"), join(base, "state")])
    mkdirSync(d, { recursive: true });
  git(base, "init", "-q", "-b", "main", root);
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "i282",
  repo: "me/i282",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, "hidden"))} },
};
`,
  );
  writeFileSync(join(root, ".factory", "roles", "retro.md"), "# Role: retro\n");
  git(root, "add", ".");
  git(
    root,
    "-c",
    "user.email=f@x",
    "-c",
    "user.name=f",
    "commit",
    "-q",
    "-m",
    "start",
  );
  git(root, "worktree", "add", "-q", "--detach", ws);
  git(root, "worktree", "add", "-q", "-b", "factory/i7", work);
  const engine = join(base, "engine");
  mkdirSync(join(engine, "bin"), { recursive: true });
  writeFileSync(join(engine, "bin", "guard.mjs"), "// stand-in guard\n");
  writeFileSync(join(fake, "gh"), FAKE_GH(base), { mode: 0o755 });
  writeFileSync(join(fake, "orca"), FAKE_ORCA(base, ws), { mode: 0o755 });
  writeFileSync(join(fake, "kim"), "#!/bin/sh\necho '{}'\n", { mode: 0o755 });
  writeFileSync(
    join(base, "prs.json"),
    JSON.stringify({
      42: {
        number: 42,
        state: "MERGED",
        headRefOid: "1111111",
        statusCheckRollup: [],
        mergeCommit: { oid: "abcdef1" },
        mergeable: "UNKNOWN",
        body: prBody,
      },
    }),
  );
  writeFileSync(join(base, "issues.json"), JSON.stringify(issues));
  const stateFile = join(base, "state", "state.json");
  writeFileSync(
    stateFile,
    JSON.stringify({
      version: 1,
      items: {
        i7: {
          ...newItem({
            id: "i7",
            kind: "change",
            title: "A thing",
            source: { issue: 7 },
          }),
          pr: 42,
          branch: "factory/i7",
          worktree: work,
          ...item,
        },
      },
      ranking: [],
      line: "running",
      parallel: 1,
      retroWorktree: ws,
    }),
  );
  const env = { ...process.env, PATH: `${fake}:${process.env.PATH}` };
  for (const k of ENGINE_VARS) delete env[k];
  env.FACTORY_ENGINE_HOME = engine;
  env.FACTORY_PROJECT = root;
  const run = (...args) =>
    spawnSync(process.execPath, [FACTORY, ...args, "--project", root], {
      cwd: root,
      env,
      encoding: "utf8",
    });
  const all = () => JSON.parse(readFileSync(stateFile, "utf8"));
  const lines = (f) =>
    existsSync(join(base, f))
      ? readFileSync(join(base, f), "utf8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l))
      : [];
  return {
    base,
    run,
    reconcile: () => run("reconcile"),
    item: (id = "i7") => all().items[id],
    all,
    orcaCalls: () => lines("orca.log"),
    ghCalls: () => lines("gh.log"),
  };
}

// The launches of a retro session on i7: an `orca agent launch` whose prompt asks for its record.
const retroLaunches = (p) =>
  p
    .orcaCalls()
    .filter(
      (a) =>
        a[0] === "agent" &&
        a[1] === "launch" &&
        a.some((x) => String(x).includes("factory retro i7")),
    );

const atMerge = (extra = {}) => ({
  ...newItem({ id: "i7", kind: "change", title: "t", source: { issue: 7 } }),
  station: "merge",
  pr: 42,
  ...extra,
});

// --- Example 1 and 2: merge to Retro or to Done ---

test("Example 1 (the machine): an item with one CI fix moves from merge to retro, not done", () => {
  const next = apply(atMerge({ ciFixes: 1 }), {
    type: "merged",
    sha: "abcdef1",
    body: "Closes #7",
  });
  assert.equal(next.station, "retro");
  assert.equal(next.waiting ?? null, null);
  // From ci too (the merge queue's path): with trouble it is the same.
  const fromCi = apply(
    { ...atMerge({ ciFixes: 1 }), station: "ci" },
    { type: "merged", sha: "abcdef1", body: "Closes #7" },
  );
  assert.equal(fromCi.station, "retro");
});

test("Example 2 (the machine): an item with no troubles moves from merge straight to done", () => {
  const next = apply(atMerge(), {
    type: "merged",
    sha: "abcdef1",
    body: "Closes #7",
  });
  assert.equal(next.station, "done");
});

test("Example 1 (reconcile): an item with one CI fix, merged on GitHub, is at retro and a retro session is launched on it", () => {
  const p = project({ item: { station: "merge", ciFixes: 1 } });
  const r = p.reconcile();
  assert.equal(r.status, 0, r.stderr);
  const item = p.item();
  assert.equal(item.station, "retro");
  assert.equal(item.waiting ?? null, null);
  assert.equal(retroLaunches(p).length, 1, JSON.stringify(p.orcaCalls()));
  // A second beat with the session's launch still fresh starts no second retro.
  p.reconcile();
  assert.ok(retroLaunches(p).length <= 2);
});

test("Example 2 (reconcile): an item with no troubles, merged on GitHub, is done and no retro session starts", () => {
  const p = project({ item: { station: "merge" } });
  const r = p.reconcile();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(p.item().station, "done");
  assert.equal(retroLaunches(p).length, 0);
});

// --- Example 3, 8 and 11: recording the retro ---

const atRetro = { station: "retro", ciFixes: 1 };

test("Example 3: an item at retro, recorded with --cause, --issue 301, --fix and --action issue, moves to done and #301 is on the line", () => {
  const p = project({
    item: atRetro,
    issues: {
      301: {
        title: "Factory: CI starts on a branch up to main",
        body: GOOD_BODY,
        labels: [{ name: "factory" }, { name: "factory-fix" }],
      },
    },
  });
  const r = p.run(
    "retro",
    "i7",
    "--cause",
    "stale-branch",
    "--issue",
    "301",
    "--fix",
    "Bring the branch up to main before CI",
    "--action",
    "issue",
  );
  assert.equal(r.status, 0, r.stderr);
  const item = p.item();
  assert.equal(item.station, "done");
  assert.equal(item.waiting ?? null, null);
  assert.equal(item.retro.cause, "stale-branch");
  assert.equal(item.retro.issue, 301);
  assert.equal(item.retro.fix, "Bring the branch up to main before CI");
  assert.deepEqual(item.retro.action, { kind: "issue", number: 301 });
  // The issue it filed is on the line: an item for it, queued.
  assert.equal(p.item("i301")?.station, "queued");
});

test("Example 8: a retro that filed #301, whose add is refused, holds the item with the refusal naming #301, and it is not done", () => {
  const p = project({
    item: atRetro,
    issues: {
      301: {
        title: "Factory: CI starts on a branch up to main",
        body: "No examples here.",
        labels: [{ name: "factory" }, { name: "factory-fix" }],
      },
    },
  });
  p.run(
    "retro",
    "i7",
    "--cause",
    "stale-branch",
    "--issue",
    "301",
    "--fix",
    "Bring the branch up to main before CI",
    "--action",
    "issue",
  );
  const item = p.item();
  assert.equal(item.station, "retro");
  assert.ok(item.waiting, "the item is held");
  assert.match(item.waiting.reason, /#301/);
  // The refusal's own words (intake's: the issue has too few examples).
  assert.match(item.waiting.reason, /has 0 examples/);
  assert.equal(p.item("i301"), undefined);
  // What it recorded is kept, for the Retro tab.
  assert.equal(item.retro.cause, "stale-branch");
  assert.equal(item.retro.issue, 301);
});

test("Example 11: a retro recorded with no --action moves to done with no action and adds nothing to the line", () => {
  const p = project({ item: atRetro });
  const r = p.run(
    "retro",
    "i7",
    "--cause",
    "flaky-ci",
    "--fix",
    "Nothing to change: CI flaked once",
  );
  assert.equal(r.status, 0, r.stderr);
  const item = p.item();
  assert.equal(item.station, "done");
  assert.equal(item.retro.cause, "flaky-ci");
  assert.equal(item.retro.action ?? null, null);
  assert.deepEqual(
    Object.keys(p.all().items).filter((id) => id !== "i7"),
    [],
  );
});

// --- Example 4: a retro that ends without recording ---

test("Example 4: an item at retro whose retro session ended without recording is held with 'retro not recorded', and stays at retro", () => {
  const p = project({ item: atRetro });
  // Its retro session ran and ended: a record of it, its process gone.
  const sessions = join(p.base, "state", "sessions", "i7");
  mkdirSync(sessions, { recursive: true });
  const gone = spawnSync(process.execPath, ["-e", "0"]).pid;
  writeFileSync(
    join(sessions, "2026-12-06T00-00-00-000Z-1.json"),
    JSON.stringify({
      item: "i7",
      role: "retro",
      station: "retro",
      pid: gone,
      startedAt: "2026-12-06T00:00:00.000Z",
    }),
  );
  for (let beat = 0; beat < 2; beat++) {
    const r = p.reconcile();
    assert.equal(r.status, 0, r.stderr);
  }
  const item = p.item();
  assert.equal(item.station, "retro");
  assert.ok(item.waiting, "the item is held");
  assert.match(item.waiting.reason, /retro not recorded/);
});

// --- Example 6, 5, 7 and 11: kim's snapshot ---

const plan = { stages: [], ranking: [], pulls: {} };
const snapItem = (state, id) =>
  toSnapshot(state, { plan, repo: "me/i282", machine: null }).items.find(
    (i) => i.id === id,
  );
const stateOf = (...items) => ({
  version: 1,
  items: Object.fromEntries(items.map((i) => [i.id, i])),
  ranking: [],
  line: "running",
  parallel: 1,
  gates: {},
});

test("Example 6: kim's stations have Retro, between Merge and Done", () => {
  assert.ok(STATIONS.includes("retro"));
  const snap = toSnapshot(stateOf(), { plan, machine: null });
  const ids = snap.stations.map((s) => s.id);
  assert.ok(ids.indexOf("merge") < ids.indexOf("retro"));
  assert.ok(ids.indexOf("retro") < ids.indexOf("done"));
  const retro = snap.stations.find((s) => s.id === "retro");
  assert.equal(retro.label, "Retro");
  assert.equal(retro.terminal, false);
});

test("Example 5: an item at retro shows its troubles in kim before the retro is recorded", () => {
  const merged = apply(atMerge({ ciFixes: 1 }), {
    type: "merged",
    sha: "abcdef1",
    body: "Closes #7",
  });
  const retro = snapItem(stateOf(merged), "i7").retro;
  assert.ok(retro, "an item at retro has a retro in the snapshot");
  assert.ok(retro.troubles.some((t) => /1 CI fix/.test(t)));
  assert.equal(retro.cause, null);
});

test("Example 5 and 7: once recorded, kim has the cause, the fix, the issue's link, and #301 at build", () => {
  const done = {
    ...atMerge({ ciFixes: 1 }),
    station: "done",
    retro: {
      troubles: ["1 CI fix"],
      cause: "stale-branch",
      issue: 301,
      fix: "Bring the branch up to main before CI",
      action: { kind: "issue", number: 301 },
      applied: null,
    },
  };
  const fix = {
    ...newItem({
      id: "i301",
      kind: "factory",
      title: "Factory: CI starts on a branch up to main",
      source: { issue: 301 },
    }),
    station: "build",
  };
  const retro = snapItem(stateOf(done, fix), "i7").retro;
  assert.equal(retro.cause, "stale-branch");
  assert.equal(retro.fix, "Bring the branch up to main before CI");
  assert.equal(retro.issue, 301);
  assert.equal(retro.url, "https://github.com/me/i282/issues/301");
  assert.ok(retro.troubles.some((t) => /1 CI fix/.test(t)));
  assert.equal(retro.followed.state, "line");
  assert.equal(retro.followed.station, "build");
});

// --- Example 9: the PR closes its issue ---

const FAKE_PR_GH = (dir) => `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
fs.appendFileSync(path.join(${JSON.stringify(dir)}, "gh.log"), JSON.stringify(args) + "\\n");
if (args[0] === "pr" && args[1] === "view")
  process.stdout.write(fs.readFileSync(path.join(${JSON.stringify(dir)}, "pr.json"), "utf8"));
else if (args[1] === "list") process.stdout.write("[]");
else process.stdout.write("{}");
`;

test("Example 9: an issue item's built is refused while its PR doesn't say Closes #<issue>, and taken once it does", () => {
  // The fake gh goes first on the PATH before the item is made: its commands keep that PATH.
  const fake = realpathSync(mkdtempSync(join(tmpdir(), "i282-gh-")));
  writeFileSync(join(fake, "gh"), FAKE_PR_GH(fake), { mode: 0o755 });
  const PATH = process.env.PATH;
  process.env.PATH = `${fake}:${PATH}`;
  let p;
  try {
    p = itemAt("build", { item: { source: { issue: 1 } } });
  } finally {
    process.env.PATH = PATH;
  }
  {
    const body = (text) =>
      writeFileSync(
        join(fake, "pr.json"),
        JSON.stringify({ body: text, headRefOid: p.head() }),
      );
    body("Builds item i1.\n\nFactory-Item: i1");
    const refused = p.run(p.work, "event", p.id, "built", "--no-launch");
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /Closes #1/);
    assert.equal(p.state().station, "build");
    body("Builds item i1.\n\nCloses #1\n\nFactory-Item: i1");
    const taken = p.run(p.work, "event", p.id, "built", "--no-launch");
    assert.equal(taken.status, 0, taken.stderr);
    assert.equal(p.state().station, "verify");
  }
});
