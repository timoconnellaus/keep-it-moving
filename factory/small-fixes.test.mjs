// Six small engine fixes, through the `factory` command against a throwaway project (a main
// repository, the item's workspace cloned from it, and a stand-in `gh` that serves the item's PR):
// - #101: built/fixed refused unless the PR's body ends with the item's Factory-Item trailer;
// - #110: built/fixed refused unless the PR's head is the workspace's HEAD;
// - #112: a conflict after a fix that merged main starts the conflict count again;
// - #123: the scenarios are formatted when the contract stores them, and a format that fails at
//   adoption holds the item with nothing committed.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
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
import { compoundCall } from "./guard.mjs";
import { apply, LIMITS, newItem } from "./machine.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const ID = "c1";
const PR = 7;

// The stand-in gh: `pr view` gives the PR's body and head from $GH_PR (a file), or fails when
// $GH_FAIL is set; `pr list` (the open-PR check) gives none.
const GH = `#!${process.execPath}
const { readFileSync } = require("node:fs");
const args = process.argv.slice(2);
if (process.env.GH_FAIL) {
  process.stderr.write("gh: could not reach api.github.com\\n");
  process.exit(1);
}
if (args[0] === "pr" && args[1] === "view") {
  process.stdout.write(readFileSync(process.env.GH_PR, "utf8"));
  process.exit(0);
}
process.stdout.write("[]");
`;

// A formatter that sorts each file's import lines to the top, in order, and fails on a file
// holding FAIL (as a lint error the fixer can't fix would).
const FORMAT = `const { readFileSync, writeFileSync } = require("node:fs");
for (const f of process.argv.slice(2)) {
  const text = readFileSync(f, "utf8");
  if (text.includes("FAIL")) {
    console.error(f + " 1: something the formatter can't fix");
    process.exit(1);
  }
  const lines = text.split("\\n").filter(Boolean);
  const imports = lines.filter((l) => l.startsWith("import")).sort();
  const rest = lines.filter((l) => !l.startsWith("import"));
  writeFileSync(f, [...imports, ...rest].join("\\n") + "\\n");
}
`;

const UNSORTED = `import { b } from "./b.mjs";\nimport { a } from "./a.mjs";\ntest(a, b);\n`;
const SORTED = `import { a } from "./a.mjs";\nimport { b } from "./b.mjs";\ntest(a, b);\n`;
const TARGET = `tests/factory-${ID}.test.mjs`;

function setup({ station = "build", extra = {}, format = true } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "small-fixes-")));
  const root = join(base, "repo");
  const hidden = join(base, "hidden");
  mkdirSync(join(root, ".factory"), { recursive: true });
  mkdirSync(hidden, { recursive: true });
  writeFileSync(join(base, "fmt.cjs"), FORMAT);
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "smallfixes",
  repo: "me/smallfixes",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(hidden)} },
  ${format ? `commands: { format: ${JSON.stringify(`node ${join(base, "fmt.cjs")}`)} },` : ""}
};
`,
  );
  const git = (cwd, ...a) =>
    execFileSync("git", ["-c", "user.email=f@x", "-c", "user.name=f", ...a], {
      cwd,
      stdio: "pipe",
      encoding: "utf8",
    }).trim();
  writeFileSync(join(root, "app.mjs"), "export const app = 1;\n");
  git(root, "init", "-q", "-b", "main");
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "start");
  const worktree = join(base, "workspace");
  git(base, "clone", "-q", root, worktree);
  git(worktree, "checkout", "-q", "-b", `factory/${ID}`);
  writeFileSync(join(worktree, "app.mjs"), "export const app = 2;\n");
  git(worktree, "commit", "-q", "-am", "the build");

  const item = {
    ...newItem({
      id: ID,
      kind: "factory",
      title: "Fixes",
      source: { issue: 1 },
    }),
    station,
    branch: `factory/${ID}`,
    worktree,
    ...extra,
  };
  mkdirSync(join(base, "state"), { recursive: true });
  const stateFile = join(base, "state", "state.json");
  const putItem = (it) =>
    writeFileSync(
      stateFile,
      JSON.stringify({
        version: 1,
        items: { [ID]: it },
        ranking: [],
        line: "running",
        parallel: 1,
      }),
    );
  putItem(item);

  const bin = join(base, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "gh"), GH);
  chmodSync(join(bin, "gh"), 0o755);
  const prFile = join(base, "pr.json");
  const head = () => git(worktree, "rev-parse", "HEAD");
  // The PR as GitHub has it: its body and head (the workspace's HEAD unless given).
  const pr = ({
    body = `What changed.\n\nCloses #1\n\nFactory-Item: ${ID}\n`,
    sha,
  } = {}) =>
    writeFileSync(prFile, JSON.stringify({ body, headRefOid: sha ?? head() }));
  pr();

  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("FACTORY_")) delete env[k];
  delete env.GH_FAIL;
  env.PATH = `${bin}:${env.PATH}`;
  env.GH_PR = prFile;
  env.FACTORY_ENGINE_HOME = join(base, "engine");
  env.FACTORY_NO_RETRO = "1";
  env.FACTORY_NO_PROOF = "1";
  env.FACTORY_PR_RETRY_MS = "10";
  const factory = (cwd, args, more = {}) =>
    spawnSync(
      process.execPath,
      [FACTORY, ...args, "--no-launch", "--project", root],
      { cwd, env: { ...env, ...more }, encoding: "utf8" },
    );
  const state = () => JSON.parse(readFileSync(stateFile, "utf8")).items[ID];

  // The item's stored scenarios: one file, to TARGET.
  const scenarios = join(hidden, "scenarios", ID);
  const store = (text) => {
    mkdirSync(scenarios, { recursive: true });
    writeFileSync(
      join(scenarios, "manifest.json"),
      JSON.stringify({
        files: [{ from: "a.test.mjs", to: TARGET }],
        commands: ["node --test"],
      }),
    );
    writeFileSync(join(scenarios, "a.test.mjs"), text);
    writeFileSync(join(scenarios, "interface.md"), "The app's value.\n");
  };
  const stored = () => readFileSync(join(scenarios, "a.test.mjs"), "utf8");
  return {
    base,
    root,
    worktree,
    git,
    head,
    pr,
    factory,
    state,
    putItem,
    store,
    stored,
  };
}

