// Issue #115, through the `factory` command: a queued item whose own GitHub issue is already closed
// is dropped by `reconcile` (history detail `#<n> is already closed`) and never started by `feed`
// or `start`; when GitHub can't be read the item stays queued, not started, with a line saying why.
// An item dropped before it started gets no retro; one dropped after it started, or held while
// queued and then dropped, still gets its retro. Items not from an issue (briefs) are unaffected.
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
import { apply, newItem } from "./machine.mjs";
import { withExamples } from "./test-helpers.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const tmp = (name) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)));

const GIT_ENV = {
  GIT_AUTHOR_NAME: "f",
  GIT_AUTHOR_EMAIL: "f@x",
  GIT_COMMITTER_NAME: "f",
  GIT_COMMITTER_EMAIL: "f@x",
};

// GitHub's issues: #93 closed by PR #106, #94 open.
const ISSUES = {
  93: {
    number: 93,
    title: "Built elsewhere",
    labels: [{ name: "factory" }],
    body: withExamples("Built as part of #106."),
    state: "CLOSED",
  },
  94: {
    number: 94,
    title: "Still to build",
    labels: [{ name: "factory" }],
    body: withExamples("Not built yet."),
    state: "OPEN",
  },
};

const issueItem = (n, extra = {}) => ({
  ...newItem({
    id: `i${n}`,
    kind: "factory",
    title: ISSUES[n]?.title ?? `Issue ${n}`,
    source: { issue: n },
  }),
  needs: [],
  ...extra,
});

// A project with no stages; its installed checkout a clone of a bare origin. A stand-in `gh`
// answers from the issues given (`down` makes every call fail, as when GitHub can't be reached),
// and a stand-in `orca` records every call and gives a workspace's path.
function setup({
  items = {},
  issues = ISSUES,
  down = false,
  retro = false,
} = {}) {
  const base = tmp("i115");
  const origin = join(base, "origin.git");
  const root = join(base, "repo");
  const git = (cwd, ...a) =>
    execFileSync("git", a, {
      cwd,
      env: { ...process.env, ...GIT_ENV },
      stdio: "ignore",
    });
  git(base, "init", "-q", "--bare", "-b", "main", origin);
  git(base, "clone", "-q", origin, root);
  git(root, "checkout", "-q", "-B", "main");
  mkdirSync(join(root, ".factory"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "onefifteen",
  repo: "me/onefifteen",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, "hidden"))} },
};
`,
  );
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "main");
  git(root, "push", "-q", "origin", "main");

  const bin = join(base, "bin");
  mkdirSync(bin);
  const ghLog = join(base, "gh.log");
  writeFileSync(
    join(bin, "gh"),
    `#!${process.execPath}
