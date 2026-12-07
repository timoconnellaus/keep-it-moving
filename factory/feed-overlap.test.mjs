// Issue #187: feed applies `add issue`'s title-overlap check before it adds an engine issue, and
// queue shows what it would hold.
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
import { unnamedOverlap } from "./plan.mjs";

const CLI = join(import.meta.dirname, "factory.mjs");
const GIT_ENV = {
  GIT_AUTHOR_NAME: "f",
  GIT_AUTHOR_EMAIL: "f@x",
  GIT_COMMITTER_NAME: "f",
  GIT_COMMITTER_EMAIL: "f@x",
};

const item = (n, title, station = "build") => ({
  ...newItem({ id: `i${n}`, kind: "factory", title, source: { issue: n } }),
  station,
});
const OLD = item(70, "Factory: an issue that needs another waits");
const DUP = [71, "Factory: an issue that needs its blocker", "factory-fix"];
const OTHER = [80, "Factory: retros read transcripts", "factory-fix"];

// A throwaway project with no stages and a stand-in `gh` listing the given issues.
function setup({ issues, items = { i70: OLD } }) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "feed-overlap-")));
  const root = join(base, "repo");
  mkdirSync(join(root, ".factory"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default { name: "feedoverlap", repo: "me/feedoverlap", paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, "hidden"))} } };\n`,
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
  const list = issues.map(([number, title, label, body = "Words.\n"]) => ({
    number,
    title,
    body,
    labels: [{ name: "factory" }, { name: label }],
  }));
  const bin = join(base, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "gh"),
    `#!${process.execPath}
const a = process.argv.slice(2);
if (a[0] === "api" && a[1] === "graphql") console.log(JSON.stringify({ data: { repository: { issues: { nodes: [] }, issue: { number: 1, title: "", blockedBy: { nodes: [] } } } } }));
else if (a[0] === "issue" && a[1] === "list") console.log(${JSON.stringify(JSON.stringify(list))});
else console.log("[]");
`,
  );
  chmodSync(join(bin, "gh"), 0o755);
  mkdirSync(join(base, "state"));
  const stateFile = join(base, "state", "state.json");
  writeFileSync(
    stateFile,
    JSON.stringify({
      version: 1,
      items,
      ranking: [],
      line: "running",
      parallel: 5,
    }),
  );
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("FACTORY_")),
  );
  Object.assign(env, {
    PATH: `${bin}:${process.env.PATH}`,
    FACTORY_ENGINE_HOME: join(base, "engine"),
    FACTORY_NO_RETRO: "1",
  });
  const run = (...args) => {
    const r = spawnSync(process.execPath, [CLI, ...args, "--project", root], {
      cwd: base,
      env,
      encoding: "utf8",
    });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  const state = () => JSON.parse(readFileSync(stateFile, "utf8"));
  return { run, state };
}

const HELD =
  'i71 overlaps i70 (#70, at build): shares "need". Name #70 in the body, or close #71';

test("feed holds an overlapping engine issue, says why, and takes the next", () => {
  const p = setup({ issues: [DUP, OTHER] });
  const out = p.run("feed", "--dry-run");
  assert.ok(out.split("\n").includes(HELD), out);
  assert.match(out, /would add and start i80: /);
  assert.equal(p.state().items.i71, undefined);
});

test("with only held issues, nothing is added and feed says nothing to feed", () => {
  const p = setup({ issues: [DUP] });
  const out = p.run("feed");
  assert.ok(out.split("\n").includes(HELD), out);
  assert.match(out, /Nothing to feed: /);
  assert.deepEqual(Object.keys(p.state().items), ["i70"]);
  assert.equal(p.state().items.i70.station, "build");
});

test("an issue naming the other, one beside a finished item, or not an engine one is fed", () => {
  const named = setup({ issues: [[...DUP, "After #70.\n"]] });
  assert.match(named.run("feed", "--dry-run"), /would add and start i71: /);
  for (const station of ["done", "dropped", "deployable"]) {
    const p = setup({ issues: [DUP], items: { i70: { ...OLD, station } } });
    assert.match(p.run("feed", "--dry-run"), /would add and start i71: /);
  }
  const bug = setup({ issues: [[71, DUP[1], "bug"]] });
  assert.match(bug.run("feed", "--dry-run"), /would add and start i71: /);
});

test("queue gives a held issue's line the reason, and no other line", () => {
  const out = setup({ issues: [DUP, OTHER] }).run("queue");
  const line = (id) => out.split("\n").find((l) => l.startsWith(`${id} `));
  assert.ok(
    line("i71").includes(
      `${DUP[1]}  (i71 overlaps i70 (#70, at build): shares "need")`,
    ),
    out,
  );
  assert.ok(!line("i80").includes("overlaps"), out);
});

test("'main' and 'station' don't count as a shared word", () => {
  for (const w of ["main", "station", "stations"])
    assert.equal(
      unnamedOverlap(`red ${w}`, "", [item(70, `green ${w}`)]),
      null,
      w,
    );
});
