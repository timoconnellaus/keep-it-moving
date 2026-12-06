// Issue #283, through the real `factory` command: the coordinator corrects an item's kind
// (`factory kind <id> <kind>`), logged in its history and the change log, without dropping it;
// `add issue` says the kind it chose.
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
import { decide } from "./guard.mjs";
import { loadProject } from "./project.mjs";
import { itemAt, withExamples } from "./test-helpers.mjs";

const ID = "i280";
const KIM = join(import.meta.dirname, "..");

// A change item at build, as i280 was: the issue carried `factory` but not `factory-fix`.
const changeItem = () => itemAt("build", { id: ID, item: { kind: "change" } });

const changes = (p) =>
  JSON.parse(p.factory(p.root, "changes", "--json")).filter(
    (c) => c.kind === "kind",
  );

test("the coordinator's kind change sets the kind, keeps the item, and says so in its history", () => {
  const p = changeItem();
  const before = p.state();
  const out = p.factory(p.root, "kind", ID, "factory");
  assert.match(out, /i280 kind change → factory/);
  const item = p.state();
  assert.equal(item.kind, "factory");
  assert.equal(item.station, before.station);
  assert.equal(item.worktree, before.worktree);
  const last = item.history.at(-1);
  assert.equal(last.event, "kind");
  assert.equal(last.detail, "kind change → factory (coordinator)");
  assert.equal(last.from, "change");
  assert.equal(last.to, "factory");
  assert.equal(last.by, "coordinator");
});

test("the kind change goes in changes.json, naming the item, the old kind and the new one", () => {
  const p = changeItem();
  p.factory(p.root, "kind", ID, "factory");
  const [c] = changes(p);
  assert.equal(c.text, "kind i280 change → factory");
  assert.equal(c.by, "coordinator");
  // The same kind again changes nothing and logs nothing.
  assert.match(p.factory(p.root, "kind", ID, "factory"), /already factory/);
  assert.equal(changes(p).length, 1);
});

test("a session in the item's workspace may not change its kind", () => {
  const p = changeItem();
  const r = p.run(p.work, "kind", ID, "factory");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /only the coordinator changes an item's kind/);
  assert.equal(p.state().kind, "change");
  assert.equal(changes(p).length, 0);
});

test("a kind that isn't one is refused, naming bug, change and factory", () => {
  const p = changeItem();
  const r = p.run(p.root, "kind", ID, "robot");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /bug, change or factory/);
  assert.equal(p.state().kind, "change");
});

test("an item that doesn't exist is refused", () => {
  const p = changeItem();
  const r = p.run(p.root, "kind", "i999", "factory");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /no item i999/);
});

test("after the change the guard lets its builder change the screen checks, and still refuses a change item's", async () => {
  const p = changeItem();
  p.factory(p.root, "kind", ID, "factory");
  const { screens, guard } = await loadProject(KIM);
  const rules = { checks: screens.checks, tests: guard.tests };
  const state = JSON.parse(
    readFileSync(join(p.dir, "state", "state.json"), "utf8"),
  );
  const edit = (cwd, f) => ({
    tool_name: "Edit",
    cwd,
    tool_input: { file_path: join(cwd, f) },
  });
  assert.equal(
    decide(edit(p.work, "e2e/factory-scene.ts"), state, "/nowhere", rules),
    null,
  );
  // i281, a change item, is still refused.
  state.items.i281 = {
    ...state.items[ID],
    id: "i281",
    kind: "change",
    worktree: "/w/i281",
  };
  assert.match(
    decide(edit("/w/i281", "e2e/factory-known.json"), state, "/nowhere", rules),
    /change only in a factory item/,
  );
});

test("a held item whose kind changed relaunches, after resolve, with a prompt naming its kind", () => {
  const p = changeItem();
  p.factory(
    p.work,
    "event",
    ID,
    "blocked",
    "--class",
    "factory",
    "--summary",
    "The guard refuses the screen checks.",
    "--prevent",
    "The right kind at intake.",
    "--detail",
    "a change item may not edit e2e/factory-scene.ts",
  );
  assert.ok(p.state().waiting);
  p.factory(p.root, "kind", ID, "factory");
  p.factory(p.root, "event", ID, "resolve", "--no-launch");
  assert.equal(p.state().kind, "factory");
  const l = JSON.parse(p.factory(p.root, "launch", ID, "--dry-run"));
  assert.equal(l.role, "builder");
  const prompt = l.args[l.args.indexOf("--prompt") + 1];
  assert.match(
    prompt,
    /This item's kind is factory: the coordinator changed it from change/,
  );
});

// `add issue` in a project with no stages, with a stand-in gh answering for one issue.
function addIssue(labels) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "i283-")));
  const root = join(base, "repo");
  const bin = join(base, "bin");
  mkdirSync(join(root, ".factory"), { recursive: true });
  mkdirSync(bin);
  mkdirSync(join(base, "state"));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "kind-test",
  repo: "me/kind-test",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, "hidden"))} },
};
`,
  );
  writeFileSync(
    join(base, "state", "state.json"),
    JSON.stringify({ version: 1, items: {}, ranking: [], line: "running" }),
  );
  const issue = {
    number: 280,
    title: "Scenes recorded",
    labels: labels.map((name) => ({ name })),
    body: withExamples("Records the scenes."),
  };
  writeFileSync(
    join(bin, "gh"),
    `#!/usr/bin/env node
const [a, b] = process.argv.slice(2);
if (a === "api") { console.log(JSON.stringify({ data: { repository: { issue: { number: 280, title: "", blockedBy: { nodes: [] } } } } })); process.exit(0); }
if (a === "issue" && b === "view") { console.log(${JSON.stringify(JSON.stringify(issue))}); process.exit(0); }
process.exit(1);
`,
  );
  chmodSync(join(bin, "gh"), 0o755);
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("FACTORY_")),
  );
  return spawnSync(
    process.execPath,
    [join(import.meta.dirname, "factory.mjs"), "add", "issue", "280"],
    {
      cwd: root,
      encoding: "utf8",
      env: {
        ...env,
        PATH: `${bin}:${process.env.PATH}`,
        HOME: base,
        FACTORY_PROJECT: root,
        FACTORY_ENGINE_HOME: join(base, "engine"),
        FACTORY_NO_RETRO: "1",
      },
    },
  );
}

test("add issue says the kind it chose", () => {
  const r = addIssue(["factory"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /added i280 as change/);
  const fix = addIssue(["factory", "factory-fix"]);
  assert.equal(fix.status, 0, fix.stderr);
  assert.match(fix.stdout, /added i280 as factory/);
});
