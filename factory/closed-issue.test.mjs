// A queued item whose issue was closed on GitHub is dropped before it starts (issue #115): by
// reconcile, by feed (which then starts the next) and by start. An item dropped before it started
// gets no retro; GitHub that can't be read leaves the item queued, with a line saying why.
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
import { newItem } from "./machine.mjs";
import { FIVE_EXAMPLES } from "./test-helpers.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");

const issueItem = (n, extra = {}) => ({
  ...newItem({
    id: `i${n}`,
    kind: "bug",
    title: `Issue ${n}`,
    source: { issue: n },
  }),
  needs: [],
  ...extra,
});

// issues: { [n]: "OPEN" | "CLOSED" | "OPEN-OFF" (open, its factory label taken off) }; one not listed can't be read (gh fails). `ghDown` makes
// every gh call fail.
function setup({ items = {}, issues = {}, ghDown = false, retro = false }) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "closed-")));
  const root = join(base, "repo");
  mkdirSync(join(root, ".factory"), { recursive: true });
  const hidden = join(base, "hidden");
  mkdirSync(hidden, { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main", root], { stdio: "ignore" });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "closedissue",
  repo: "me/closedissue",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(hidden)} },
};
`,
  );
  const bin = join(base, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "gh"),
    `#!${process.execPath}
if (process.argv[2] === "api" && process.argv[3] === "graphql") { console.log(JSON.stringify({ data: { repository: { issues: { nodes: [] }, issue: { number: 1, title: "", blockedBy: { nodes: [] } } } } })); process.exit(0); }
const a = process.argv.slice(2);
if (${ghDown}) { console.error("gh: could not connect to api.github.com"); process.exit(1); }
const issues = ${JSON.stringify(issues)};
if (a[0] === "issue" && a[1] === "view") {
  const n = a.slice(2).find((x, k, all) => String(Number(x)) === x && all[k - 1] !== "--repo");
  if (!issues[n]) { console.error("could not resolve to an issue " + n); process.exit(1); }
  const off = issues[n].endsWith("-OFF");
  console.log(JSON.stringify({ number: Number(n), state: issues[n].replace("-OFF", ""), title: "Issue " + n, body: ${JSON.stringify(FIVE_EXAMPLES)}, labels: off ? [{ name: "bug" }] : [{ name: "factory" }] }));
} else console.log("[]");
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
  // None of the session's own factory settings: only the ones set here.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("FACTORY_")),
  );
  env.PATH = `${bin}:${process.env.PATH}`;
  env.FACTORY_ENGINE_HOME = join(base, "engine");
  if (!retro) env.FACTORY_NO_RETRO = "1";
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
const ok = (r) => assert.equal(r.status, 0, out(r));
const last = (item) => item.history.at(-1);

test("reconcile drops a queued item whose issue is closed, with no workspace and no retro", () => {
  const p = setup({
    items: { i93: issueItem(93) },
    issues: { 93: "CLOSED" },
    retro: true,
  });
  ok(p.factory("reconcile"));
  const i = p.state().items.i93;
  assert.equal(i.station, "dropped");
  assert.equal(last(i).event, "drop");
  assert.equal(last(i).detail, "#93 is already closed");
  assert.ok(!i.history.some((h) => h.event === "start"));
  assert.equal(i.worktree ?? null, null);
  assert.doesNotMatch(p.orcaCalls(), /worktree create|retro for factory item/);
  // Again: nothing more happens.
  ok(p.factory("reconcile"));
  assert.deepEqual(p.state().items.i93, i);
});

test("reconcile leaves an open issue's item, and a brief, queued", () => {
  const brief = newItem({
    id: "b7",
    kind: "change",
    title: "A brief",
    source: null,
  });
  const p = setup({
    items: { i94: issueItem(94), b7: brief },
    issues: { 94: "OPEN" },
  });
  ok(p.factory("reconcile"));
  assert.equal(p.state().items.i94.station, "queued");
  assert.equal(p.state().items.b7.station, "queued");
});

test("reconcile leaves the item queued and names it when GitHub can't be read", () => {
  const p = setup({ items: { i93: issueItem(93) }, ghDown: true });
  const r = p.factory("reconcile");
  ok(r);
  assert.equal(p.state().items.i93.station, "queued");
  assert.match(out(r), /i93/);
});

