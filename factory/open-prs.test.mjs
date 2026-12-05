// Issue #36: an item is held when another open PR deletes or moves a file it changes, and its
// verifier is told of open PRs that only edit them. The pure check, then through `factory event
// built` with a stand-in gh and a real git workspace.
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
import {
  openPrOverlaps,
  overlapLines,
  overlapReason,
  parsePages,
} from "./open-prs.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const MINE = ["engine/shared.mjs", "engine/old.mjs", "README.md"];

test("a PR deleting one of the item's files is a hold, naming it", () => {
  const r = openPrOverlaps(MINE, [
    {
      number: 21,
      files: [
        { filename: "engine/shared.mjs", status: "removed" },
        { filename: "other.mjs", status: "removed" },
      ],
    },
  ]);
  assert.deepEqual(r.holds, [
    { pr: 21, verb: "deletes", files: ["engine/shared.mjs"] },
  ]);
  assert.deepEqual(r.edits, []);
  assert.equal(
    overlapReason(r.holds),
    "PR #21 deletes engine/shared.mjs, which this item changes: wait for it, rebase onto its branch, or drop",
  );
});

test("a rename is found by its old path, and the reason says where it went", () => {
  const r = openPrOverlaps(MINE, [
    {
      number: 9,
      files: [
        {
          filename: "engine/new.mjs",
          previous_filename: "engine/old.mjs",
          status: "renamed",
        },
      ],
    },
  ]);
  assert.equal(
    overlapReason(r.holds),
    "PR #9 moves engine/old.mjs (to engine/new.mjs), which this item changes: wait for it, rebase onto its branch, or drop",
  );
});

test("an edit that only removes lines is an edit, not a hold", () => {
  const r = openPrOverlaps(MINE, [
    {
      number: 21,
      files: [
        {
          filename: "engine/shared.mjs",
          status: "modified",
          additions: 0,
          deletions: 12,
        },
      ],
    },
  ]);
  assert.deepEqual(r.holds, []);
  assert.deepEqual(r.edits, [{ pr: 21, files: ["engine/shared.mjs"] }]);
  assert.deepEqual(overlapLines(r.edits), [
    "PR #21 (open) also changes engine/shared.mjs: check this item's change still fits it.",
  ]);
});

test("the item's own PR is left out, and so is a PR on other files", () => {
  const r = openPrOverlaps(
    MINE,
    [
      {
        number: 5,
        files: [{ filename: "engine/shared.mjs", status: "removed" }],
      },
      { number: 6, files: [{ filename: "x.mjs", status: "removed" }] },
    ],
    5,
  );
  assert.deepEqual(r, { holds: [], edits: [] });
});

test("several PRs: every file each deletes or moves is named, parts joined", () => {
  const r = openPrOverlaps(MINE, [
    {
      number: 3,
      files: [
        { filename: "engine/shared.mjs", status: "removed" },
        { filename: "README.md", status: "removed" },
      ],
    },
    {
      number: 4,
      files: [
        {
          filename: "lib/old.mjs",
          previous_filename: "engine/old.mjs",
          status: "renamed",
        },
      ],
    },
    { number: 7, files: [{ filename: "README.md", status: "modified" }] },
  ]);
  const reason = overlapReason(r.holds);
  assert.match(reason, /PR #3 deletes engine\/shared\.mjs, README\.md, which/);
  assert.match(reason, /PR #4 moves engine\/old\.mjs \(to lib\/old\.mjs\)/);
  assert.deepEqual(r.edits, [{ pr: 7, files: ["README.md"] }]);
});

test("gh api's pages, printed back to back, are read as one list", () => {
  assert.deepEqual(parsePages('[{"filename":"a]"}][{"filename":"b"}]\n'), [
    { filename: "a]" },
    { filename: "b" },
  ]);
  assert.deepEqual(parsePages(""), []);
});

// A project with an item at build, its workspace a clone of the main repo with one changed file,
// and a stand-in gh answering `pr list` and `api .../pulls/<n>/files` from `prs`
// (`{ <n>: files }`), or failing when `prs` is null.
function setup(prs) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "open-prs-")));
  const root = join(base, "repo");
  mkdirSync(join(root, ".factory"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default { name: "openprs", repo: "me/openprs", paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, "hidden"))} } };\n`,
  );
  const git = (cwd, ...a) =>
    execFileSync("git", ["-c", "user.email=f@x", "-c", "user.name=f", ...a], {
      cwd,
      stdio: "ignore",
    });
  git(root, "init", "-q", "-b", "main");
  mkdirSync(join(root, "engine"));
  writeFileSync(join(root, "engine", "shared.mjs"), "one\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "start");
  const worktree = join(base, "workspace");
  git(base, "clone", "-q", root, worktree);
  git(worktree, "checkout", "-q", "-b", "factory/o1");
  writeFileSync(join(worktree, "engine", "shared.mjs"), "two\n");
  git(worktree, "commit", "-q", "-am", "work");
  const item = {
    ...newItem({ id: "o1", kind: "factory", title: "Open PRs" }),
    station: "build",
    branch: "factory/o1",
    worktree,
  };
  mkdirSync(join(base, "state"));
  const stateFile = join(base, "state", "state.json");
  writeFileSync(
    stateFile,
    JSON.stringify({
      version: 1,
      items: { o1: item },
      ranking: [],
      line: "running",
    }),
  );
  const bin = join(base, "bin");
  mkdirSync(bin);
  const list = Object.keys(prs ?? {}).map((n) => ({
    number: Number(n),
    headRefName: Number(n) === 5 ? "factory/o1" : `b${n}`,
  }));
  writeFileSync(
    join(bin, "gh"),
    `#!/usr/bin/env node
