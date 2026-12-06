// i237 (issue #237): a check before built or fixed that also fails on main is told apart from the
// item's own failure. When a check fails on the branch, the engine runs the same check on a clean
// checkout of origin/main; tests that fail there too are main's: the item is held as a factory
// problem on one shared factory-fix issue, and the result for that main commit is remembered.
//
// Each test is a project of its own: a bare origin whose main has a check script, item workspaces
// cloned on their branches, and a stand-in gh that logs what it's asked. The check prints a TAP
// "not ok" line for each test named in main-fails.txt and branch-fails.txt, and appends the
// commit's label.txt to a log outside the checkout, so a test can see where it ran.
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
import { newItem } from "./machine.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const sandboxed =
  process.platform === "darwin" &&
  spawnSync("sandbox-exec", [
    "-p",
    "(version 1)(allow default)",
    "/usr/bin/true",
  ]).status === 0;
const skip = sandboxed ? false : "sandbox-exec can't run here";

const ALPHA = "alpha-i237-dates";
const BETA = "beta-i237-totals";

const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), "i237-")));
const git = (cwd, ...a) =>
  execFileSync(
    "git",
    ["-c", "user.email=f@example.com", "-c", "user.name=f", ...a],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  ).trim();

// gh: `issue create` prints a new issue's URL (901, 902, ...); `issue view <n>` reads its state
// from issues.json (OPEN by default); a list is empty; anything else prints nothing.
const FAKE_GH = (dir) => `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(join(dir, "gh.log"))}, JSON.stringify(args) + "\\n");
const read = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return d; } };
const issues = read(${JSON.stringify(join(dir, "issues.json"))}, {});
const counter = ${JSON.stringify(join(dir, "issue-counter"))};
if (args[0] === "issue" && args[1] === "create") {
  const n = Number(read(counter, 900)) + 1;
  fs.writeFileSync(counter, String(n));
  process.stdout.write("https://github.com/me/checked/issues/" + n + "\\n");
} else if (args[0] === "issue" && args[1] === "view") {
  const n = Number(args.find((a, i) => i > 1 && /^#?\\d+$/.test(a)).replace("#", ""));
  process.stdout.write(JSON.stringify({ number: n, title: "issue " + n, body: "", labels: [{ name: "factory-fix" }], state: issues[n] ?? "OPEN", comments: [] }));
} else if (args[1] === "list") process.stdout.write("[]");
else if (args[0] === "pr") process.exit(1);
else process.stdout.write("");
`;

const CHECK = (log) => `#!/bin/sh
cat label.txt >> ${JSON.stringify(log)}
n=0
fail=0
for t in $(cat main-fails.txt branch-fails.txt 2>/dev/null); do
  n=$((n+1))
  echo "not ok $n - $t"
  fail=1
done
echo "# tests $n"
exit $fail
`;

const TYPECHECK = `#!/bin/sh
if [ -s main-fails.txt ] || [ -s branch-fails.txt ]; then
  echo "src/app.ts(3,7): error TS2322: Type 'string' is not assignable to type 'number'."
  exit 2
fi
exit 0
`;