test("a queued item that was blocked, then dropped as closed, still gets its retro", () => {
  const blocked = issueItem(95, {
    history: [
      {
        at: new Date().toISOString(),
        event: "blocked",
        station: "queued",
        detail: "unclear",
      },
    ],
  });
  const p = setup({
    items: { i95: blocked },
    issues: { 95: "CLOSED" },
    retro: true,
  });
  ok(p.factory("reconcile"));
  assert.equal(p.state().items.i95.station, "dropped");
  assert.match(p.orcaCalls(), /retro for factory item i95/);
});

test("feed drops a closed issue's item and starts the next queued one in the same run", () => {
  const p = setup({
    items: {
      i93: issueItem(93, { urgent: true }),
      i94: issueItem(94),
    },
    issues: { 93: "CLOSED", 94: "OPEN" },
  });
  const r = p.factory("feed");
  ok(r);
  const s = p.state();
  assert.equal(s.items.i93.station, "dropped");
  assert.equal(last(s.items.i93).detail, "#93 is already closed");
  assert.equal(s.items.i94.station, "contract", out(r));
  assert.match(p.orcaCalls(), /factory-i94/);
  assert.doesNotMatch(p.orcaCalls(), /factory-i93/);
});

test("feed doesn't start an item whose issue can't be read, and says why", () => {
  const p = setup({ items: { i93: issueItem(93) }, ghDown: true });
  const r = p.factory("feed");
  ok(r);
  assert.equal(p.state().items.i93.station, "queued");
  assert.match(out(r), /i93/);
  assert.doesNotMatch(p.orcaCalls(), /worktree create/);
});

test("start doesn't start a closed issue's item: it is dropped, with no workspace", () => {
  const p = setup({ items: { i93: issueItem(93) }, issues: { 93: "CLOSED" } });
  const r = p.factory("start", "i93");
  assert.match(out(r), /#93 is already closed/);
  assert.equal(p.state().items.i93.station, "dropped");
  assert.doesNotMatch(p.orcaCalls(), /worktree create/);
});

test("start refuses when the issue can't be read, and the item stays queued", () => {
  const p = setup({ items: { i93: issueItem(93) }, ghDown: true });
  const r = p.factory("start", "i93");
  assert.notEqual(r.status, 0);
  assert.match(out(r), /i93/);
  assert.equal(p.state().items.i93.station, "queued");
  assert.doesNotMatch(p.orcaCalls(), /worktree create/);
});

test("feed passes over an item whose issue was taken off the feed, says so, and starts the next", () => {
  const p = setup({
    items: {
      i93: issueItem(93, { urgent: true }),
      i94: issueItem(94),
    },
    issues: { 93: "OPEN-OFF", 94: "OPEN" },
  });
  const r = p.factory("feed");
  ok(r);
  const s = p.state();
  assert.equal(s.items.i93.station, "queued");
  assert.equal(s.items.i93.waiting, null);
  assert.match(out(r), /i93.*taken off the feed/);
  assert.equal(s.items.i94.station, "contract", out(r));
  assert.doesNotMatch(p.orcaCalls(), /factory-i93/);
});

test("start refuses an item whose issue was taken off the feed, and leaves it queued with no workspace", () => {
  const p = setup({
    items: { i93: issueItem(93) },
    issues: { 93: "OPEN-OFF" },
  });
  const r = p.factory("start", "i93");
  assert.notEqual(r.status, 0);
  assert.match(out(r), /taken off the feed/);
  const i = p.state().items.i93;
  assert.equal(i.station, "queued");
  assert.equal(i.worktree ?? null, null);
  assert.doesNotMatch(p.orcaCalls(), /worktree create/);
});

test("reconcile leaves a queued item taken off the feed queued, with no event", () => {
  const p = setup({
    items: { i93: issueItem(93) },
    issues: { 93: "OPEN-OFF" },
  });
  const before = p.state().items.i93;
  ok(p.factory("reconcile"));
  assert.deepEqual(p.state().items.i93, before);
});
