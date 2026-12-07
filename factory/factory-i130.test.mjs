// Issue #130, through the `factory` command: `factory add issue <n>` for an engine issue (kind
// factory) refuses one whose title shares a word with an unfinished item's title, unless the new
// issue's body names that item's issue (#N).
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

// The trouble's own titles: #49 (i49, at verify) and #96, filed while i49 was unfinished.
const I49_TITLE = "Factory: machine-wide slot pools for heavy commands";
const I96_TITLE =
  "Factory: a scenario run takes a browser slot only when it runs a browser";
const REFUSAL =
  'overlaps i49 (#49, at verify): shares "slot". Check each example against that item and origin/main, drop what it covers, then name #49 in the body.';

const item = (n, title, station, kind = "factory") => ({
  ...newItem({ id: `i${n}`, kind, title, source: { issue: n } }),
  station,
});

// A project without stages, its state holding the items given, and a stand-in `gh` answering
// `issue view` from the issues given (which a test may change between calls).
function setup({ items = {}, issues = [] } = {}) {
  const base = tmp("i130");
  const root = join(base, "repo");
  mkdirSync(join(root, ".factory"), { recursive: true });
  const git = (...a) =>
    execFileSync("git", a, {
      cwd: root,
      env: { ...process.env, ...GIT_ENV },
      stdio: "ignore",
    });
  git("init", "-q", "-b", "main");
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "onethirty",
  repo: "me/onethirty",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, "hidden"))} },
};
`,
  );
  git("add", ".");
  git("commit", "-q", "-m", "init");
  git("remote", "add", "origin", root);
  mkdirSync(join(base, "state"), { recursive: true });
  const stateFile = join(base, "state", "state.json");
  writeFileSync(
    stateFile,
    JSON.stringify({ version: 1, items, line: "running", parallel: 2 }),
  );
  const bin = join(base, "bin");
  mkdirSync(bin);
  const issuesFile = join(base, "issues.json");
  const setIssues = (x) => writeFileSync(issuesFile, JSON.stringify(x));
  setIssues(issues);
  writeFileSync(
    join(bin, "gh"),
    `#!/usr/bin/env node
if (process.argv[2] === "api" && process.argv[3] === "graphql") { console.log(JSON.stringify({ data: { repository: { issues: { nodes: [] }, issue: { number: 1, title: "", blockedBy: { nodes: [] } } } } })); process.exit(0); }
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
  return { factory, state, setIssues };
}

const issue = (number, title, body = "", labels = ["factory"]) => ({
  number,
  title,
  body: withExamples(body),
  labels: labels.map((name) => ({ name })),
});

const refused = (p, r, id) => {
  assert.notEqual(r.status, 0, `expected a refusal, got: ${r.stdout}`);
  assert.equal(p.state().items[id], undefined, `${id} was added`);
};
const added = (p, r, id) => {
  assert.equal(r.status, 0, r.stderr);
  assert.ok(p.state().items[id], `${id} wasn't added`);
};
// The refusal is said on a single line.
const refusalLine = (r) =>
  r.stderr.split("\n").find((l) => l.includes("overlaps")) ?? "";

test("the replay: #96 shares 'slot' with i49 at verify and doesn't name #49, so it is refused on one line", () => {
  const p = setup({
    items: { i49: item(49, I49_TITLE, "verify") },
    issues: [
      issue(
        96,
        I96_TITLE,
        "Example 1: a node-only scenario run takes no browser slot.",
      ),
    ],
  });
  const r = p.factory("add", "issue", "96", "--kind", "factory");
  refused(p, r, "i96");
  assert.ok(
    refusalLine(r).includes(REFUSAL),
    `refusal line was: ${refusalLine(r)}\nstderr: ${r.stderr}`,
  );
});

test("naming #49 in the body is enough to pass", () => {
  const p = setup({
    items: { i49: item(49, I49_TITLE, "verify") },
    issues: [
      issue(
        96,
        I96_TITLE,
        "Checked against #49: it covers example 1, dropped.\n\nExample 2: …",
      ),
    ],
  });
  added(p, p.factory("add", "issue", "96", "--kind", "factory"), "i96");
});