// A project with main at label main-1 failing `mainFails`. `checks` are its checks.built; the
// default runs check.sh. `install` is its commands.install.
function project({
  mainFails = [],
  checks = [{ run: "sh check.sh" }],
  install = "true",
} = {}) {
  const base = tmp();
  const fake = join(base, "fake");
  const hidden = join(base, "hidden");
  const stateDir = join(base, "state");
  const log = join(base, "ran.log");
  for (const d of [fake, hidden, stateDir, join(base, "engine", "bin")])
    mkdirSync(d, { recursive: true });
  writeFileSync(join(base, "engine", "bin", "guard.mjs"), "");
  writeFileSync(join(fake, "gh"), FAKE_GH(base), { mode: 0o755 });
  writeFileSync(log, "");

  const root = join(base, "repo");
  const origin = join(base, "origin.git");
  mkdirSync(join(root, ".factory"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "checked",
  repo: "me/checked",
  paths: { state: ${JSON.stringify(stateDir)}, home: ${JSON.stringify(hidden)} },
  commands: { install: ${JSON.stringify(install)} },
  checks: { built: ${JSON.stringify(checks)} },
};
`,
  );
  writeFileSync(join(root, "check.sh"), CHECK(log));
  writeFileSync(join(root, "typecheck.sh"), TYPECHECK);
  writeFileSync(join(root, "label.txt"), "main-1\n");
  writeFileSync(
    join(root, "main-fails.txt"),
    mainFails.map((t) => `${t}\n`).join(""),
  );
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  git(root, "init", "-q", "-b", "main");
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "start");
  git(root, "remote", "add", "origin", origin);
  git(root, "push", "-q", "origin", "main");

  const items = {};
  const stateFile = join(stateDir, "state.json");
  const writeState = () =>
    writeFileSync(
      stateFile,
      JSON.stringify({
        version: 1,
        items,
        ranking: [],
        line: "running",
        parallel: 1,
      }),
    );
  writeState();

  // An item at `station` whose branch, cut from origin/main as it is now, adds `branchFails`.
  const item = (id, { station = "build", branchFails = [] } = {}) => {
    const work = join(base, `work-${id}`);
    git(base, "clone", "-q", origin, work);
    git(work, "checkout", "-q", "-b", `factory/${id}`);
    writeFileSync(join(work, "label.txt"), `branch-${id}\n`);
    writeFileSync(
      join(work, "branch-fails.txt"),
      branchFails.map((t) => `${t}\n`).join(""),
    );
    git(work, "add", ".");
    git(work, "commit", "-q", "-m", `${id}: the build`);
    const s = JSON.parse(readFileSync(stateFile, "utf8"));
    s.items[id] = {
      ...newItem({
        id,
        kind: "factory",
        title: `Item ${id}`,
        source: { issue: Number(id.replace(/\D/g, "")) || 1 },
      }),
      station,
      branch: `factory/${id}`,
      worktree: work,
      ...(station === "ci-fix" ? { pr: 5, ciFixes: 1 } : {}),
    };
    writeFileSync(stateFile, JSON.stringify(s));
    return work;
  };

  // main moves on: a new commit with label `label` failing `fails`.
  const advanceMain = ({ label, fails }) => {
    writeFileSync(join(root, "label.txt"), `${label}\n`);
    writeFileSync(
      join(root, "main-fails.txt"),
      fails.map((t) => `${t}\n`).join(""),
    );
    git(root, "commit", "-q", "-am", `main: ${label}`);
    git(root, "push", "-q", "origin", "main");
    return git(root, "rev-parse", "HEAD");
  };

  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("FACTORY_")) delete env[k];
  env.FACTORY_ENGINE_HOME = join(base, "engine");
  env.FACTORY_NO_RETRO = "1";
  env.FACTORY_PR_RETRY_MS = "1";
  env.PATH = `${fake}:${env.PATH}`;
  const factory = (cwd, ...args) => {
    const r = spawnSync(
      process.execPath,
      [FACTORY, ...args, "--no-launch", "--project", root],
      { cwd, env, encoding: "utf8" },
    );
    return {
      status: r.status ?? 1,
      out: `${r.stdout ?? ""}\n${r.stderr ?? ""}`,
      stderr: r.stderr ?? "",
    };
  };
  const state = (id) => JSON.parse(readFileSync(stateFile, "utf8")).items[id];
  const ghCalls = () =>
    existsSync(join(base, "gh.log"))
      ? readFileSync(join(base, "gh.log"), "utf8")
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l))
      : [];
  const created = () =>
    ghCalls().filter((a) => a[0] === "issue" && a[1] === "create");
  const ran = () => readFileSync(log, "utf8").split("\n").filter(Boolean);
  const mainSha = () => git(root, "rev-parse", "HEAD");
  // The branch merges origin/main, keeping its own label.
  const mergeMain = (work) => {
    git(work, "fetch", "-q", "origin", "main");
    git(work, "merge", "-q", "--no-edit", "-X", "ours", "origin/main");
  };
  const closeIssue = (n) =>
    writeFileSync(join(base, "issues.json"), JSON.stringify({ [n]: "CLOSED" }));
  return {
    base,
    item,
    advanceMain,
    factory,
    state,
    created,
    ran,
    mainSha,
    mergeMain,
    closeIssue,
  };
}

// The item is held as a factory problem on the one shared issue, the hold naming `names` and the
// main commit.
function assertHeldOnMain(p, id, { names, issue = 901, station }) {
  const i = p.state(id);
  assert.equal(i.station, station, "the item stays at its station");
  assert.ok(i.waiting, `${id} is held`);
  assert.equal(i.waiting.class, "factory", "the hold is the factory's");
  assert.deepEqual(i.waiting.issues, [issue], "it waits on the shared issue");
  const words = JSON.stringify([i.waiting, i.history.at(-1)]);
  for (const n of names)
    assert.ok(words.includes(n), `the hold names ${n}: ${words}`);
  assert.ok(
    words.includes(p.mainSha().slice(0, 7)),
    `the hold names main's commit ${p.mainSha().slice(0, 7)}: ${words}`,
  );
}

