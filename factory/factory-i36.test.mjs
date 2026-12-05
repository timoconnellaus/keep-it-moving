// Factory item i36 (issue #36): hold an item when another open PR deletes or moves a file it
// changes. Each test drives the real `factory` command against a throwaway project: a main
// repository, the item's workspace cloned from it (so origin/main is there) with a commit that
// changes some files, and a stand-in `gh` on PATH that lists the open PRs and, per PR, its files
// as GitHub's REST API gives them (`status`: removed, renamed with `previous_filename`, modified).
// `gh pr list --json files` gives no change type, as the real gh's doesn't.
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
import { dirname, join } from "node:path";
import { test } from "node:test";
import { decisionOptions, newItem } from "./machine.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const ID = "c36";
const OWN_PR = 5;

// A pull request as the stand-in serves it: `files` as the REST API's per-PR file list.
const pr = (number, files, branch = `feature/${number}`) => ({
  number,
  branch,
  files,
});
const removed = (filename, deletions = 40) => ({
  filename,
  status: "removed",
  additions: 0,
  deletions,
  changes: deletions,
});
const renamed = (previous_filename, filename) => ({
  filename,
  previous_filename,
  status: "renamed",
  additions: 0,
  deletions: 0,
  changes: 0,
});
const modified = (filename, additions = 2, deletions = 1) => ({
  filename,
  status: "modified",
  additions,
  deletions,
  changes: additions + deletions,
});
const added = (filename) => ({
  filename,
  status: "added",
  additions: 10,
  deletions: 0,
  changes: 10,
});

// The stand-in gh: `pr list` gives the open PRs (number, title, head branch, base, and files as
// `gh pr list --json files` does: path, additions, deletions, never a change type);
// `api .../pulls/<n>/files` gives one PR's files with their status. Every call is logged.
const GH = `#!${process.execPath}
const { readFileSync, appendFileSync } = require("node:fs");
const args = process.argv.slice(2);
appendFileSync(process.env.GH_LOG, JSON.stringify(args) + "\\n");
if (process.env.GH_FAIL) {
  process.stderr.write("gh: could not reach api.github.com\\n");
  process.exit(1);
}
const prs = JSON.parse(readFileSync(process.env.GH_PRS, "utf8"));
const asList = (p) => ({
  number: p.number,
  title: "PR " + p.number,
  headRefName: p.branch,
  baseRefName: "main",
  state: "OPEN",
  url: "https://github.com/me/thirtysix/pull/" + p.number,
  files: p.files.map((f) => ({ path: f.filename, additions: f.additions, deletions: f.deletions })),
});
if (args[0] === "pr" && args[1] === "list") {
  process.stdout.write(JSON.stringify(prs.map(asList)));
  process.exit(0);
}
if (args[0] === "api") {
  const m = args.map((a) => /pulls\\/(\\d+)\\/files/.exec(a)).find(Boolean);
  if (m) {
    const p = prs.find((x) => x.number === Number(m[1]));
    if (!p) { process.stderr.write("HTTP 404\\n"); process.exit(1); }
    process.stdout.write(JSON.stringify(p.files));
    process.exit(0);
  }
}
if (args[0] === "pr" && args[1] === "view") {
  const n = Number(args[2]);
  const p = prs.find((x) => x.number === n);
  if (!p) { process.stderr.write("no pull request " + n + "\\n"); process.exit(1); }
  process.stdout.write(JSON.stringify(asList(p)));
  process.exit(0);
}
process.stdout.write("[]");
`;

const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), "factory-i36-")));

// main has these files; the item's branch changes `changes` (edits each) on top of it.
const MAIN_FILES = [
  "engine/run.mjs",
  "engine/args.mjs",
  "engine/old-name.mjs",
  "engine/shared.mjs",
  "engine/elsewhere.mjs",
  "docs/notes.md",
];

