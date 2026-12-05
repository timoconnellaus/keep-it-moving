// Item i150 (issue #150): the snapshot kim's floor gets carries the backlog, each open factory
// issue the feed could add, in the order the feed would take them, through the real `factory`
// command. A project of its own with no stages (as kim's), a stand-in `gh` that lists the open
// issues, and stand-ins for orca and kim; `factory kim push --dry-run` prints what a push sends.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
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

const FACTORY = join(import.meta.dirname, "factory.mjs");
const REPO = "me/backlog";
const tmp = (name) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)));
const git = (cwd, ...a) =>
  execFileSync("git", ["-c", "user.email=f@x", "-c", "user.name=f", ...a], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();

// An open issue as `gh issue list --json number,title,labels,body` gives it.
const issue = (number, title, labels = []) => ({
  number,
  title,
  labels: ["factory", ...labels].map((name) => ({ name })),
  body: `${title}.`,
});

const isFix = (i) => i.labels.some((l) => l.name === "factory-fix");

// kim's backlog as the issue has it: 20 factory fixes and 12 changes, listed by GitHub with the
// changes and fixes mixed (newest first), so the order is the feed's, not GitHub's.
const KIM_ISSUES = Array.from({ length: 32 }, (_, k) => {
  const n = 300 - k;
  return k % 8 < 3
    ? issue(n, `A change numbered ${n}`)
    : issue(n, `A factory fix numbered ${n}`, ["factory-fix"]);
});

function project(name, { issues = [], items = [] } = {}) {
  const base = tmp(`i150-${name}`);
  const fake = join(base, "fake");
  const engine = join(base, "engine");
  for (const d of [fake, join(engine, "bin")])
    mkdirSync(d, { recursive: true });
  writeFileSync(join(engine, "bin", "guard.mjs"), "");
  const issuesFile = join(base, "issues.json");
  writeFileSync(issuesFile, JSON.stringify(issues));
  writeFileSync(
    join(fake, "gh"),
    `#!/usr/bin/env node
const issues = JSON.parse(require("node:fs").readFileSync(${JSON.stringify(issuesFile)}, "utf8"));
const [a, b, ...rest] = process.argv.slice(2);
const n = rest.find((x) => /^\\d+$/.test(x));
if (a === "issue" && b === "list") process.stdout.write(JSON.stringify(issues));
else if (a === "issue" && b === "view") process.stdout.write(JSON.stringify(issues.find((i) => i.number === Number(n)) ?? {}));
else process.stdout.write("{}");
`,
    { mode: 0o755 },
  );
  for (const file of ["orca", "kim"])
    writeFileSync(
      join(fake, file),
      `#!/usr/bin/env node\nprocess.stdout.write("{}");\n`,
      { mode: 0o755 },
    );

  const origin = join(base, "origin.git");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  const root = join(base, "repo");
  execFileSync("git", ["clone", "-q", origin, root], { stdio: "ignore" });
  git(root, "symbolic-ref", "HEAD", "refs/heads/main");
  writeFileSync(join(root, "README.md"), "the project\n");
  mkdirSync(join(root, ".factory"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: ${JSON.stringify(`backlog-${name}`)},
  repo: ${JSON.stringify(REPO)},
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, ".home"))} },
};
`,
  );
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "start");
  git(root, "push", "-q", "origin", "main");

  const seeded = {};
  for (const { id, station } of items) {
    const worktree = join(base, "workspaces", id);
    mkdirSync(worktree, { recursive: true });
    seeded[id] = {
      ...newItem({
        id,
        kind: "change",
        title: `Item ${id}`,
        source: { issue: Number(id.slice(1)) },
      }),
      station,
      branch: `factory/${id}`,
      worktree,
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
        // Stopped, so nothing the commands do starts an item.
        line: "stopped: a test",
        parallel: 2,
        kim: { id: `fac-${name}`, cursor: 0 },
      },
      null,
      2,
    ),
  );

  // None of the factory's own variables from the session running the tests.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("FACTORY_")),
  );
  Object.assign(env, {
    PATH: `${fake}:${process.env.PATH}`,
    FACTORY_ENGINE_HOME: engine,
    // Never the owner's own command or launch agents.
    FACTORY_COMMAND: join(base, "bin", "factory"),
    FACTORY_LAUNCH_AGENTS: join(base, "LaunchAgents"),
    FACTORY_NO_RETRO: "1",
  });

  const ok = (args) => {
    const r = spawnSync(
      process.execPath,
      [FACTORY, ...args, "--project", root],
      { cwd: root, env, encoding: "utf8" },
    );
    assert.equal(r.status, 0, `factory ${args.join(" ")}: ${r.stderr}`);
    return r;
  };
  // The engine reads the open issues (as `factory queue` does), then pushes: what it would send.
  const snapshot = () => {
    ok(["queue"]);
    return JSON.parse(ok(["kim", "push", "--dry-run"]).stdout);
  };
  const state = () =>
    JSON.parse(readFileSync(join(base, "state", "state.json"), "utf8"));
  return { ok, snapshot, state };
}

const issuesIn = (snap) => {
  assert.ok(Array.isArray(snap.backlog), "the snapshot has a backlog");
  return snap.backlog.map((x) => x.issue);
};

test("1. Given 20 open factory fixes and 12 other factory issues that aren't items, when the engine pushes, then the backlog has 32 entries, the 20 factory fixes first, each with issue, title and kind", () => {
  const p = project("kim", { issues: KIM_ISSUES });
  const snap = p.snapshot();
  assert.deepEqual(snap.stages, [], "an issue project has no stages");
  assert.deepEqual(
    issuesIn(snap),
    [...KIM_ISSUES.filter(isFix), ...KIM_ISSUES.filter((i) => !isFix(i))].map(
      (i) => i.number,
    ),
    "feed order: the 20 factory fixes, then the 12 changes, each group as GitHub lists them",
  );
  assert.equal(snap.backlog.length, 32);
  for (const entry of snap.backlog) {
    const source = KIM_ISSUES.find((i) => i.number === entry.issue);
    assert.ok(source, `#${entry.issue} is an open issue`);
    assert.equal(entry.title, source.title);
    assert.equal(entry.kind, isFix(source) ? "factory" : "change");
    assert.equal(entry.url, `https://github.com/${REPO}/issues/${entry.issue}`);
  }
  // Reading the backlog added nothing to the line.
  assert.deepEqual(p.state().items, {});
});

