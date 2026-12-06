// Issue #130: `factory add issue` refuses an engine issue whose title overlaps an unfinished
// item, unless its body names that item's issue.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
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
import { titleWords, unnamedOverlap } from "./plan.mjs";
import { withExamples } from "./test-helpers.mjs";

// No blocked-by links (blockers.mjs).
const NO_LINKS = `if (process.argv[2] === "api" && process.argv[3] === "graphql") { console.log(JSON.stringify({ data: { repository: { issues: { nodes: [] }, issue: { number: 1, title: "", blockedBy: { nodes: [] } } } } })); process.exit(0); }\n`;

const FACTORY = join(import.meta.dirname, "factory.mjs");
const OLD = "Factory: machine-wide slot pools for heavy commands";
const NEW =
  "Factory: a scenario run takes a browser slot only when it runs a browser";
const item = (n, title, station = "verify") => ({
  ...newItem({ id: `i${n}`, kind: "factory", title, source: { issue: n } }),
  station,
});
const word = (a, b, body = "") =>
  unnamedOverlap(a, body, [item(49, b)])?.word ?? null;

test("the #96 replay: only 'slot' is shared with #49", () => {
  assert.equal(word(NEW, OLD), "slot");
});

test("a plural matches its singular, and the singular is said", () => {
  assert.equal(word("more slots", "one slot"), "slot");
  assert.equal(word("one slot", "more slots"), "slot");
  assert.equal(word("more slots", "other slots"), "slot");
  assert.equal(word("the boxes", "a box, boxes"), "box");
  assert.equal(word("two classes", "one class"), "class");
  assert.equal(word("old queries", "a query"), "query");
});

test("short words and the common ones, plural or not, don't count", () => {
  const common =
    "factory factories items sessions issues when only with that from into run the";
  assert.equal(word(common, common), null);
  assert.deepEqual(titleWords("Machine-wide: i49's POOLS"), [
    "machine",
    "wide",
    "pools",
  ]);
});

test("the body names the issue as #N, and only that number", () => {
  for (const body of ["#490", "#50", "49", ""])
    assert.equal(word(NEW, OLD, body), "slot", body);
  for (const body of ["#49", "see #49.", "(#49)"])
    assert.equal(word(NEW, OLD, body), null, body);
  const both = [item(49, OLD), item(50, "slot names")];
  assert.equal(unnamedOverlap(NEW, "#49", both).item.id, "i50");
});

function setup(issue, items) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "i130-")));
  const root = join(base, "repo");
  mkdirSync(join(root, ".factory"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default { name: "onethirty", repo: "me/onethirty", paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, "hidden"))} } };\n`,
  );
  mkdirSync(join(base, "state"));
  const stateFile = join(base, "state", "state.json");
  writeFileSync(
    stateFile,
    JSON.stringify({ version: 1, items, ranking: [], line: "running" }),
  );
  const bin = join(base, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "gh"),
    `#!/usr/bin/env node\n${NO_LINKS}console.log(${JSON.stringify(JSON.stringify(issue))});\n`,
  );
  chmodSync(join(bin, "gh"), 0o755);
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("FACTORY_")),
  );
  Object.assign(env, {
    PATH: `${bin}:${process.env.PATH}`,
    FACTORY_ENGINE_HOME: join(base, "engine"),
    FACTORY_NO_RETRO: "1",
  });
  const add = (...args) =>
    spawnSync(
      process.execPath,
      [FACTORY, "add", "issue", "96", ...args, "--project", root],
      { cwd: base, env, encoding: "utf8" },
    );
  const state = () => JSON.parse(readFileSync(stateFile, "utf8"));
  return { add, state };
}

const issue = (body = "", labels = ["factory-fix"]) => ({
  title: NEW,
  body: withExamples(body),
  labels: labels.map((name) => ({ name })),
});

test("an overlapping engine issue is refused on one line, and nothing is added", () => {
  for (const [labels, args] of [
    [["factory-fix"], []],
    [[], ["--kind", "factory"]],
  ]) {
    const p = setup(issue("", labels), { i49: item(49, OLD) });
    const r = p.add(...args);
    assert.notEqual(r.status, 0);
    assert.equal(
      r.stderr,
      'factory add: overlaps i49 (#49, at verify): shares "slot". Check each example against that item and origin/main, drop what it covers, then name #49 in the body.\n',
    );
    assert.deepEqual(Object.keys(p.state().items), ["i49"]);
  }
});

test("it is added when the body names the issue, the item is finished, or it isn't an engine issue", () => {
  for (const [body, labels, args, station] of [
    ["Not #49's work.", ["factory-fix"], [], "verify"],
    ["", ["factory-fix"], [], "deployable"],
    ["", ["factory-fix"], [], "done"],
    ["", ["factory-fix"], [], "dropped"],
    ["", [], [], "verify"],
    ["", ["factory-fix"], ["--kind", "change"], "verify"],
  ]) {
    const p = setup(issue(body, labels), { i49: item(49, OLD, station) });
    const r = p.add(...args);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^added i96 as (factory|change)\n^i96 /m);
    assert.ok(p.state().items.i96);
  }
});

test("adding an item again still says it is already one", () => {
  const p = setup(issue(), { i96: item(96, NEW, "queued") });
  assert.match(p.add().stderr, /i96 is already an item/);
});