// --- #101: the PR's body ends with the item's trailer ---

test("#101: built is refused when the PR's body ends with another item's trailer, quoting it", () => {
  const p = setup();
  p.pr({ body: "Stage 39 step 8: invoicing.\n\nFactory-Item: s39-8\n" });
  const r = p.factory(p.worktree, ["event", ID, "built", "--pr", String(PR)]);
  assert.equal(r.status, 1, r.stdout);
  assert.match(
    r.stderr,
    /refused: PR #7's body ends `Factory-Item: s39-8`, not `Factory-Item: c1`/,
  );
  assert.match(r.stderr, /gh pr edit 7 --body-file <file>/);
  assert.match(r.stderr, /read it back/);
  assert.equal(p.state().station, "build");
  assert.ok(!p.state().pr);
});

test("#101: built is refused when the PR's body has no trailer", () => {
  const p = setup();
  p.pr({ body: "What changed, and nothing after it.\n" });
  const r = p.factory(p.worktree, ["event", ID, "built", "--pr", String(PR)]);
  assert.equal(r.status, 1, r.stdout);
  assert.match(
    r.stderr,
    /refused: PR #7's body has no `Factory-Item: c1` trailer as its last line/,
  );
  assert.equal(p.state().station, "build");
});

test("#101 #110: built is accepted when the body ends with the item's trailer and the PR's head is HEAD", () => {
  const p = setup();
  const r = p.factory(p.worktree, ["event", ID, "built", "--pr", String(PR)]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(p.state().station, "verify");
  assert.equal(p.state().pr, PR);
});

test("#101: fixed is refused the same way, with the item's PR", () => {
  const p = setup({ station: "ci-fix", extra: { pr: PR, ciFixes: 1 } });
  p.pr({ body: "Fixed.\n\nFactory-Item: c9\n" });
  const r = p.factory(p.worktree, ["event", ID, "fixed"]);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /ends `Factory-Item: c9`, not `Factory-Item: c1`/);
  assert.match(r.stderr, /then send fixed again/);
  assert.equal(p.state().station, "ci-fix");
});

test("#101: the guard's refusal of a compound call says nothing in it ran", () => {
  assert.match(
    compoundCall(
      "cat > /tmp/pr.md <<'EOF' && gh pr create --body-file /tmp/pr.md",
    ),
    /Nothing in this command ran, including any file it would have written\./,
  );
});

// --- #110: the PR's head is the workspace's HEAD ---