function setup({
  prs = [],
  station = "build",
  changes = ["engine/run.mjs", "engine/args.mjs"],
  ghFail = false,
  extra = {},
} = {}) {
  const base = tmp();
  const root = join(base, "repo");
  const hidden = join(base, "hidden");
  mkdirSync(join(root, ".factory", "roles"), { recursive: true });
  mkdirSync(hidden, { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "thirtysix",
  repo: "me/thirtysix",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(hidden)} },
};
`,
  );
  for (const r of ["contract", "builder", "verifier"])
    writeFileSync(join(root, ".factory", "roles", `${r}.md`), `# ${r}\n`);
  for (const f of MAIN_FILES) {
    mkdirSync(join(root, dirname(f)), { recursive: true });
    writeFileSync(join(root, f), `// ${f} on main\n`);
  }
  const git = (cwd, ...a) =>
    execFileSync("git", ["-c", "user.email=f@x", "-c", "user.name=f", ...a], {
      cwd,
      stdio: "pipe",
      encoding: "utf8",
    });
  git(root, "init", "-q", "-b", "main");
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "start");

  // The item's workspace: a clone of main, on its branch, with one commit changing `changes`.
  const worktree = join(base, "workspace");
  git(base, "clone", "-q", root, worktree);
  git(worktree, "checkout", "-q", "-b", `factory/${ID}`);
  for (const f of changes)
    writeFileSync(join(worktree, f), `// ${f}, changed by the item\n`);
  git(worktree, "commit", "-q", "-am", "the build");
  const head = git(worktree, "rev-parse", "HEAD").trim();

  const item = {
    ...newItem({
      id: ID,
      kind: "factory",
      title: "Make the engine faster",
      source: { issue: 36 },
    }),
    station,
    branch: `factory/${ID}`,
    worktree,
    ...extra,
  };
  mkdirSync(join(base, "state"), { recursive: true });
  const stateFile = join(base, "state", "state.json");
  writeFileSync(
    stateFile,
    JSON.stringify({
      version: 1,
      items: { [ID]: item },
      ranking: [],
      line: "running",
      parallel: 1,
    }),
  );

  const bin = join(base, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "gh"), GH);
  chmodSync(join(bin, "gh"), 0o755);
  const prsFile = join(base, "prs.json");
  writeFileSync(prsFile, JSON.stringify(prs));
  const ghLog = join(base, "gh.log");
  writeFileSync(ghLog, "");

  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("FACTORY_")) delete env[k];
  delete env.GH_FAIL;
  Object.assign(env, {
    PATH: `${bin}:${env.PATH}`,
    GH_PRS: prsFile,
    GH_LOG: ghLog,
    FACTORY_ENGINE_HOME: join(base, "engine"),
    FACTORY_NO_RETRO: "1",
    ...(ghFail ? { GH_FAIL: "1" } : {}),
  });
  const factory = (cwd, ...args) =>
    spawnSync(
      process.execPath,
      [FACTORY, ...args, "--no-launch", "--project", root],
      { cwd, env, encoding: "utf8", maxBuffer: 1 << 28 },
    );
  const launchPrompt = () => {
    const r = spawnSync(
      process.execPath,
      [FACTORY, "launch", ID, "--dry-run", "--project", root],
      { cwd: base, env, encoding: "utf8", maxBuffer: 1 << 28 },
    );
    assert.equal(r.status, 0, r.stderr);
    const l = JSON.parse(r.stdout);
    return l.args[l.args.indexOf("--prompt") + 1];
  };
  const state = () => JSON.parse(readFileSync(stateFile, "utf8")).items[ID];
  const ghCalls = () =>
    readFileSync(ghLog, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  return { base, root, worktree, head, factory, state, launchPrompt, ghCalls };
}

const built = (p) =>
  p.factory(p.worktree, "event", ID, "built", "--pr", String(OWN_PR));

// The own PR, as GitHub lists it: the item's branch, its own files.
const own = (...files) => pr(OWN_PR, files, `factory/${ID}`);