const prs = ${JSON.stringify(prs)};
const a = process.argv.slice(2);
if (!prs) { console.error("error connecting to api.github.com"); process.exit(1); }
if (a[0] === "pr" && a[1] === "list") console.log(${JSON.stringify(JSON.stringify(list))});
else if (a[0] === "api") console.log(JSON.stringify(prs[a[1].split("/")[4]] ?? []));
else process.exit(1);
`,
  );
  chmodSync(join(bin, "gh"), 0o755);
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("FACTORY_")),
  );
  Object.assign(env, {
    PATH: `${bin}:${process.env.PATH}`,
    FACTORY_ENGINE_HOME: join(base, "engine-home"),
    FACTORY_NO_RETRO: "1",
  });
  const factory = (...args) =>
    spawnSync(process.execPath, [FACTORY, ...args, "--project", root], {
      cwd: base,
      env,
      encoding: "utf8",
    });
  const built = () =>
    factory(
      "event",
      "o1",
      "built",
      "--pr",
      "5",
      "--sha",
      "abc1234",
      "--no-launch",
    );
  const state = () => JSON.parse(readFileSync(stateFile, "utf8")).items.o1;
  const prompt = () => {
    const r = factory("launch", "o1", "--dry-run");
    assert.equal(r.status, 0, r.stderr);
    const l = JSON.parse(r.stdout);
    return l.args[l.args.indexOf("--prompt") + 1];
  };
  return { factory, built, state, prompt };
}

test("built is held at verify for the owner when another open PR deletes a changed file", () => {
  const p = setup({
    5: [{ filename: "engine/shared.mjs", status: "modified" }],
    21: [{ filename: "engine/shared.mjs", status: "removed" }],
  });
  const r = p.built();
  assert.equal(r.status, 0, r.stderr);
  const i = p.state();
  assert.equal(i.station, "verify");
  assert.equal(i.pr, 5);
  assert.equal(i.waiting.class, "product");
  assert.equal(
    i.waiting.reason,
    "PR #21 deletes engine/shared.mjs, which this item changes: wait for it, rebase onto its branch, or drop",
  );
  assert.ok(i.history.some((h) => h.event === "built"));
  const go = p.factory("event", "o1", "resolve", "--no-launch");
  assert.equal(go.status, 0, go.stderr);
  assert.equal(p.state().waiting, null);
});

test("an open PR only editing a changed file goes in the verifier's prompt, with no hold", () => {
  const p = setup({
    21: [{ filename: "engine/shared.mjs", status: "modified", additions: 0 }],
  });
  const r = p.built();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(p.state().waiting, null);
  assert.ok(
    p
      .prompt()
      .includes(
        "PR #21 (open) also changes engine/shared.mjs: check this item's change still fits it.",
      ),
  );
});

test("only the item's own PR open: no hold and no line", () => {
  const p = setup({
    5: [{ filename: "engine/shared.mjs", status: "removed" }],
  });
  assert.equal(p.built().status, 0);
  assert.equal(p.state().waiting, null);
  assert.doesNotMatch(p.prompt(), /\(open\) also changes/);
});

test("gh failing doesn't refuse built, and says the open PRs weren't checked", () => {
  const p = setup(null);
  const r = p.built();
  assert.equal(r.status, 0, r.stderr);
  assert.match(
    r.stdout + r.stderr,
    /couldn't check the open PRs: error connecting/,
  );
  assert.equal(p.state().station, "verify");
  assert.equal(p.state().waiting, null);
});
