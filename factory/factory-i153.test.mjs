// Factory item i153: the factory takes the oldest open issue first among items of the same rank,
// so a filed factory fix can't be passed over by newer ones.
//
// order() ranked every factory fix equally and kept the order `gh issue list` gives (newest
// first), so feed always took the newest unadded fix. Now ties between items that came from issues
// break by issue number, lowest first, for bugs, factory fixes and changes alike. Bugs still go
// before factory fixes, urgent before not urgent, stage steps keep their order, and queued items
// still go before issues not yet added.
//
// The first tests call order() directly; the rest drive the real `factory` command against a
// throwaway project whose stand-in `gh` lists issues newest first, as GitHub does.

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
import { newItem, order } from "./machine.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");

const fromIssue = (n, kind, { urgent = false } = {}) => ({
  ...newItem({ id: `i${n}`, kind, title: `issue ${n}`, source: { issue: n } }),
  urgent,
});
const step = (stage, n, { urgent = false } = {}) => ({
  ...newItem({
    id: `s${stage}-${n}`,
    kind: "step",
    title: `step ${stage}.${n}`,
    source: { stage, step: n },
  }),
  urgent,
});
const ids = (items, ranking = []) => order(items, ranking).map((i) => i.id);

test("1. Given factory fixes listed newest first as #146, #145, #102, when the factory orders them, then #102 goes first, then #145, then #146", () => {
  assert.deepEqual(
    ids([
      fromIssue(146, "factory"),
      fromIssue(145, "factory"),
      fromIssue(102, "factory"),
    ]),
    ["i102", "i145", "i146"],
  );
});

test("2. Given a bug #160 and an older factory fix #102, when the factory orders them, then the bug still goes first", () => {
  assert.deepEqual(ids([fromIssue(102, "factory"), fromIssue(160, "bug")]), [
    "i160",
    "i102",
  ]);
});

test("3. Given an urgent factory fix #146 and an older factory fix #102 not marked urgent, when the factory orders them, then the urgent one still goes first", () => {
  assert.deepEqual(
    ids([
      fromIssue(102, "factory"),
      fromIssue(146, "factory", { urgent: true }),
    ]),
    ["i146", "i102"],
  );
});

test("4. Given bugs #150 and #120, and changes #140 and #130, listed newest first, when the factory orders them, then each kind goes oldest first: #120, #150, then #130, #140", () => {
  assert.deepEqual(
    ids([
      fromIssue(150, "bug"),
      fromIssue(140, "change"),
      fromIssue(130, "change"),
      fromIssue(120, "bug"),
    ]),
    ["i120", "i150", "i130", "i140"],
  );
});

test("5. Given two urgent factory fixes #146 and #102, when the factory orders them, then the older one goes first", () => {
  assert.deepEqual(
    ids([
      fromIssue(146, "factory", { urgent: true }),
      fromIssue(102, "factory", { urgent: true }),
    ]),
    ["i102", "i146"],
  );
});

test("6. Given stage steps among factory fixes, when the factory orders them, then the fixes go first oldest first and the steps keep their order: the owner's ranking, then stage number, then step number", () => {
  assert.deepEqual(
    ids(
      [
        step(30, 6),
        step(29, 6),
        fromIssue(146, "factory"),
        step(91, 2),
        step(29, 3),
        fromIssue(102, "factory"),
      ],
      [91],
    ),
    ["i102", "i146", "s91-2", "s29-3", "s29-6", "s30-6"],
  );
});

// A throwaway project with no stages: a git repository with a config, its state and hidden home in
// a temporary folder, a stand-in `gh` that lists the given issues in the order given (newest first,
// as GitHub does), and a stand-in `orca`.
const GIT_ENV = {
  GIT_AUTHOR_NAME: "f",
  GIT_AUTHOR_EMAIL: "f@x",
  GIT_COMMITTER_NAME: "f",
  GIT_COMMITTER_EMAIL: "f@x",
};
function setup({ issues = [], items = {} } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "i153-")));
  const root = join(base, "repo");
  mkdirSync(join(root, ".factory"), { recursive: true });
  mkdirSync(join(base, ".home"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "onefiftythree",
  repo: "me/onefiftythree",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, ".home"))} },
};
`,
  );
  const git = (...a) =>
    execFileSync("git", a, {
      cwd: root,
      env: { ...process.env, ...GIT_ENV },
      stdio: "ignore",
    });
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-q", "-m", "config");
  const bin = join(base, "bin");
  mkdirSync(bin);
  const list = issues.map(([number, label]) => ({
    number,
    title: `issue ${number}`,
    labels: [{ name: "factory" }, ...(label ? [{ name: label }] : [])],
    body: `Issue ${number}.\n`,
  }));
  writeFileSync(join(base, "issues.json"), JSON.stringify(list));
  writeFileSync(
    join(bin, "gh"),
    `#!${process.execPath}