test("2. Given open factory issues that are already items (queued, building, done), when the engine pushes, then they aren't in the backlog, and the one that isn't an item is", () => {
  const p = project("items", {
    issues: [
      issue(401, "Already queued", ["factory-fix"]),
      issue(402, "Already being built"),
      issue(403, "Already done, its issue still open"),
      issue(404, "Not an item yet"),
    ],
    items: [
      { id: "i401", station: "queued" },
      { id: "i402", station: "build" },
      { id: "i403", station: "done" },
    ],
  });
  const snap = p.snapshot();
  assert.deepEqual(issuesIn(snap), [404]);
  // They are on the floor as items instead.
  const ids = snap.items.map((i) => i.id);
  for (const id of ["i401", "i402", "i403"]) assert.ok(ids.includes(id), id);
});

test("3. Given a bug-labelled factory issue, when the engine pushes, then it is first in the backlog, before every factory fix", () => {
  const p = project("bug", {
    issues: [
      issue(501, "A factory fix", ["factory-fix"]),
      issue(502, "A change"),
      issue(503, "Another factory fix", ["factory-fix"]),
      issue(504, "The total is wrong", ["bug"]),
    ],
  });
  const snap = p.snapshot();
  assert.deepEqual(issuesIn(snap), [504, 501, 503, 502]);
  assert.deepEqual(
    snap.backlog.map((x) => x.kind),
    ["bug", "factory", "factory", "change"],
  );
});

test("4. Given an issue labelled screens without mockup-agreed, when the engine pushes, then its entry has screens: true, mockupAgreed: false", () => {
  const p = project("screens", {
    issues: [
      issue(601, "A new page", ["screens"]),
      issue(602, "A small screen fix", ["screens", "mockup-agreed"]),
      issue(603, "No screens"),
    ],
  });
  const snap = p.snapshot();
  assert.deepEqual(issuesIn(snap).toSorted(), [601, 602, 603]);
  const entry = (n) => snap.backlog.find((x) => x.issue === n);
  assert.equal(entry(601).screens, true);
  assert.equal(entry(601).mockupAgreed, false);
  assert.equal(entry(602).screens, true);
  assert.equal(entry(602).mockupAgreed, true);
  assert.equal(entry(603).screens, false);
  // What each waits on, when the engine knows: nothing here.
  for (const x of snap.backlog) assert.equal(x.waits ?? null, null);
});

test("7. Given no open factory issues, when the engine pushes, then the backlog is empty", () => {
  const p = project("empty", { issues: [] });
  const snap = p.snapshot();
  assert.deepEqual(snap.backlog, []);
});