if (process.argv[2] === "api" && process.argv[3] === "graphql") { console.log(JSON.stringify({ data: { repository: { issues: { nodes: [] }, issue: { number: 1, title: "", blockedBy: { nodes: [] } } } } })); process.exit(0); }
const fs = require("node:fs");
const a = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(ghLog)}, a.join(" ") + "\\n");
if (${JSON.stringify(down)}) {
  console.error("error connecting to api.github.com");
  process.exit(1);
}
const issues = ${JSON.stringify(issues)};
const n = (a.join(" ").match(/(?:issues\\/|issue (?:view|close) #?)(\\d+)/) ?? [])[1]
  ?? a.slice(2).find((x, k, all) => /^#?\\d+$/.test(x) && all[k + 1] !== undefined && all[k - 1] !== "--limit");
const one = n !== undefined ? issues[String(n).replace("#", "")] : undefined;
if (a[0] === "issue" && a[1] === "list") {
  const closed = a.includes("closed") || a.includes("all");
  console.log(JSON.stringify(Object.values(issues).filter((i) => closed || i.state === "OPEN")));
} else if (a[0] === "issue" && a[1] === "view") {
  if (!one) { console.error("GraphQL: Could not resolve to an issue"); process.exit(1); }
  console.log(JSON.stringify({ ...one, closed: one.state === "CLOSED", url: "https://github.com/me/onefifteen/issues/" + one.number }));
} else if (a[0] === "api") {
  if (!one) { console.error("gh: Not Found (HTTP 404)"); process.exit(1); }
  console.log(JSON.stringify({ ...one, state: one.state.toLowerCase() }));
} else {
  console.log("[]");
}
`,
  );
  chmodSync(join(bin, "gh"), 0o755);
  const orcaLog = join(base, "orca.log");
  const worktree = join(base, "workspace");
  mkdirSync(worktree, { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "factory/work"], {
    cwd: worktree,
    stdio: "ignore",
  });
  writeFileSync(
    join(bin, "orca"),
    `#!/bin/sh\necho "$@" >> ${JSON.stringify(orcaLog)}\necho '{"path": ${JSON.stringify(worktree)}}'\n`,
  );
  chmodSync(join(bin, "orca"), 0o755);
  // An installed guard, so `factory start` can make an item's workspace.
  mkdirSync(join(base, "engine", "bin"), { recursive: true });
  writeFileSync(join(base, "engine", "bin", "guard.mjs"), "");

  mkdirSync(join(base, "state"), { recursive: true });
  const stateFile = join(base, "state", "state.json");
  writeFileSync(
    stateFile,
    JSON.stringify({
      version: 1,
      items,
      ranking: [],
      line: "running",
      parallel: 3,
    }),
  );
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("FACTORY_")),
  );
  Object.assign(env, {
    PATH: `${bin}:${process.env.PATH}`,
    FACTORY_ENGINE_HOME: join(base, "engine"),
    ...(retro ? {} : { FACTORY_NO_RETRO: "1" }),
  });
  const factory = (...args) =>
    spawnSync(process.execPath, [FACTORY, ...args, "--project", root], {
      cwd: base,
      env,
      encoding: "utf8",
    });
  const state = () => JSON.parse(readFileSync(stateFile, "utf8"));
  const orcaCalls = () =>
    existsSync(orcaLog) ? readFileSync(orcaLog, "utf8") : "";
  return { factory, state, orcaCalls };
}

const out = (r) => `${r.stdout}\n${r.stderr}`;
const started = (item) => item.history.some((h) => h.event === "start");
// The retro launched for an item: its prompt names it (launch.mjs, launchRetro).
const retroFor = (p, id) =>
  new RegExp(`retro for factory item ${id}\\b`).test(p.orcaCalls());

