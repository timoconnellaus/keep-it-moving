// Issue #136, through the `factory` command: a screens issue's `## Data` section says where each
// piece of data its page shows is, on origin/main or in the issue that will record it, or
// `factory add issue` (and `start`) refuses it.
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
import { withExamples } from "./test-helpers.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const tmp = (name) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)));
const GIT_ENV = {
  GIT_AUTHOR_NAME: "f",
  GIT_AUTHOR_EMAIL: "f@x",
  GIT_COMMITTER_NAME: "f",
  GIT_COMMITTER_EMAIL: "f@x",
};

const SCREENS = [{ name: "factory" }, { name: "screens" }];
const issue = (number, body, labels = SCREENS) => ({
  number,
  title: `Issue ${number}`,
  labels,
  body: withExamples(body),
});

// A project without stages whose origin's main has `factory/measures.mjs`; the installed checkout
// (`root`) is a clone of it. A stand-in `gh` answers from the issues given, and a stand-in `orca`.
function setup({ issues, items = {} }) {
  const base = tmp("i136");
  const origin = join(base, "origin.git");
  const upstream = join(base, "upstream");
  const root = join(base, "repo");
  const git = (cwd, ...a) =>
    execFileSync("git", a, {
      cwd,
      env: { ...process.env, ...GIT_ENV },
      stdio: "ignore",
    });
  git(base, "init", "-q", "--bare", "-b", "main", origin);
  git(base, "clone", "-q", origin, upstream);
  git(upstream, "checkout", "-q", "-B", "main");
  mkdirSync(join(upstream, ".factory"), { recursive: true });
  mkdirSync(join(upstream, "factory"), { recursive: true });
  writeFileSync(
    join(upstream, ".factory", "config.mjs"),
    `export default {
  name: "onethirtysix",
  repo: "me/onethirtysix",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, "hidden"))} },
};
`,
  );
  const push = (file, message) => {
    writeFileSync(join(upstream, file), "export {};\n");
    git(upstream, "add", "-A");
    git(upstream, "commit", "-q", "-m", message);
    git(upstream, "push", "-q", "origin", "main");
  };
  push("factory/measures.mjs", "measures");
  git(base, "clone", "-q", origin, root);
  mkdirSync(join(base, "state"), { recursive: true });
  const stateFile = join(base, "state", "state.json");
  writeFileSync(
    stateFile,
    JSON.stringify({ version: 1, items, line: "running", parallel: 2 }),
  );
  const bin = join(base, "bin");
  mkdirSync(bin);
  const issuesFile = join(base, "issues.json");
  writeFileSync(issuesFile, JSON.stringify(issues));
  writeFileSync(
    join(bin, "gh"),
    `#!/usr/bin/env node
if (process.argv[2] === "api" && process.argv[3] === "graphql") { console.log(JSON.stringify({ data: { repository: { issues: { nodes: [] }, issue: { number: 1, title: "", blockedBy: { nodes: [] } } } } })); process.exit(0); }
const issues = JSON.parse(require("node:fs").readFileSync(${JSON.stringify(issuesFile)}, "utf8"));
const [a, b, ...rest] = process.argv.slice(2);
const n = rest.find((x) => /^\\d+$/.test(x));
const found = issues.find((i) => i.number === Number(n));
if (a === "issue" && b === "list") console.log(JSON.stringify(issues));
else if (a === "issue" && b === "view" && found) console.log(JSON.stringify(found));
else { console.error("GraphQL: Could not resolve to an issue"); process.exit(1); }
`,
  );
  writeFileSync(join(bin, "orca"), `#!/bin/sh\necho '{}'\n`);
  chmodSync(join(bin, "gh"), 0o755);
  chmodSync(join(bin, "orca"), 0o755);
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
  return { factory, state, root, push };
}

const refused = (p, r, n) => {
  assert.notEqual(r.status, 0, r.stdout);
  assert.equal(p.state().items[`i${n}`], undefined);
};

// #59 as filed: a screens issue whose measuring is in prose, with no `## Data` section.
const I59 = `## The page
Overview: station time split into working / waiting for the owner / waiting for a slot, tokens by kind, model and rework, costs.

## Measurement this needs (most of it is new)
- station time split by what it waits on
- tokens by kind
- costs per item
- a change log
- actionable retro fixes
`;

