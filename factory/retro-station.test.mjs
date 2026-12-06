// Retro is a station after Merge (issue #282, README.md "Retros"): an item merged with trouble
// waits at retro, with one retro session, until `factory retro` records it; an issue action adds
// the filed fix to the line (or holds the item, with the refusal's words). `built` needs the PR
// to say `Closes #<issue>`, and kim's snapshot follows the filed fix.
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
import { toRetro } from "./kim.mjs";
import { apply, newItem, role, STATIONS, troubles } from "./machine.mjs";
import { closesProblem } from "./pr-check.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");

// --- the machine ---

const at = (station, extra = {}) => ({
  ...newItem({ id: "i7", kind: "change", title: "t", source: { issue: 7 } }),
  station,
  pr: 42,
  ...extra,
});

test("retro is a station between merge and done", () => {
  assert.ok(STATIONS.indexOf("retro") === STATIONS.indexOf("merge") + 1);
  assert.ok(STATIONS.indexOf("retro") < STATIONS.indexOf("deployable"));
  assert.ok(STATIONS.indexOf("retro") < STATIONS.indexOf("done"));
});

test("a merge with trouble goes to retro, its issue's close pending; without, to done", () => {
  for (const from of ["merge", "ci"]) {
    const troubled = apply(at(from, { bounces: 1 }), {
      type: "merged",
      sha: "abcdef1",
      body: "Closes #7",
      deploy: true,
    });
    assert.equal(troubled.station, "retro");
    assert.equal(troubled.waiting, null);
    assert.equal(role(troubled), "retro");
    assert.deepEqual(troubled.issueClose, { issue: 7, pr: 42, pending: true });
  }
  const clean = at("merge");
  assert.deepEqual(troubles(clean), []);
  assert.equal(apply(clean, { type: "merged", sha: "a" }).station, "done");
  assert.equal(
    apply(clean, { type: "merged", sha: "a", deploy: true }).station,
    "deployable",
  );
});

test("the recorded retro moves the item from retro to done, or to deployable", () => {
  const r = at("retro", { bounces: 1 });
  const done = apply(r, { type: "retro-recorded", detail: "recorded" });
  assert.equal(done.station, "done");
  assert.equal(done.history.at(-1).event, "retro-recorded");
  assert.equal(
    apply(r, { type: "retro-recorded", deploy: true }).station,
    "deployable",
  );
  assert.throws(() => apply(at("merge"), { type: "retro-recorded" }));
});

test("an item at retro can't be taken off the feed: its issue closed at the merge", () => {
  assert.throws(
    () => apply(at("retro", { bounces: 1 }), { type: "off-feed" }),
    /is retro/,
  );
});

// --- `built` needs `Closes #<issue>` ---