test("given an open PR that deletes a file the item changes, when the builder sends built, then the item is held for the owner at verify, naming the PR and the file, and no verifier starts", () => {
  const p = setup({
    prs: [
      own(modified("engine/run.mjs"), modified("engine/args.mjs")),
      pr(713, [removed("engine/run.mjs", 1755), added("lib/run.mjs")]),
    ],
  });
  const r = built(p);
  assert.equal(r.status, 0, r.stderr);
  const i = p.state();
  assert.equal(i.station, "verify");
  assert.ok(i.waiting, "the item is held");
  assert.equal(i.waiting.class, "product");
  assert.match(i.waiting.reason, /#713/);
  assert.match(i.waiting.reason, /\bdeletes\b/);
  assert.match(i.waiting.reason, /engine\/run\.mjs/);
  assert.match(
    i.waiting.reason,
    /wait for it, rebase onto its branch, or drop/,
  );
  // Held, so nothing launched; the built event and its commit are still kept.
  assert.doesNotMatch(r.stdout, /launched verifier/);
  assert.equal(i.pr, OWN_PR);
  assert.ok(
    i.history.some((h) => h.event === "built" && h.detail === p.head),
    "the built event is in the history with its commit",
  );
  // The owner gets a gate: carry on, send back, or drop.
  const ids = decisionOptions(i).map((o) => o.id);
  assert.ok(ids.includes("drop"), ids.join(","));
  assert.ok(ids.includes("retry"), ids.join(","));
});

test("given an open PR that deletes several files, two of which the item changes, then the hold names both", () => {
  const p = setup({
    prs: [
      pr(713, [
        removed("engine/run.mjs"),
        removed("engine/args.mjs"),
        removed("engine/elsewhere.mjs"),
      ]),
    ],
  });
  const r = built(p);
  assert.equal(r.status, 0, r.stderr);
  const i = p.state();
  assert.ok(i.waiting, "the item is held");
  assert.match(i.waiting.reason, /#713/);
  assert.match(i.waiting.reason, /engine\/run\.mjs/);
  assert.match(i.waiting.reason, /engine\/args\.mjs/);
});

test("given an open PR that moves a file the item changes, when the builder sends built, then the item is held, naming the PR, the file and that it moves it", () => {
  const p = setup({
    changes: ["engine/old-name.mjs"],
    prs: [pr(88, [renamed("engine/old-name.mjs", "engine/new-name.mjs")])],
  });
  const r = built(p);
  assert.equal(r.status, 0, r.stderr);
  const i = p.state();
  assert.equal(i.station, "verify");
  assert.ok(i.waiting, "the item is held");
  assert.equal(i.waiting.class, "product");
  assert.match(i.waiting.reason, /#88/);
  assert.match(i.waiting.reason, /\b(moves|renames)\b/);
  assert.match(i.waiting.reason, /engine\/old-name\.mjs/);
  assert.match(
    i.waiting.reason,
    /wait for it, rebase onto its branch, or drop/,
  );
});

test("given an open PR that only edits a file the item changes (even one that only removes lines), when the builder sends built, then the item goes to verify unheld and the verifier's prompt names that PR and file", () => {
  const p = setup({
    changes: ["engine/shared.mjs"],
    prs: [pr(21, [modified("engine/shared.mjs", 0, 30)])],
  });
  const r = built(p);
  assert.equal(r.status, 0, r.stderr);
  const i = p.state();
  assert.equal(i.station, "verify");
  assert.equal(i.waiting ?? null, null, JSON.stringify(i.waiting));
  const line = p
    .launchPrompt()
    .split("\n")
    .find((l) => l.includes("#21") && l.includes("engine/shared.mjs"));
  assert.ok(
    line,
    "one line of the verifier's prompt names PR #21 and the shared file",
  );
});

test("given open PRs that touch only files the item doesn't change, when the builder sends built, then it goes to verify unheld, and the verifier's prompt names none of them", () => {
  const p = setup({
    prs: [
      pr(40, [removed("engine/elsewhere.mjs")]),
      pr(41, [modified("docs/notes.md")]),
    ],
  });
  const r = built(p);
  assert.equal(r.status, 0, r.stderr);
  const i = p.state();
  assert.equal(i.station, "verify");
  assert.equal(i.waiting ?? null, null, JSON.stringify(i.waiting));
  // The check ran: it asked GitHub for the open PRs.
  assert.ok(
    p.ghCalls().some((a) => a[0] === "pr" && a[1] === "list"),
    "gh pr list was called",
  );
  const prompt = p.launchPrompt();
  assert.ok(
    !/#40\b/.test(prompt) && !/#41\b/.test(prompt),
    "no line about PR #40 or #41",
  );
});

test("given no other open PR, when the builder sends built, then it goes to verify unheld", () => {
  const p = setup({ prs: [own(modified("engine/run.mjs"))] });
  const r = built(p);
  assert.equal(r.status, 0, r.stderr);
  const i = p.state();
  assert.equal(i.station, "verify");
  assert.equal(i.waiting ?? null, null, JSON.stringify(i.waiting));
  assert.ok(
    p.ghCalls().some((a) => a[0] === "pr" && a[1] === "list"),
    "gh pr list was called",
  );
});

test("given the item's own open PR lists a file as deleted, then the item is not held by its own PR", () => {
  const p = setup({
    prs: [own(removed("engine/run.mjs"), modified("engine/args.mjs"))],
  });
  const r = built(p);
  assert.equal(r.status, 0, r.stderr);
  const i = p.state();
  assert.equal(i.station, "verify");
  assert.equal(i.waiting ?? null, null, JSON.stringify(i.waiting));
  assert.ok(
    p.ghCalls().some((a) => a[0] === "pr" && a[1] === "list"),
    "gh pr list was called",
  );
});

test("given GitHub can't be reached, when the builder sends built, then built is still accepted, the item goes to verify unheld, and the output says the open PRs couldn't be checked", () => {
  const p = setup({
    ghFail: true,
    prs: [pr(713, [removed("engine/run.mjs")])],
  });
  const r = built(p);
  assert.equal(r.status, 0, r.stderr);
  const i = p.state();
  assert.equal(i.station, "verify");
  assert.equal(i.waiting ?? null, null, JSON.stringify(i.waiting));
  // It says so, rather than passing in silence.
  assert.match(r.stdout + r.stderr, /couldn't check the open PRs/);
});

test("given an open PR that deletes a file the item changes, when the CI fixer sends fixed with a new commit, then the item is held at verify the same way", () => {
  const p = setup({
    station: "ci-fix",
    extra: {
      pr: OWN_PR,
      verdict: {
        sha: "0000000000000000000000000000000000000000",
        model: "opus",
        at: "2026-12-05T00:00:00.000Z",
      },
    },
    prs: [pr(713, [removed("engine/args.mjs")])],
  });
  const r = p.factory(p.worktree, "event", ID, "fixed");
  assert.equal(r.status, 0, r.stderr);
  const i = p.state();
  assert.equal(i.station, "verify");
  assert.ok(i.waiting, "the item is held");
  assert.equal(i.waiting.class, "product");
  assert.match(i.waiting.reason, /#713/);
  assert.match(i.waiting.reason, /engine\/args\.mjs/);
  assert.doesNotMatch(r.stdout, /launched verifier/);
});

test("the replay of i710: #713 deletes the engine's files and adds others; the item changed two of them, so built holds it before any verify", () => {
  const p = setup({
    changes: ["engine/run.mjs", "engine/args.mjs"],
    prs: [
      pr(713, [
        modified(".factory/config.mjs", 75, 0),
        removed("engine/args.mjs", 31),
        removed("engine/run.mjs", 1755),
        removed("engine/elsewhere.mjs", 46),
      ]),
      pr(717, [modified("docs/notes.md")]),
    ],
  });
  const r = built(p);
  assert.equal(r.status, 0, r.stderr);
  const i = p.state();
  assert.ok(i.waiting, "the item is held");
  assert.match(i.waiting.reason, /#713/);
});