test("a screens issue with no ## Data section (#59 as filed) is refused, asking for it", () => {
  const p = setup({ issues: [issue(59, I59)] });
  const r = p.factory("add", "issue", "59");
  refused(p, r, 59);
  assert.match(r.stderr, /## Data/);
});

test("a ## Data section with no list items is refused", () => {
  const p = setup({
    issues: [issue(60, "## Data\n\nTo follow.\n\n## Examples\n- one\n")],
  });
  const r = p.factory("add", "issue", "60");
  refused(p, r, 60);
  assert.match(r.stderr, /## Data/);
});

test("every line with neither ending is named, and the refusal says to file the work as its own item", () => {
  const p = setup({
    issues: [
      issue(
        61,
        "## Data\n- tokens by kind\n- station time — on main: factory/measures.mjs\n* costs per item\n",
      ),
    ],
  });
  const r = p.factory("add", "issue", "61");
  refused(p, r, 61);
  assert.match(r.stderr, /tokens by kind/);
  assert.match(r.stderr, /costs per item/);
  assert.doesNotMatch(r.stderr, /station time/);
  assert.match(r.stderr, /own item/);
});

test("a path that isn't on origin/main is refused, even when the checkout's working tree has it", () => {
  const p = setup({
    issues: [
      issue(
        62,
        "## Data\n- a: on main: factory/nope.mjs\n- b, on main: `factory/local.mjs`\n",
      ),
    ],
  });
  writeFileSync(join(p.root, "factory", "local.mjs"), "export {};\n");
  const r = p.factory("add", "issue", "62");
  refused(p, r, 62);
  assert.match(r.stderr, /factory\/nope\.mjs/);
  assert.match(r.stderr, /factory\/local\.mjs/);
  assert.match(r.stderr, /own item/);
});

test("a Needs: naming no issue, or the issue itself, is refused naming it", () => {
  const p = setup({
    issues: [
      issue(63, "## Data\n- tokens by kind: Needs: #999\n- cost: Needs: #63\n"),
    ],
  });
  const r = p.factory("add", "issue", "63");
  refused(p, r, 63);
  assert.match(r.stderr, /#999/);
  assert.match(r.stderr, /#63/);
});

test("a Needs: naming another issue is accepted, without waiting on it, and queued as today", () => {
  const p = setup({
    issues: [
      issue(64, "## Data\n- tokens by kind: Needs: #133\n"),
      issue(133, "Record tokens by kind.", [{ name: "factory" }]),
    ],
  });
  const r = p.factory("add", "issue", "64");
  assert.equal(r.status, 0, r.stderr);
  const item = p.state().items.i64;
  assert.equal(item.station, "queued");
  assert.equal(item.screens, true);
  assert.deepEqual(item.source, { issue: 64 });
  assert.deepEqual(item.needs, []);
});

test("every line on main (one merged since the checkout pulled) queues the item", () => {
  const p = setup({
    issues: [
      issue(
        65,
        "## Data\n- station time — on main: factory/measures.mjs\n- costs: on main: `factory/costs.mjs`\n\n## Examples\n- nothing: to check\n",
      ),
    ],
  });
  p.push("factory/costs.mjs", "costs merged");
  const r = p.factory("add", "issue", "65");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /i65/);
  assert.equal(p.state().items.i65.screens, true);
});

test("an issue without the screens label isn't checked", () => {
  const p = setup({ issues: [issue(66, I59, [{ name: "factory" }])] });
  const r = p.factory("add", "issue", "66");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(p.state().items.i66.screens, false);
});

test("start re-checks a queued screens issue and refuses it, even with --dry-run", () => {
  const items = {
    i67: newItem({
      id: "i67",
      kind: "change",
      title: "Issue 67",
      source: { issue: 67 },
      screens: true,
    }),
  };
  const p = setup({ issues: [issue(67, I59)], items });
  const r = p.factory("start", "i67", "--dry-run");
  assert.notEqual(r.status, 0, r.stdout);
  assert.match(r.stderr, /## Data/);
  assert.equal(p.state().items.i67.station, "queued");
});