test("example 1: given i93 queued and #93 closed, when `factory reconcile` runs, then i93 is dropped with detail `#93 is already closed` and no retro is launched", () => {
  const p = setup({ items: { i93: issueItem(93) }, retro: true });
  const r = p.factory("reconcile");
  assert.equal(r.status, 0, out(r));
  const i93 = p.state().items.i93;
  assert.equal(i93.station, "dropped", out(r));
  const last = i93.history.at(-1);
  assert.equal(last.event, "drop");
  assert.match(last.detail, /#93 is already closed/);
  assert.ok(!started(i93), "it never started");
  assert.ok(!i93.retro, "no retro is recorded for it");
  assert.ok(!retroFor(p, "i93"), `no retro was launched:\n${p.orcaCalls()}`);
  assert.doesNotMatch(p.orcaCalls(), /worktree create/, "no workspace made");
});

test("example 1, the second time: a reconcile after the drop leaves i93 dropped once, with still no retro", () => {
  const p = setup({ items: { i93: issueItem(93) }, retro: true });
  assert.equal(p.factory("reconcile").status, 0);
  const r = p.factory("reconcile");
  assert.equal(r.status, 0, out(r));
  const i93 = p.state().items.i93;
  assert.equal(i93.station, "dropped");
  assert.equal(i93.history.filter((h) => h.event === "drop").length, 1);
  assert.ok(!i93.retro);
  assert.ok(!retroFor(p, "i93"), p.orcaCalls());
});

test("example 2: given i93 queued ahead of i94 and #93 closed, when `factory feed` runs before any reconcile, then i93 is not started and i94 is", () => {
  const p = setup({
    items: { i93: issueItem(93, { urgent: true }), i94: issueItem(94) },
  });
  const r = p.factory("feed");
  assert.equal(r.status, 0, out(r));
  const { i93, i94 } = p.state().items;
  assert.ok(!started(i93), `i93 was started:\n${out(r)}`);
  assert.notEqual(i93.station, "contract");
  assert.equal(i93.station, "dropped", out(r));
  assert.match(i93.history.at(-1).detail ?? "", /#93 is already closed/);
  assert.equal(i94.station, "contract", out(r));
  assert.ok(started(i94));
});

test("example 2: `factory start i93` with #93 closed doesn't start it, and says the issue is closed", () => {
  const p = setup({ items: { i93: issueItem(93) } });
  const r = p.factory("start", "i93");
  const i93 = p.state().items.i93;
  assert.ok(!started(i93), `i93 was started:\n${out(r)}`);
  assert.notEqual(i93.station, "contract");
  assert.doesNotMatch(p.orcaCalls(), /worktree create/, "no workspace made");
  assert.match(
    `${out(r)}\n${i93.history.at(-1).detail ?? ""}`,
    /#93 is already closed/,
    "the reason is shown",
  );
});

test("example 3: given i94 queued and #94 open, when `factory reconcile` runs, then it stays queued; and `factory feed` starts it as today", () => {
  const p = setup({ items: { i94: issueItem(94) } });
  const r = p.factory("reconcile");
  assert.equal(r.status, 0, out(r));
  assert.equal(p.state().items.i94.station, "queued");
  const f = p.factory("feed");
  assert.equal(f.status, 0, out(f));
  const i94 = p.state().items.i94;
  assert.equal(i94.station, "contract", out(f));
  assert.ok(started(i94));
});

test("example 4: given an item dropped at build, when it is cleaned up, then its retro is launched as today", () => {
  let i = apply(issueItem(94), {
    type: "start",
    branch: "factory/i94",
    worktree: "<worktree for i94>",
  });
  i = apply(i, {
    type: "contract-ok",
    work: { kind: "routine", size: "small" },
  });
  i = apply(i, { type: "drop", detail: "no longer wanted" });
  assert.equal(i.station, "dropped");
  const p = setup({ items: { i94: i }, retro: true });
  const r = p.factory("reconcile");
  assert.equal(r.status, 0, out(r));
  assert.ok(
    retroFor(p, "i94"),
    `a retro was launched:\n${out(r)}\n${p.orcaCalls()}`,
  );
  assert.ok(p.state().items.i94.retro, "the retro is recorded");
});

test("example 5: given a queued item that was blocked and then dropped without starting, then it still gets its retro", () => {
  let i = apply(issueItem(94), {
    type: "blocked",
    class: "spec",
    summary: "The issue contradicts itself.",
    detail: "the examples disagree",
    prevent: "agree the examples",
  });
  i = apply(i, { type: "drop", detail: "the owner dropped it" });
  assert.ok(!started(i));
  const p = setup({ items: { i94: i }, retro: true });
  const r = p.factory("reconcile");
  assert.equal(r.status, 0, out(r));
  assert.ok(
    retroFor(p, "i94"),
    `a retro was launched:\n${out(r)}\n${p.orcaCalls()}`,
  );
  assert.ok(p.state().items.i94.retro, "the retro is recorded");
});

test("GitHub can't be read: reconcile leaves i93 queued with a line saying why, and feed doesn't start it", () => {
  const p = setup({ items: { i93: issueItem(93) }, down: true });
  const r = p.factory("reconcile");
  const i = p.state().items.i93;
  assert.equal(i.station, "queued", out(r));
  assert.ok(
    out(r)
      .split("\n")
      .some((l) => /\bi93\b/.test(l)),
    `a line names i93 and why:\n${out(r)}`,
  );
  const f = p.factory("feed");
  const after = p.state().items.i93;
  assert.ok(!started(after), `i93 was started:\n${out(f)}`);
  assert.equal(after.station, "queued");
  assert.doesNotMatch(p.orcaCalls(), /worktree create/, "no workspace made");
  assert.ok(
    out(f)
      .split("\n")
      .some((l) => /\bi93\b/.test(l)),
    `feed says why i93 isn't started:\n${out(f)}`,
  );
});

test("an item from a brief (no issue) is unaffected: reconcile leaves it queued and feed starts it", () => {
  const brief = newItem({
    id: "b7",
    kind: "change",
    title: "A private brief",
    source: null,
  });
  const p = setup({ items: { b7: brief } });
  const r = p.factory("reconcile");
  assert.equal(r.status, 0, out(r));
  assert.equal(p.state().items.b7.station, "queued");
  const f = p.factory("feed");
  assert.equal(f.status, 0, out(f));
  assert.equal(p.state().items.b7.station, "contract", out(f));
});