// The `failing:` list of a refusal (the branch's own tests), and what follows the line saying
// which tests also fail on main.
const section = (text, head) => {
  const at = text.search(head);
  if (at < 0) return null;
  const rest = text.slice(at).split("\n").slice(1);
  const end = rest.findIndex((l) => !l.trim());
  return (end < 0 ? rest : rest.slice(0, end)).join("\n");
};

test(
  "1. a test failing on the branch and on main holds built as the factory's, naming it and main's commit, and files a factory-fix issue",
  { skip },
  () => {
    const p = project({ mainFails: [ALPHA] });
    const work = p.item("i1");
    const r = p.factory(work, "event", "i1", "built");
    assertHeldOnMain(p, "i1", { names: [ALPHA], station: "build" });
    assert.match(r.out, /main/, "the session is told the failure is main's");
    const made = p.created();
    assert.equal(made.length, 1, "one factory-fix issue is filed");
    assert.ok(
      made[0].includes("factory-fix"),
      `the issue is labelled factory-fix: ${JSON.stringify(made[0])}`,
    );
    assert.ok(p.ran().includes("main-1"), "the check ran on main");
    // The fix lands on main and its issue closes; the item is retried, merges main and goes on.
    p.advanceMain({ label: "main-2", fails: [] });
    p.closeIssue(901);
    const resolved = p.factory(
      p.base,
      "event",
      "i1",
      "resolve",
      "--detail",
      "the factory fix it waited on is in",
    );
    assert.equal(resolved.status, 0, resolved.out);
    p.mergeMain(work);
    const again = p.factory(work, "event", "i1", "built");
    assert.equal(again.status, 0, again.out);
    assert.equal(p.state("i1").station, "verify", "built goes on to verify");
    assert.ok(!p.state("i1").waiting);
  },
);

test(
  "2. the same failure on main holds fixed from ci-fix the same way",
  { skip },
  () => {
    const p = project({ mainFails: [ALPHA] });
    const work = p.item("i2", { station: "ci-fix" });
    p.factory(work, "event", "i2", "fixed");
    assertHeldOnMain(p, "i2", { names: [ALPHA], station: "ci-fix" });
    assert.equal(p.created().length, 1, "one factory-fix issue is filed");
  },
);

test(
  "3. a second item hitting the same check failing on main waits on the open issue already filed, and files none",
  { skip },
  () => {
    const p = project({ mainFails: [ALPHA] });
    const first = p.item("i31");
    p.factory(first, "event", "i31", "built");
    assertHeldOnMain(p, "i31", { names: [ALPHA], station: "build" });
    assert.equal(p.created().length, 1);
    // main moves on, still failing the same test; the issue is still open.
    p.advanceMain({ label: "main-2", fails: [ALPHA] });
    const second = p.item("i32");
    p.factory(second, "event", "i32", "built");
    assert.ok(p.ran().includes("main-2"), "main's new commit was checked");
    assertHeldOnMain(p, "i32", { names: [ALPHA], station: "build" });
    assert.equal(p.created().length, 1, "no second issue is filed");
  },
);