test("the second time: refused, then the body is edited to name #49 and the same add passes", () => {
  const p = setup({
    items: { i49: item(49, I49_TITLE, "verify") },
    issues: [issue(96, I96_TITLE, "Example 1.")],
  });
  refused(p, p.factory("add", "issue", "96", "--kind", "factory"), "i96");
  p.setIssues([issue(96, I96_TITLE, "Example 1. Set against #49.")]);
  added(p, p.factory("add", "issue", "96", "--kind", "factory"), "i96");
});

test("naming some other issue doesn't pass: the body must name the overlapping item's issue", () => {
  const p = setup({
    items: { i49: item(49, I49_TITLE, "verify") },
    issues: [issue(96, I96_TITLE, "Follows on from #50 and #81.")],
  });
  const r = p.factory("add", "issue", "96", "--kind", "factory");
  refused(p, r, "i96");
  assert.ok(refusalLine(r).includes(REFUSAL), r.stderr);
});

test("a plural matches its singular", () => {
  const p = setup({
    items: { i49: item(49, I49_TITLE, "verify") },
    issues: [issue(97, "Factory: browser slots are freed on a crash")],
  });
  const r = p.factory("add", "issue", "97", "--kind", "factory");
  refused(p, r, "i97");
  assert.match(
    refusalLine(r),
    /overlaps i49 \(#49, at verify\): shares "slots?"\. .*then name #49 in the body\./,
  );
});

test("the common words, and words under four letters, don't count as an overlap", () => {
  const p = setup({
    items: {
      i49: item(
        49,
        "Factory: an item's session only with that issue from into when, a run",
        "build",
      ),
    },
    issues: [
      issue(
        98,
        "Factory: the item session issue only when, with that, from into a new run",
      ),
    ],
  });
  added(p, p.factory("add", "issue", "98", "--kind", "factory"), "i98");
});

test("every unfinished station counts, queued through merge, and the refusal names the station", () => {
  for (const station of [
    "queued",
    "contract",
    "build",
    "verify",
    "ci",
    "ci-fix",
    "merge",
  ]) {
    const p = setup({
      items: { i49: item(49, I49_TITLE, station) },
      issues: [issue(96, I96_TITLE, "No mention.")],
    });
    const r = p.factory("add", "issue", "96", "--kind", "factory");
    refused(p, r, "i96");
    assert.ok(
      refusalLine(r).includes(
        `overlaps i49 (#49, at ${station}): shares "slot".`,
      ),
      `${station}: ${r.stderr}`,
    );
  }
});

test("a finished item (merged, waiting to deploy, done or dropped) doesn't count", () => {
  for (const station of ["deployable", "done", "dropped"]) {
    const p = setup({
      items: { i49: item(49, I49_TITLE, station) },
      issues: [issue(96, I96_TITLE, "No mention.")],
    });
    added(p, p.factory("add", "issue", "96", "--kind", "factory"), "i96");
  }
});

test("no unfinished items at all: an engine issue is added as before", () => {
  const p = setup({ issues: [issue(96, I96_TITLE, "Example 1.")] });
  added(p, p.factory("add", "issue", "96", "--kind", "factory"), "i96");
});

test("an issue labelled factory-fix is an engine issue too, and is checked without --kind", () => {
  const p = setup({
    items: { i49: item(49, I49_TITLE, "verify") },
    issues: [issue(96, I96_TITLE, "Example 1.", ["factory", "factory-fix"])],
  });
  const r = p.factory("add", "issue", "96");
  refused(p, r, "i96");
  assert.ok(refusalLine(r).includes(REFUSAL), r.stderr);
});

test("an issue that isn't an engine issue isn't checked", () => {
  const p = setup({
    items: { i49: item(49, I49_TITLE, "verify") },
    issues: [issue(96, I96_TITLE, "Example 1.")],
  });
  added(p, p.factory("add", "issue", "96", "--kind", "change"), "i96");
});

test("titles with no shared word pass", () => {
  const p = setup({
    items: { i49: item(49, I49_TITLE, "verify") },
    issues: [issue(99, "Factory: the retro names its model in the summary")],
  });
  added(p, p.factory("add", "issue", "99", "--kind", "factory"), "i99");
});
