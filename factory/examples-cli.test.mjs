// Issue #47, through the `factory` command: `factory add issue` and `factory start` refuse an
// issue without 5 to 15 well-formed examples (a given, a when and a then); a brief isn't checked.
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

const FACTORY = join(import.meta.dirname, "factory.mjs");

const examples = (k, from = 1) =>
  Array.from(
    { length: k },
    (_, i) =>
      `${i + from}. Given a party of ${i + from}, when they open the invoice, then it shows ${i + from} lines.`,
  ).join("\n");

// A project with no stages, a stand-in `gh` answering from an issues file the test can edit (as
// the owner edits an issue), and a stand-in `orca` that logs each call.
function setup(items = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "examples-cli-")));
  const root = join(base, "repo");
  mkdirSync(join(root, ".factory"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "examples",
  repo: "me/examples",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, "hidden"))} },
};
`,
  );
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root });
  mkdirSync(join(base, "state"), { recursive: true });
  const stateFile = join(base, "state", "state.json");
  writeFileSync(
    stateFile,
    JSON.stringify({ version: 1, items, line: "running", parallel: 2 }),
  );
  const bin = join(base, "bin");
  mkdirSync(bin);
  const issuesFile = join(base, "issues.json");
  const orcaLog = join(base, "orca.log");
  const setIssue = (number, body) => {
    const all = existsSync(issuesFile)
      ? JSON.parse(readFileSync(issuesFile, "utf8")).filter(
          (i) => i.number !== number,
        )
      : [];
    all.push({
      number,
      title: `Invoice lines ${number}`,
      state: "OPEN",
      labels: [{ name: "factory" }],
      body,
    });
    writeFileSync(issuesFile, JSON.stringify(all));
  };
  writeFileSync(issuesFile, "[]");
  writeFileSync(
    join(bin, "gh"),
    `#!/usr/bin/env node
if (process.argv[2] === "api" && process.argv[3] === "graphql") { console.log(JSON.stringify({ data: { repository: { issues: { nodes: [] }, issue: { number: 1, title: "", blockedBy: { nodes: [] } } } } })); process.exit(0); }
const issues = JSON.parse(require("node:fs").readFileSync(${JSON.stringify(issuesFile)}, "utf8"));
const [a, b, ...rest] = process.argv.slice(2);
const n = rest.find((x) => /^\\d+$/.test(x));
const one = issues.find((i) => i.number === Number(n));
if (a === "issue" && b === "list") console.log(JSON.stringify(issues));
else if (a === "issue" && b === "view" && one) console.log(JSON.stringify(one));
else { console.error("could not resolve to an issue " + n); process.exit(1); }
`,
  );
  writeFileSync(
    join(bin, "orca"),
    `#!/bin/sh\necho "$@" >> ${JSON.stringify(orcaLog)}\necho '{}'\n`,
  );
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
  const orcaCalls = () =>
    existsSync(orcaLog) ? readFileSync(orcaLog, "utf8") : "";
  return { base, factory, state, setIssue, orcaCalls };
}

const refusedAdd = (p, n, pattern) => {
  const r = p.factory("add", "issue", String(n));
  assert.notEqual(r.status, 0, r.stdout);
  assert.match(r.stderr, pattern);
  assert.equal(p.state().items[`i${n}`], undefined, `i${n} was added`);
};

test("add refuses an issue with no examples, 4, or 16, and adds nothing", () => {
  const p = setup();
  p.setIssue(34, "The floor is slow.\n\n## Fix\n\n1. Cache it.\n2. Show it.\n");
  refusedAdd(p, 34, /issue 34 has 0 examples; 5 to 15 .*intake/);
  p.setIssue(35, examples(4));
  refusedAdd(p, 35, /issue 35 has 4 examples; 5 to 15/);
  p.setIssue(36, examples(16));
  refusedAdd(p, 36, /issue 36 has 16 examples, too many.*split/);
});

test("add refuses an example without its when, naming it", () => {
  const p = setup();
  p.setIssue(
    40,
    examples(5).replace("party of 3, when they", "party of 3, and they"),
  );
  refusedAdd(p, 40, /issue 40's example 3 has no "when"/);
});

test("add takes 5 or 15 examples, numbered, bulleted or headings, as today", () => {
  const p = setup();
  p.setIssue(41, `Intro.\n\n${examples(5)}\n`);
  p.setIssue(42, examples(15));
  p.setIssue(
    43,
    examples(5)
      .split("\n")
      .map((l, i) =>
        i % 2 ? l.replace(/^\d+\. /, "- ") : `### ${l.replace(/^\d+\. /, "")}`,
      )
      .join("\n\n"),
  );
  for (const n of [41, 42, 43]) {
    const r = p.factory("add", "issue", String(n));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(p.state().items[`i${n}`].station, "queued");
  }
});

test("start refuses a queued issue whose examples don't pass, with or without --dry-run, then starts once edited", () => {
  const p = setup({
    i50: newItem({
      id: "i50",
      kind: "change",
      title: "Invoice lines 50",
      source: { issue: 50 },
    }),
  });
  p.setIssue(50, examples(4));
  for (const dry of [["--dry-run"], []]) {
    const r = p.factory("start", "i50", ...dry);
    assert.notEqual(r.status, 0, r.stdout);
    assert.match(r.stderr, /issue 50 has 4 examples; 5 to 15/);
    assert.equal(p.state().items.i50.station, "queued");
    assert.equal(p.orcaCalls(), "", "no workspace is made");
  }
  p.setIssue(50, examples(5));
  const r = p.factory("start", "i50", "--dry-run");
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stderr, /examples/);
});

test("start doesn't start an issue it can't read", () => {
  const p = setup({
    i51: newItem({
      id: "i51",
      kind: "change",
      title: "Invoice lines 51",
      source: { issue: 51 },
    }),
  });
  const r = p.factory("start", "i51", "--dry-run", "--no-gh");
  // With --no-gh (feed --no-gh) the issue isn't read, so the examples aren't checked.
  assert.equal(r.status, 0, r.stderr);
  const r2 = p.factory("start", "i51", "--dry-run");
  assert.notEqual(r2.status, 0, r2.stdout);
  assert.equal(p.state().items.i51.station, "queued");
});

test("a brief isn't checked for examples", () => {
  const p = setup();
  const file = join(p.base, "brief.md");
  writeFileSync(file, "Fix the leak. No examples here.\n");
  const r = p.factory(
    "add",
    "brief",
    "leak",
    "--title",
    "Fix the leak",
    "--file",
    file,
  );
  assert.equal(r.status, 0, r.stderr);
  assert.equal(p.state().items.leak.station, "queued");
});