test("closesProblem asks an issue item's PR for a Closes line, and passes Part of", () => {
  const ask = (body, issue = 7) =>
    closesProblem({ issue, type: "built", pr: 42, body });
  assert.equal(ask("Does it.\n\nCloses #7\n\nFactory-Item: i7"), null);
  assert.equal(ask("closes #7"), null);
  assert.equal(ask("Part of #7"), null);
  assert.equal(ask("Does it.", null), null, "no issue: nothing to close");
  const no = ask("Does it.\n\nCloses #70\n\nFactory-Item: i7");
  assert.match(no, /Closes #7`/);
  assert.match(no, /gh pr edit 42 --body-file <file>/);
  assert.match(no, /send built again/);
  assert.notEqual(ask("This Closes #7 inline"), null);
});

// --- kim's snapshot ---

test("toRetro shows an item at retro before its record, with its troubles", () => {
  const item = at("retro", { bounces: 1 });
  const r = toRetro(undefined, { item, items: [item], repo: "me/x" });
  assert.deepEqual(r.troubles, troubles(item));
  assert.equal(r.cause, null);
  assert.equal(r.issue, null);
  assert.equal(r.url, null);
  assert.equal(r.followed, null);
  assert.equal(toRetro(undefined, { item: at("build") }), null);
});

test("toRetro follows the filed issue: on the line, merged, or off with why", () => {
  const retro = {
    cause: "stale-branch",
    issue: 301,
    fix: "Merge main first",
    action: { kind: "issue", number: 301 },
    troubles: ["1 CI fix"],
  };
  const item = at("done", { retro });
  const fix = (station) => ({
    ...newItem({
      id: "i301",
      kind: "factory",
      title: "f",
      source: { issue: 301 },
    }),
    station,
  });
  const of = (items) =>
    toRetro(retro, { item, items: [item, ...items], repo: "me/x" });
  assert.equal(of([]).url, "https://github.com/me/x/issues/301");
  assert.deepEqual(of([]).troubles, ["1 CI fix"]);
  assert.deepEqual(of([fix("build")]).followed, {
    state: "line",
    station: "build",
    reason: null,
  });
  assert.equal(of([fix("done")]).followed.state, "merged");
  assert.equal(of([fix("deployable")]).followed.state, "merged");
  assert.equal(of([fix("dropped")]).followed.state, "off");
  assert.equal(of([]).followed.reason, "not added yet");
  const held = {
    ...item,
    station: "retro",
    waiting: {
      reason: "fix #301 wasn't added to the line: issue 301 has 0 examples",
    },
  };
  assert.deepEqual(toRetro(retro, { item: held, items: [held] }).followed, {
    state: "off",
    station: null,
    reason: "issue 301 has 0 examples",
  });
});

// --- through the commands ---

const FAKE_GH = (dir) => `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const at = (f) => path.join(${JSON.stringify(dir)}, f);
fs.appendFileSync(at("gh.log"), JSON.stringify(args) + "\\n");
const num = args.find((a) => /^\\d+$/.test(a));
if (args[0] === "pr" && args[1] === "view") {
  const prs = JSON.parse(fs.readFileSync(at("prs.json"), "utf8"));
  process.stdout.write(JSON.stringify(prs[num]));
} else if (args[0] === "issue" && args[1] === "view" && args.includes("title,labels,body")) {
  const issues = JSON.parse(fs.readFileSync(at("issues.json"), "utf8"));
  process.stdout.write(JSON.stringify(issues[num] ?? { title: "?", labels: [], body: "" }));
} else if (args[0] === "issue" && args[1] === "view") process.stdout.write(JSON.stringify({ state: "OPEN" }));
else if (args[0] === "api" && args[1] === "graphql")
  process.stdout.write(JSON.stringify({ data: { repository: { issue: { number: Number(num), title: "t", blockedBy: { nodes: [] } }, issues: { nodes: [] } } } }));
else if (args[1] === "list") process.stdout.write("[]");
else process.stdout.write("{}");
`;

const FAKE_ORCA = (dir) => `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(join(dir, "orca.log"))}, JSON.stringify(args) + "\\n");
if (args[0] === "worktree" && args[1] === "create") {
  const p = ${JSON.stringify(join(dir, "retro-workspace"))};
  fs.mkdirSync(p, { recursive: true });
  require("node:child_process").execFileSync("git", ["init", "-q", p]);
  process.stdout.write(JSON.stringify({ worktree: { path: p } }));
} else process.stdout.write("{}");
`;

const EXAMPLES = Array.from(
  { length: 5 },
  (_, k) => `${k + 1}. Given a thing ${k}, when it runs, then it works ${k}.`,
).join("\n");

function project({ issues = {} } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "retro-station-")));
  const fake = join(base, "fake");
  const root = join(base, "repo");
  for (const d of [
    fake,
    join(root, ".factory"),
    join(base, "state"),
    join(base, "engine", "bin"),
  ])
    mkdirSync(d, { recursive: true });
  // The retro's workspace needs the installed guard.
  writeFileSync(join(base, "engine", "bin", "guard.mjs"), "");
  writeFileSync(join(fake, "gh"), FAKE_GH(base), { mode: 0o755 });
  writeFileSync(join(fake, "orca"), FAKE_ORCA(base), { mode: 0o755 });
  writeFileSync(join(fake, "kim"), "#!/bin/sh\necho '{}'\n", { mode: 0o755 });
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  writeFileSync(
    join(base, "prs.json"),
    JSON.stringify({
      42: {
        state: "MERGED",
        headRefOid: "1111111",
        statusCheckRollup: [],
        mergeCommit: { oid: "abcdef1" },
        mergeable: "UNKNOWN",
        body: "Does it.\n\nCloses #7\n\nFactory-Item: i7\n",
      },
    }),
  );
  writeFileSync(join(base, "issues.json"), JSON.stringify(issues));
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "retro-station",
  repo: "me/retro-station",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, "hidden"))} },
};
`,
  );
  const item = {
    ...newItem({
      id: "i7",
      kind: "change",
      title: "A thing",
      source: { issue: 7 },
    }),
    station: "merge",
    pr: 42,
    branch: "factory/i7",
    bounces: 1,
  };
  writeFileSync(
    join(base, "state", "state.json"),
    JSON.stringify({
      version: 1,
      items: { i7: item },
      ranking: [],
      line: "running",
      parallel: 1,
      kim: { id: "fac-x", cursor: 0 },
    }),
  );
  const env = {
    ...process.env,
    PATH: `${fake}:${process.env.PATH}`,
    FACTORY_ENGINE_HOME: join(base, "engine"),
    FACTORY_NO_RETRO: "1",
  };
  for (const k of ["HOME", "SHARED", "PROJECT", "REPO"])
    delete env[`FACTORY_${k}`];
  const log = (f) =>
    existsSync(join(base, f))
      ? readFileSync(join(base, f), "utf8")
          .trim()
          .split("\n")
          .map((l) => JSON.parse(l))
      : [];
  const state = () =>
    JSON.parse(readFileSync(join(base, "state", "state.json"), "utf8"));
  return {
    factory: (args) =>
      spawnSync(process.execPath, [FACTORY, ...args, "--project", root], {
        cwd: root,
        env,
        encoding: "utf8",
      }),
    state,
    item: (id = "i7") => state().items[id],
    launches: () =>
      log("orca.log").filter((a) => a[0] === "agent" && a[1] === "launch"),
  };
}

test("reconcile moves a merged item with trouble to retro, launches its retro once, and merges it once", () => {
  const p = project();
  const r = p.factory(["reconcile"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(p.item().station, "retro");
  assert.equal(p.launches().length, 1, r.stdout + r.stderr);
  assert.match(p.launches()[0].join(" "), /factory retro i7/);
  assert.ok(p.item().retro?.launchedAt);
  assert.equal(p.factory(["reconcile"]).status, 0);
  assert.equal(p.item().station, "retro");
  assert.equal(p.item().history.filter((h) => h.event === "merged").length, 1);
});

test("factory retro --action issue adds the filed fix to the line, and the item is done", () => {
  const p = project({
    issues: { 301: { title: "Merge main first", labels: [], body: EXAMPLES } },
  });
  assert.equal(p.factory(["reconcile"]).status, 0);
  const r = p.factory([
    "retro",
    "i7",
    "--cause",
    "stale-branch",
    "--issue",
    "301",
    "--fix",
    "Merge main first",
    "--action",
    "issue",
  ]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(p.item().station, "done", r.stdout + r.stderr);
  assert.deepEqual(p.item().retro.action, { kind: "issue", number: 301 });
  assert.equal(p.item().retro.cause, "stale-branch");
  assert.ok(p.item().retro.troubles.length);
  const fix = Object.values(p.state().items).find(
    (i) => i.source?.issue === 301,
  );
  assert.ok(fix, "the fix issue is an item");
});

test("a refused add holds the item at retro, naming the issue and the refusal", () => {
  const p = project({
    issues: { 301: { title: "Vague", labels: [], body: "Make it better." } },
  });
  assert.equal(p.factory(["reconcile"]).status, 0);
  const r = p.factory([
    "retro",
    "i7",
    "--cause",
    "stale-branch",
    "--issue",
    "301",
    "--action",
    "issue",
  ]);
  assert.equal(r.status, 0, r.stderr);
  const item = p.item();
  assert.equal(item.station, "retro");
  assert.equal(item.waiting.class, "spec");
  assert.match(item.waiting.reason, /fix #301 wasn't added to the line: /);
  assert.match(item.waiting.reason, /issue 301/);
  assert.equal(item.retro.cause, "stale-branch");
  assert.equal(
    Object.values(p.state().items).filter((i) => i.source?.issue === 301)
      .length,
    0,
  );
});

test("factory retro with no action moves the item to done and adds nothing", () => {
  const p = project();
  assert.equal(p.factory(["reconcile"]).status, 0);
  const r = p.factory(["retro", "i7", "--cause", "none"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(p.item().station, "done");
  assert.equal(p.item().retro.action, null);
  assert.equal(Object.keys(p.state().items).length, 1);
});

test("--action issue needs --issue", () => {
  const p = project();
  assert.equal(p.factory(["reconcile"]).status, 0);
  const r = p.factory(["retro", "i7", "--cause", "x", "--action", "issue"]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /--action issue needs --issue/);
  assert.equal(p.item().station, "retro");
});