test("#110: built is refused when the PR's head is behind HEAD, naming both commits", () => {
  const p = setup();
  const behind = p.git(p.worktree, "rev-parse", "HEAD~1");
  p.pr({ sha: behind });
  const r = p.factory(p.worktree, ["event", ID, "built", "--pr", String(PR)]);
  assert.equal(r.status, 1, r.stdout);
  assert.match(
    r.stderr,
    new RegExp(
      `refused: PR #7's head is ${behind.slice(0, 12)}, not ${p.head().slice(0, 12)}`,
    ),
  );
  assert.match(
    r.stderr,
    /push the branch \(with github\.com in the command's allowed domains\)/,
  );
  assert.equal(p.state().station, "build");
});

test("#101 #110: when gh can't read the PR, built isn't refused for it", () => {
  const p = setup();
  const r = p.factory(p.worktree, ["event", ID, "built", "--pr", String(PR)], {
    GH_FAIL: "1",
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /couldn't read PR #7/);
  assert.equal(p.state().station, "verify");
});

// --- #112: conflicts count only while no merge of main has resolved them ---

const atCi = () => ({
  ...newItem({ id: "m1", kind: "factory", title: "t", source: { issue: 1 } }),
  station: "ci",
  pr: 3,
  verdict: { sha: "aaa", model: "m", at: "now" },
});
// A conflict, then a fix (merging main or not), verified and back at CI.
const round = (item, n, mergedMain) => {
  const conflicted = apply(item, { type: "conflict", sha: `a${n}a${n}a${n}a` });
  assert.equal(conflicted.station, "ci-fix");
  assert.equal(conflicted.conflictSha, `a${n}a${n}a${n}a`);
  const fixed = apply(conflicted, {
    type: "fixed",
    sha: `f${n}f${n}f${n}f`,
    mergedMain,
  });
  return apply(fixed, { type: "verify-pass", sha: `f${n}f${n}f${n}f` });
};

test("#112: given a fixer that merged main cleanly after each of 3 conflicts, a 4th conflict goes to ci-fix again, not a hold", () => {
  let item = atCi();
  for (let n = 1; n <= LIMITS.conflicts; n++) item = round(item, n, true);
  assert.equal(item.conflicts, 0);
  const fourth = apply(item, { type: "conflict", sha: "a4a4a4a" });
  assert.equal(fourth.station, "ci-fix");
  assert.equal(fourth.waiting, null);
  assert.equal(fourth.conflicts, 1);
});

test("#112: conflicts that no merge of main resolved still hold the item after 3", () => {
  let item = atCi();
  for (let n = 1; n <= LIMITS.conflicts; n++) item = round(item, n, false);
  const fourth = apply(item, { type: "conflict", sha: "a4a4a4a" });
  assert.match(
    fourth.waiting.reason,
    /stuck: the PR conflicted with main 3 times/,
  );
});

test("#112: fixed after a conflict records whether the branch merged main since the conflict's head", () => {
  for (const merge of [true, false]) {
    const p = setup({ station: "ci-fix", extra: { pr: PR, conflicts: 3 } });
    const conflictSha = p.head();
    p.putItem({ ...p.state(), conflictSha });
    // main moves on; the fixer merges it (or only commits).
    writeFileSync(join(p.root, "other.mjs"), "export const other = 1;\n");
    p.git(p.root, "add", ".");
    p.git(p.root, "commit", "-q", "-m", "main moves");
    p.git(p.worktree, "fetch", "-q", "origin");
    if (merge)
      p.git(
        p.worktree,
        "-c",
        "user.email=f@x",
        "-c",
        "user.name=f",
        "merge",
        "-q",
        "--no-edit",
        "origin/main",
      );
    else {
      writeFileSync(join(p.worktree, "app.mjs"), "export const app = 3;\n");
      p.git(
        p.worktree,
        "-c",
        "user.email=f@x",
        "-c",
        "user.name=f",
        "commit",
        "-q",
        "-am",
        "a fix",
      );
    }
    p.pr();
    const r = p.factory(p.worktree, ["event", ID, "fixed"]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(p.state().station, "verify");
    assert.equal(p.state().conflicts, merge ? 0 : 3, `merge: ${merge}`);
  }
});

// --- #123: the scenarios are formatted when stored; a failing format at adoption holds ---

test("#123: given stored scenarios with unsorted imports, when the contract stores them (contract-ok), then the stored files are formatted", () => {
  const p = setup({ station: "contract" });
  p.store(UNSORTED);
  const r = p.factory(p.root, ["event", ID, "contract-ok"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(p.stored(), SORTED);
  assert.equal(p.state().station, "build");
  // Formatted in the workspace, which is left as it was.
  assert.equal(existsSync(join(p.worktree, TARGET)), false);
  assert.equal(p.git(p.worktree, "status", "--porcelain"), "");
});

test("#123: contract-ok is refused with the format's output when it fails on the stored scenarios", () => {
  const p = setup({ station: "contract" });
  p.store(`${UNSORTED}// FAIL\n`);
  const r = p.factory(p.root, ["event", ID, "contract-ok"]);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /the format step failed on the scenario files/);
  assert.match(r.stderr, /something the formatter can't fix/);
  assert.equal(p.stored(), `${UNSORTED}// FAIL\n`);
  assert.equal(p.state().station, "contract");
  assert.equal(p.git(p.worktree, "status", "--porcelain"), "");
});

test("#123: given a workspace where the format command fails, when adopt runs, then the item is held 'the format step failed: <its output>' and nothing is committed", () => {
  const p = setup({ station: "verify" });
  const head = p.head();
  p.putItem({
    ...p.state(),
    pr: PR,
    scenarioRun: { sha: head, passed: true, by: "engine" },
  });
  p.store(`${UNSORTED}// FAIL\n`);
  const r = p.factory(p.root, ["event", ID, "verify-pass", "--sha", head]);
  assert.equal(r.status, 0, r.stderr);
  const item = p.state();
  assert.equal(item.station, "verify");
  assert.match(
    item.waiting.reason,
    /the format step failed: .*something the formatter can't fix/,
  );
  assert.equal(item.waiting.class, "factory");
  assert.equal(p.head(), head);
  assert.equal(p.git(p.worktree, "status", "--porcelain"), "");
});
