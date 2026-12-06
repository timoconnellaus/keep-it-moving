// Issue #63: the contract writes interface.md, and contract-ok is refused without it.
//
// The hidden scenarios assume an interface (operation names and inputs) the builder never saw, as
// in Composable OS s89-5's party.add and party.list. Now the contract writes
// <home>/scenarios/<item>/interface.md beside the manifest; contract-ok is refused while it is
// missing or empty, naming the file and what goes in it; and its text, never the scenarios, goes
// into the builder's and the verifier's prompts under "The interface the examples assume".
//
// Each test drives the real `factory` command against a throwaway project: a config, its state and
// hidden home in a temporary folder, and one item.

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

function project(station, { iface = INTERFACE, extra = {} } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "factory-i63-")));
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
  if (iface !== null) writeFileSync(join(scen, "interface.md"), iface);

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
    FACTORY_NO_PROOF: "1",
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

test("given no interface.md, when the contract sends contract-ok, then it is refused naming the file and what it holds, and the item stays at the contract", () => {
  const p = project("contract", { iface: null });
  const r = contractOk(p);
  assert.notEqual(r.status, 0, r.output);
  assert.match(r.output, /interface\.md/);
  assert.ok(r.output.includes(join(p.scen, "interface.md")), r.output);
  assert.match(r.output, /operation/);
  assert.match(r.output, /inputs and outputs/);
  assert.equal(p.read().station, "contract");
});

test("given an interface.md with only whitespace, when the contract sends contract-ok, then it is refused as empty", () => {
  const p = project("contract", { iface: "  \n\n\t\n" });
  const r = contractOk(p);
  assert.notEqual(r.status, 0, r.output);
  assert.match(r.output, /interface\.md is empty/);
  assert.equal(p.read().station, "contract");
});

test("given interface.md written, when the contract sends contract-ok, then it passes and the builder's prompt carries its text under the heading, without the scenarios", () => {
  const p = project("contract");
  const r = contractOk(p);
  assert.equal(r.status, 0, r.output);
  assert.equal(p.read().station, "build");
  const { role, text } = p.prompt();
  assert.equal(role, "builder");
  assert.match(text, /The interface the examples assume/);
  assert.ok(text.includes(INTERFACE.trim()), text);
  assert.ok(!text.includes("SECRET-SCENARIO-BODY"), text);
  assert.ok(!text.includes(p.scen), text);
});

test("given interface.md, when the verifier is launched, then its prompt carries the same text, without the scenarios", () => {
  const p = project("verify", { extra: { pr: 9 } });
  const { role, text } = p.prompt();
  assert.equal(role, "verifier");
  assert.match(text, /The interface the examples assume/);
  assert.ok(text.includes(INTERFACE.trim()), text);
  assert.ok(!text.includes("SECRET-SCENARIO-BODY"), text);
  assert.ok(!text.includes(p.scen), text);
});

test("given an item sent back to the contract by scenarios-wrong, when the interface.md is gone, then contract-ok is refused; written again, it returns to verify", () => {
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
  writeFileSync(join(p.scen, "interface.md"), "");
  const refused = contractOk(p);
  assert.notEqual(refused.status, 0, refused.output);
  assert.match(refused.output, /interface\.md/);
  assert.equal(p.read().station, "contract");
  writeFileSync(join(p.scen, "interface.md"), INTERFACE);
  const ok = contractOk(p);
  assert.equal(ok.status, 0, ok.output);
  assert.equal(p.read().station, "verify");
});

test("the contract's own prompt doesn't carry the interface (it writes it), nor does a builder's prompt with no interface.md", () => {
  const c = project("contract");
  assert.doesNotMatch(c.prompt().text, /The interface the examples assume/);
  const b = project("build", { iface: null });
  assert.doesNotMatch(b.prompt().text, /The interface the examples assume/);
});