test(
  "4. a test failing only on the branch refuses built as today, naming it, and the item is not held",
  { skip },
  () => {
    const p = project({ mainFails: [] });
    const work = p.item("i4", { branchFails: [BETA] });
    const before = p.state("i4");
    const r = p.factory(work, "event", "i4", "built");
    assert.notEqual(r.status, 0, "built is refused");
    assert.match(r.stderr, /built needs the project's checks to pass/);
    assert.ok(r.stderr.includes(BETA), "the refusal names the failing test");
    assert.ok(p.ran().includes("main-1"), "the check ran on main, and passed");
    assert.deepEqual(p.state("i4"), before, "nothing is saved");
    assert.ok(!p.state("i4").waiting, "the item is not held");
    assert.equal(p.created().length, 0, "no issue is filed");
  },
);

test(
  "5. with one test failing on both and one only on the branch, built is refused, telling the branch's apart from main's",
  { skip },
  () => {
    const p = project({ mainFails: [ALPHA] });
    const work = p.item("i5", { branchFails: [BETA] });
    const r = p.factory(work, "event", "i5", "built");
    assert.notEqual(r.status, 0, "built is refused");
    assert.ok(!p.state("i5").waiting, "the item is not held");
    assert.equal(p.state("i5").station, "build");
    const own = section(r.stderr, /^failing:$/m);
    assert.ok(own, `the refusal lists the branch's failing tests: ${r.stderr}`);
    assert.ok(own.includes(BETA), `the branch's own list names ${BETA}`);
    assert.ok(!own.includes(ALPHA), `${ALPHA} is not in the branch's own list`);
    const onMain = section(r.stderr, /^also failing on main at [0-9a-f]{7,}/m);
    assert.ok(onMain, `the refusal says what also fails on main: ${r.stderr}`);
    assert.ok(onMain.includes(ALPHA), `it names ${ALPHA} as main's too`);
    assert.ok(
      r.stderr.includes(p.mainSha().slice(0, 7)),
      "it names main's commit",
    );
  },
);

test(
  "6. a result already recorded for this main commit and check is used: main is not run again",
  { skip },
  () => {
    const p = project({ mainFails: [ALPHA] });
    const first = p.item("i61");
    const second = p.item("i62");
    p.factory(first, "event", "i61", "built");
    assertHeldOnMain(p, "i61", { names: [ALPHA], station: "build" });
    assert.equal(p.ran().filter((l) => l === "main-1").length, 1);
    p.factory(second, "event", "i62", "built");
    assertHeldOnMain(p, "i62", { names: [ALPHA], station: "build" });
    assert.equal(
      p.ran().filter((l) => l === "main-1").length,
      1,
      "the check ran on main once",
    );
    assert.ok(p.ran().includes("branch-i62"), "the second branch was checked");
    assert.equal(p.created().length, 1, "one issue serves both");
  },
);

test(
  "7. a check naming no tests that also exits non-zero on main holds the item, naming the command",
  { skip },
  () => {
    const p = project({
      mainFails: [ALPHA],
      checks: [{ run: "sh typecheck.sh" }],
    });
    const work = p.item("i7");
    p.factory(work, "event", "i7", "built");
    assertHeldOnMain(p, "i7", { names: ["sh typecheck.sh"], station: "build" });
    assert.equal(p.created().length, 1, "one factory-fix issue is filed");
  },
);

test(
  "8. when main can't be set up, the failure is refused as today and says main couldn't be checked",
  { skip },
  () => {
    const p = project({ mainFails: [ALPHA], install: "exit 9" });
    const work = p.item("i8");
    const r = p.factory(work, "event", "i8", "built");
    assert.notEqual(r.status, 0, "built is refused");
    assert.match(r.stderr, /built needs the project's checks to pass/);
    assert.ok(r.stderr.includes(ALPHA), "the refusal names the failing test");
    assert.match(r.stderr, /main could(?:n't| not) be checked/i);
    assert.ok(!p.state("i8").waiting, "the item is not held");
    assert.equal(p.created().length, 0, "no issue is filed");
  },
);

test(
  "9. once the shared issue is closed, the retried item's fixed checks main again at its new commit",
  { skip },
  () => {
    const p = project({ mainFails: [ALPHA] });
    const work = p.item("i9", { station: "ci-fix" });
    p.factory(work, "event", "i9", "fixed");
    assertHeldOnMain(p, "i9", { names: [ALPHA], station: "ci-fix" });
    // The fix lands on main and its issue closes; the item is retried.
    p.advanceMain({ label: "main-2", fails: [] });
    p.closeIssue(901);
    const resolved = p.factory(
      p.base,
      "event",
      "i9",
      "resolve",
      "--detail",
      "the factory fix it waited on is in",
    );
    assert.equal(resolved.status, 0, resolved.out);
    assert.ok(!p.state("i9").waiting, "the retried item is no longer held");
    const r = p.factory(work, "event", "i9", "fixed");
    assert.ok(p.ran().includes("main-2"), "main was checked at its new commit");
    // main passes now, so the branch's failure is its own: refused, not held.
    assert.notEqual(r.status, 0, "fixed is refused");
    assert.ok(r.stderr.includes(ALPHA), "the refusal names the failing test");
    assert.ok(!p.state("i9").waiting, "the item is not held again");
    assert.equal(p.state("i9").station, "ci-fix");
    // With main merged in, fixed goes on to verify.
    p.mergeMain(work);
    const merged = p.factory(work, "event", "i9", "fixed");
    assert.equal(merged.status, 0, merged.out);
    assert.equal(p.state("i9").station, "verify", "fixed goes on to verify");
  },
);

test(
  "10. when every check passes on the branch, built is accepted and nothing runs on main",
  { skip },
  () => {
    const p = project({ mainFails: [] });
    const work = p.item("i10");
    const r = p.factory(work, "event", "i10", "built");
    assert.equal(r.status, 0, r.out);
    assert.equal(p.state("i10").station, "verify");
    assert.ok(p.ran().includes("branch-i10"), "the branch was checked");
    assert.deepEqual(
      p.ran().filter((l) => l.startsWith("main-")),
      [],
      "nothing ran on main",
    );
    assert.equal(p.created().length, 0);
  },
);
