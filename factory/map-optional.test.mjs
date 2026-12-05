// Issue #161: a map.md that calls part of the work optional weakens the interface (i134's builder
// read "optionally" and left a required behaviour out). contract-ok refuses such a map, and the
// builder is told that everything in the interface and the item is required. Each test drives the
// real `factory` command against a throwaway project.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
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
const ID = "i7";
const INTERFACE = `# The interface the examples assume

- \`party.add({ name, size })\` returns \`{ id, name, size }\`; a size under 1 is refused with "size must be at least 1".
- \`party.list()\` returns the parties, oldest first.
`;
const SCENARIO = "// SECRET-SCENARIO-BODY: party.add rejects size 0\n";

function project(station, { map = null, extra = {} } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "factory-map-")));
  const root = join(dir, "repo");
  const work = join(dir, "work");
  const state = join(dir, "state");
  const hidden = join(dir, "hidden");
  mkdirSync(join(root, ".factory", "roles"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "interface",
  repo: "me/interface",
  paths: { state: ${JSON.stringify(state)}, home: ${JSON.stringify(hidden)} },
};
`,
  );
  for (const r of ["contract", "builder", "verifier"])
    writeFileSync(join(root, ".factory", "roles", `${r}.md`), `# ${r}\n`);
  mkdirSync(work);

  const scen = join(hidden, "scenarios", ID);
  mkdirSync(scen, { recursive: true });
  writeFileSync(join(scen, "party.test.mjs"), SCENARIO);
  writeFileSync(
    join(scen, "manifest.json"),
    JSON.stringify({
      files: [{ from: "party.test.mjs", to: `tests/factory-${ID}.test.mjs` }],
      commands: ["node -e 0"],
    }),
  );
  writeFileSync(join(scen, "interface.md"), INTERFACE);
  if (map !== null) writeFileSync(join(scen, "map.md"), map);

  const item = {
    ...newItem({
      id: ID,
      kind: "factory",
      title: "Parties",
      source: { issue: 63 },
    }),
    station,
    worktree: work,
    branch: `factory/${ID}`,
    ...extra,
  };
  mkdirSync(state, { recursive: true });
  writeFileSync(
    join(state, "state.json"),
    JSON.stringify({ items: { [ID]: item } }),
  );

  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("FACTORY_")) delete env[k];
  Object.assign(env, {
    FACTORY_PROJECT: root,
    FACTORY_ENGINE_HOME: join(dir, "engine"),
    FACTORY_NO_RETRO: "1",
  });
  const factory = (cwd, ...args) => {
    const r = spawnSync(process.execPath, [FACTORY, ...args], {
      cwd,
      env,
      encoding: "utf8",
    });
    return { status: r.status, output: `${r.stdout ?? ""}${r.stderr ?? ""}` };
  };
  const read = () =>
    JSON.parse(readFileSync(join(state, "state.json"), "utf8")).items[ID];
  // The prompt the item's current session would be launched with.
  const prompt = () => {
    const r = factory(dir, "launch", ID, "--dry-run");
    assert.equal(r.status, 0, r.output);
    const l = JSON.parse(r.output);
    return { role: l.role, text: l.args[l.args.indexOf("--prompt") + 1] };
  };
  return { dir, work, scen, factory, read, prompt };
}

const contractOk = (p) =>
  p.factory(
    p.work,
    "event",
    ID,
    "contract-ok",
    "--detail",
    "3 scenarios",
    "--kind",
    "routine",
    "--size",
    "normal",
    "--no-launch",
  );

const REQUIRED =
  "Everything in the interface and the item is required, whether or not a hidden scenario checks it; nothing in the map makes any of it optional.";
const mapSaying = (line) =>
  `# Map\n\n- \`party.mjs\`: add the store.\n${line}\n`;

function assertRefused(p, line) {
  const r = contractOk(p);
  assert.notEqual(r.status, 0, r.output);
  assert.ok(r.output.includes(line.trim()), r.output);
  assert.match(r.output, /everything in interface\.md is required/);
  assert.match(r.output, /drop the word/);
  assert.match(r.output, /drop the behaviour from the interface/);
  assert.equal(p.read().station, "contract");
}

for (const line of [
  "  - heartbeat: optionally a slot span for the next item.  ",
  "- The sort order IS OPTIONAL.",
  "- Add a cache If Time allows.",
  "- Nice to have: a count in the list.",
])
  test(`a map line calling work optional refuses contract-ok: ${line.trim()}`, () => {
    assertRefused(project("contract", { map: mapSaying(line) }), line);
  });

for (const line of [
  "- add an optional flag; the field stays optional.",
  "- this optional field is kept.",
  "- fail if timeout passes.",
])
  test(`a map line that calls no work optional passes: ${line}`, () => {
    const p = project("contract", { map: mapSaying(line) });
    const r = contractOk(p);
    assert.equal(r.status, 0, r.output);
    assert.equal(p.read().station, "build");
  });

test("given no map.md, contract-ok passes and the builder's prompt says nothing of a map", () => {
  const p = project("contract");
  const r = contractOk(p);
  assert.equal(r.status, 0, r.output);
  assert.ok(!p.prompt().text.includes(REQUIRED));
});

test("given a map, the builder's prompt says everything is required, after the interface and before the map", () => {
  const p = project("build", { map: mapSaying("- run the tests.") });
  const { text } = p.prompt();
  const at = [INTERFACE.trim(), REQUIRED, "- run the tests."].map((s) =>
    text.indexOf(s),
  );
  assert.ok(at[0] >= 0 && at[0] < at[1] && at[1] < at[2], `${at}\n${text}`);
});

test("given an item sent back by scenarios-wrong, a map calling work optional refuses contract-ok until the word is dropped", () => {
  const p = project("verify", { extra: { pr: 9 } });
  const wrong = p.factory(
    p.work,
    "event",
    ID,
    "scenarios-wrong",
    "--summary",
    "A scenario calls the wrong name.",
    "--detail",
    "scenario 2 calls party.create",
    "--no-launch",
  );
  assert.equal(wrong.status, 0, wrong.output);
  const line = "- optionally sort the list.";
  writeFileSync(join(p.scen, "map.md"), mapSaying(line));
  assertRefused(p, line);
  writeFileSync(join(p.scen, "map.md"), mapSaying("- sort the list."));
  const ok = contractOk(p);
  assert.equal(ok.status, 0, ok.output);
  assert.equal(p.read().station, "verify");
});