if (process.argv[2] === "api" && process.argv[3] === "graphql") { console.log(JSON.stringify({ data: { repository: { issues: { nodes: [] }, issue: { number: 1, title: "", blockedBy: { nodes: [] } } } } })); process.exit(0); }
const fs = require("node:fs");
const a = process.argv.slice(2);
const issues = JSON.parse(fs.readFileSync(${JSON.stringify(join(base, "issues.json"))}, "utf8"));
if (a[0] === "issue" && a[1] === "list") console.log(JSON.stringify(issues));
else if (a[0] === "issue" && a[1] === "view") {
  const i = issues.find((x) => a.includes(String(x.number)));
  if (!i) { console.error("no such issue"); process.exit(1); }
  console.log(JSON.stringify(i));
} else console.log("[]");
`,
  );
  chmodSync(join(bin, "gh"), 0o755);
  writeFileSync(
    join(bin, "orca"),
    `#!/bin/sh\necho '{"path": ${JSON.stringify(join(base, "workspace"))}}'\n`,
  );
  chmodSync(join(bin, "orca"), 0o755);
  mkdirSync(join(base, "state"), { recursive: true });
  const stateFile = join(base, "state", "state.json");
  writeFileSync(
    stateFile,
    JSON.stringify(
      { version: 1, items, ranking: [], line: "running", parallel: 3 },
      null,
      2,
    ),
  );
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    FACTORY_ENGINE_HOME: join(base, "engine"),
    FACTORY_NO_RETRO: "1",
  };
  for (const k of [
    "FACTORY_HOME",
    "FACTORY_SHARED",
    "FACTORY_PROJECT",
    "FACTORY_REPO",
    "FACTORY_PARENT_WORKTREE",
  ])
    delete env[k];
  const factory = (...args) =>
    spawnSync(process.execPath, [FACTORY, ...args, "--project", root], {
      cwd: base,
      env,
      encoding: "utf8",
    });
  const state = () => JSON.parse(readFileSync(stateFile, "utf8"));
  return { factory, state };
}
const out = (r) => `${r.stdout}\n${r.stderr}`;
const ok = (r) => {
  assert.equal(r.status, 0, out(r));
  return r.stdout;
};
const queued = (n, kind) => ({
  ...newItem({ id: `i${n}`, kind, title: `issue ${n}`, source: { issue: n } }),
  station: "queued",
});

test("7. Given open factory fixes #146, #145 and #102 listed newest first, none of them items yet, when the factory feeds, then it would add and start #102", () => {
  const p = setup({
    issues: [
      [146, "factory-fix"],
      [145, "factory-fix"],
      [102, "factory-fix"],
    ],
  });
  const text = ok(p.factory("feed", "--dry-run"));
  assert.match(text, /would add and start i102\b/, text);
  assert.equal(p.state().items.i102, undefined);
});

test("8. Given open factory fixes #146, #145 and #102 listed newest first, when the owner lists what can be added, then #102 is listed first, then #145, then #146", () => {
  const p = setup({
    issues: [
      [146, "factory-fix"],
      [145, "factory-fix"],
      [102, "factory-fix"],
    ],
  });
  const listed = JSON.parse(ok(p.factory("queue", "--json"))).map((i) => i.id);
  assert.deepEqual(listed, ["i102", "i145", "i146"]);
});

test("9. Given factory fixes #146 and #102 both queued, when the factory feeds, then it would start #102", () => {
  const p = setup({
    issues: [
      [146, "factory-fix"],
      [102, "factory-fix"],
    ],
    items: { i146: queued(146, "factory"), i102: queued(102, "factory") },
  });
  const text = ok(p.factory("feed", "--dry-run"));
  assert.match(text, /would start i102\b/, text);
  assert.equal(p.state().items.i102.station, "queued");
});

test("10. Given factory fix #146 queued and an older open factory fix #102 not yet an item, when the factory feeds, then queued #146 still goes first and #102 is not added", () => {
  const p = setup({
    issues: [
      [146, "factory-fix"],
      [102, "factory-fix"],
    ],
    items: { i146: queued(146, "factory") },
  });
  const text = ok(p.factory("feed", "--dry-run"));
  assert.match(text, /would start i146\b/, text);
  assert.equal(p.state().items.i102, undefined);
});

test("11. Given a bug #160 and an older factory fix #102 open, neither an item yet, when the factory feeds, then it would add and start the bug", () => {
  const p = setup({
    issues: [
      [160, "bug"],
      [102, "factory-fix"],
    ],
  });
  const text = ok(p.factory("feed", "--dry-run"));
  assert.match(text, /would add and start i160\b/, text);
});
