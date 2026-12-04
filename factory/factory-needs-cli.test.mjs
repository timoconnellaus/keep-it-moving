// Issue #48, through the `factory` command: an issue whose Needs: line names a stage step not yet
// built isn't fed, next'd or started, shows what it waits on, and is fed once the step is built.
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

const FACTORY = join(import.meta.dirname, "factory.mjs");
const tmp = (name) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)));

const step = (id, state) => ({ id: String(id), text: `Step ${id}.`, state });
const STAGES = (state5) => [
  {
    stage: 89,
    name: "Trades",
    file: "docs/stages/89-trades.md",
    built: state5 === "built" ? 5 : 4,
    total: 6,
    inProgress: 0,
    next: [],
    steps: [
      step(1, "built"),
      step(2, "built"),
      step(3, "built"),
      step(4, "built"),
      step(5, state5),
      step(6, "not built"),
    ],
  },
];

const ISSUES = [
  {
    number: 720,
    title: "Parties' screens",
    labels: [{ name: "factory" }],
    body: "The parties' screens.\n\nNeeds: stage 89 step 5\n",
  },
];

// A project with stages (read from a JSON file the test changes), a stand-in `gh` that answers
// from the issues given, and a stand-in `orca`.
function setup({ issues = ISSUES, state5 = "not built", items = {} } = {}) {
  const base = tmp("i48");
  const root = join(base, "repo");
  mkdirSync(join(root, ".factory"), { recursive: true });
  const stagesFile = join(base, "stages.json");
  writeFileSync(stagesFile, JSON.stringify(STAGES(state5)));
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `import { readFileSync } from "node:fs";
export default {
  name: "fortyeight",
  repo: "me/fortyeight",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, "hidden"))} },
  stages: { read: () => JSON.parse(readFileSync(${JSON.stringify(stagesFile)}, "utf8")) },
};
`,
  );
  const git = (...a) => execFileSync("git", a, { cwd: root, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  git(
    "-c",
    "user.email=f@x",
    "-c",
    "user.name=f",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "start",
  );
  mkdirSync(join(base, "state"), { recursive: true });
  const stateFile = join(base, "state", "state.json");
  writeFileSync(
    stateFile,
    JSON.stringify({
      version: 1,
      items,
      ranking: [89],
      line: "running",
      parallel: 2,
    }),
  );
  const bin = join(base, "bin");
  mkdirSync(bin);
  const issuesFile = join(base, "issues.json");
  writeFileSync(issuesFile, JSON.stringify(issues));
  writeFileSync(
    join(bin, "gh"),
    `#!/usr/bin/env node
const issues = JSON.parse(require("node:fs").readFileSync(${JSON.stringify(issuesFile)}, "utf8"));
const [a, b, ...rest] = process.argv.slice(2);
const n = rest.find((x) => /^\\d+$/.test(x));
if (a === "issue" && b === "list") console.log(JSON.stringify(issues));
else if (a === "issue" && b === "view") console.log(JSON.stringify(issues.find((i) => i.number === Number(n))));
else process.exit(1);
`,
  );
  writeFileSync(join(bin, "orca"), `#!/bin/sh\necho '{}'\n`);
  chmodSync(join(bin, "gh"), 0o755);
  chmodSync(join(bin, "orca"), 0o755);
  // None of the factory's own variables from the session running the tests.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("FACTORY_")),
  );
  Object.assign(env, {
    PATH: `${bin}:${process.env.PATH}`,
    FACTORY_ENGINE_HOME: join(base, "engine"),
    FACTORY_NO_RETRO: "1",
  });
  const factory = (...args) =>
    spawnSync(process.execPath, [FACTORY, ...args, "--project", root], {
      cwd: base,
      env,
      encoding: "utf8",
    });
  const state = () => JSON.parse(readFileSync(stateFile, "utf8"));
  const build5 = () =>
    writeFileSync(stagesFile, JSON.stringify(STAGES("built")));
  return { factory, state, build5 };
}

const queued720 = (extra = {}) => ({
  i720: {
    ...newItem({
      id: "i720",
      kind: "change",
      title: "Parties' screens",
      source: { issue: 720 },
    }),
    ...extra,
  },
});

test("an open issue that needs an unbuilt step isn't fed, and the feed says what it waits on", () => {
  const p = setup();
  const r = p.factory("feed", "--dry-run");
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /would add and start i720/);
  assert.match(r.stdout, /i720 waits on 89\.5/);
  assert.deepEqual(p.state().items, {});
});

test("the same issue is fed once the step is built", () => {
  const p = setup();
  p.build5();
  const r = p.factory("feed", "--dry-run");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /would add and start i720/);
});

test("a queued issue item isn't named by next or started while it waits, and status shows it waiting", () => {
  const p = setup({ items: queued720() });
  const next = p.factory("next");
  assert.equal(next.status, 0, next.stderr);
  assert.match(
    next.stdout,
    /Nothing queued that can start \(i720 waits on 89\.5\)/,
  );
  const start = p.factory("start", "i720", "--dry-run");
  assert.notEqual(start.status, 0);
  assert.match(start.stderr, /i720 waits on 89\.5/);
  assert.equal(p.state().items.i720.station, "queued");
  const status = p.factory("status");
  assert.match(status.stdout, /i720 +waits on 89\.5 +Parties' screens/);
  // Its needs were read from the issue, once, and kept.
  assert.deepEqual(p.state().items.i720.needs, [
    { stage: 89, step: "5", raw: "89.5" },
  ]);
  const feed = p.factory("feed", "--dry-run");
  assert.doesNotMatch(feed.stdout, /would start i720/);
});

test("once the step is built, the queued item is next and feed starts it, with nobody re-adding it", () => {
  const p = setup({ items: queued720() });
  p.build5();
  assert.match(p.factory("next").stdout, /^i720 +queued/);
  assert.match(p.factory("feed", "--dry-run").stdout, /would start i720/);
});

test("queue shows a waiting issue as waiting", () => {
  const p = setup();
  const r = p.factory("queue");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /i720 .*\(waits on 89\.5\)/);
});

test("adding an issue keeps its needs; one naming a step no spec has is refused", () => {
  const p = setup({
    issues: [
      ...ISSUES,
      {
        number: 721,
        title: "Something else",
        labels: [{ name: "factory" }],
        body: "Needs: stage 89 step 9",
      },
    ],
  });
  const ok = p.factory("add", "issue", "720");
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /waits on 89\.5/);
  assert.deepEqual(p.state().items.i720.needs, [
    { stage: 89, step: "5", raw: "89.5" },
  ]);
  const bad = p.factory("add", "issue", "721");
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /needs 89\.9, which no spec has/);
  assert.equal(p.state().items.i721, undefined);
});
