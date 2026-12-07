// Factory item i63: the contract writes interface.md, and contract-ok is refused without it.
//
// The hidden scenarios assume an interface (operation names and inputs) that the builder never
// sees. Now:
//
// - `factory event <id> contract-ok` is refused unless `<home>/scenarios/<id>/interface.md`
//   exists and isn't empty, and the refusal says what the file should hold;
// - its text goes into the builder's and the verifier's prompts, under "The interface the
//   examples assume", while the scenarios themselves stay hidden;
// - the project's role briefs (contract, builder, verifier) say how to use it.
//
// Each test drives the real `factory` command against a throwaway project: a git repository with
// a config, its state and hidden home in a temporary folder, and one item.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { newItem } from "./machine.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const ROLES = join(import.meta.dirname, "..", ".factory", "roles");
const ID = "i7";
const SECRET = "HIDDEN-SCENARIO-BODY-7f3a91";
const SCENARIO_MARK = "scenario-only-marker-c4e2";
const SCENARIO = `// ${SCENARIO_MARK}\nassert.equal(party.add({ name: "Ada" }).id, "${SECRET}");\n`;
const INTERFACE = [
  "# The interface the examples assume",
  "",
  "- `party.add({ name: string })` returns `{ id: string, name: string }`",
  "- `party.list()` returns the parties, newest first: `Array<{ id, name }>`",
  "- `POST /api/parties` with `{ name }` answers 201 with the party",
].join("\n");

const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), "factory-i63-")));

function gitIn(cwd) {
  return (...a) =>
    execFileSync("git", a, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
}

// A project with one item at `station`, its hidden scenarios written (manifest and one scenario
// file, whose targets carry factory-<id>), and, when `iface` is a string, its interface.md.
function project({ station, iface, item: extra = {} }) {
  const dir = tmp();
  const root = join(dir, "repo");
  const work = join(dir, "work");
  const state = join(dir, "state");
  const hidden = join(dir, "hidden");
  mkdirSync(join(root, ".factory", "roles"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "interface-md",
  repo: "me/interface-md",
  paths: { state: ${JSON.stringify(state)}, home: ${JSON.stringify(hidden)} },
};
`,
  );
  for (const r of ["contract", "builder", "verifier"])
    writeFileSync(join(root, ".factory", "roles", `${r}.md`), `# ${r}\n`);
  const rootGit = gitIn(root);
  rootGit("init", "-q", "-b", "main");
  rootGit("add", ".");
  rootGit(
    "-c",
    "user.email=f@x",
    "-c",
    "user.name=f",
    "commit",
    "-q",
    "-m",
    "start",
  );

  mkdirSync(work);
  const git = gitIn(work);
  git("init", "-q", "-b", `factory/${ID}`);
  git("config", "user.email", "f@x");
  git("config", "user.name", "f");
  writeFileSync(join(work, "app.js"), "built\n");
  git("add", ".");
  git("commit", "-q", "-m", "the build");

  const scen = join(hidden, "scenarios", ID);
  mkdirSync(scen, { recursive: true });
  writeFileSync(join(scen, "party.test.ts"), SCENARIO);
  writeFileSync(
    join(scen, "manifest.json"),
    JSON.stringify({
      files: [{ from: "party.test.ts", to: `tests/factory-${ID}.test.ts` }],
      commands: [
        `npx vitest run tests/factory-${ID}.test.ts --reporter=manifest-only-c4e2`,
      ],
    }),
  );
  const ifaceFile = join(scen, "interface.md");
  if (typeof iface === "string") writeFileSync(ifaceFile, iface);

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
      maxBuffer: 1 << 28,
    });
    return { status: r.status, output: `${r.stdout ?? ""}${r.stderr ?? ""}` };
  };
  const ok = (cwd, ...args) => {
    const r = factory(cwd, ...args);
    assert.equal(r.status, 0, `factory ${args.join(" ")}:\n${r.output}`);
    return r.output;
  };
  const refused = (cwd, ...args) => {
    const r = factory(cwd, ...args);
    assert.notEqual(
      r.status,
      0,
      `factory ${args.join(" ")} was not refused:\n${r.output}`,
    );
    return r.output;
  };
  const read = () =>
    JSON.parse(readFileSync(join(state, "state.json"), "utf8")).items[ID];
  // The prompt the station's session would be launched with (`factory launch --dry-run`).
  const prompt = () => {
    const out = ok(root, "launch", ID, "--dry-run");
    const l = JSON.parse(out);
    const at = l.args.indexOf("--prompt");
    assert.ok(at >= 0, `no --prompt in the launch:\n${out}`);
    return { role: l.role, text: l.args[at + 1] };
  };
  return {
    root,
    work,
    ifaceFile,
    ok,
    refused,
    read,
    prompt,
    writeInterface: (t) => writeFileSync(ifaceFile, t),
    removeInterface: () => rmSync(ifaceFile, { force: true }),
  };
}

const contractOk = [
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
];

// What the refusal must say: the file, and what goes in it.
function assertNamesInterface(out) {
  assert.match(out, /interface\.md/, out);
  assert.match(out, /\b(operations?|routes?|components?|commands?)\b/i, out);
  assert.match(out, /inputs/i, out);
  assert.match(out, /outputs/i, out);
}

// Each line of the interface is in the prompt, under its heading.
function assertCarriesInterface(text) {
  assert.match(text, /The interface the examples assume/, text);
  for (const line of INTERFACE.split("\n").filter((l) => l.trim()))
    assert.ok(text.includes(line), `the prompt is missing: ${line}\n\n${text}`);
}

// The scenarios' own contents never reach a prompt.
function assertNoScenario(text) {
  assert.ok(!text.includes(SECRET), `the prompt carries a scenario:\n${text}`);
  assert.ok(
    !text.includes(SCENARIO_MARK),
    `the prompt carries a scenario:\n${text}`,
  );
  assert.ok(
    !text.includes("manifest-only-c4e2"),
    `the prompt carries the manifest's commands:\n${text}`,
  );
}

// ---------------------------------------------------------------------------------------------

test("1. Given the contract's scenarios with no interface.md, when the contract sends contract-ok, then it is refused naming interface.md and what it holds (operations, routes, components or commands, with their inputs and outputs), and the item stays at the contract", () => {
  const p = project({ station: "contract" });
  const out = p.refused(p.work, ...contractOk);
  assertNamesInterface(out);
  assert.equal(p.read().station, "contract");
});

test("2. Given an interface.md that is empty, when the contract sends contract-ok, then it is refused the same way", () => {
  const p = project({ station: "contract", iface: "" });
  const out = p.refused(p.work, ...contractOk);
  assertNamesInterface(out);
  assert.equal(p.read().station, "contract");
});

test("3. Given an interface.md of only blank lines and spaces, when the contract sends contract-ok, then it is refused: it isn't empty in bytes, but holds nothing", () => {
  const p = project({ station: "contract", iface: "\n   \n\t\n" });
  const out = p.refused(p.work, ...contractOk);
  assertNamesInterface(out);
  assert.equal(p.read().station, "contract");
});

test("4. Given no interface.md, when the owner or coordinator sends contract-ok from outside the item's workspace, then it is refused too", () => {
  const p = project({ station: "contract" });
  const out = p.refused(p.root, ...contractOk);
  assertNamesInterface(out);
  assert.equal(p.read().station, "contract");
});

test("5. Given a refused contract-ok, when the contract then writes interface.md and sends contract-ok again, then it passes", () => {
  const p = project({ station: "contract" });
  p.refused(p.work, ...contractOk);
  p.writeInterface(INTERFACE);
  p.ok(p.work, ...contractOk);
  assert.equal(p.read().station, "build");
});

test("6. Given interface.md written, when the contract sends contract-ok, then it passes, the item goes to build, and the builder's prompt contains the interface's text under 'The interface the examples assume'", () => {
  const p = project({ station: "contract", iface: INTERFACE });
  p.ok(p.work, ...contractOk);
  assert.equal(p.read().station, "build");
  const { role, text } = p.prompt();
  assert.equal(role, "builder");
  assertCarriesInterface(text);
});

test("7. Given an item at verify with interface.md, when the verifier's session is launched, then its prompt contains the same text under the same heading", () => {
  const p = project({ station: "verify", iface: INTERFACE, item: { pr: 64 } });
  const { role, text } = p.prompt();
  assert.equal(role, "verifier");
  assertCarriesInterface(text);
});

test("8. Given the builder's and the verifier's prompts carrying the interface, then neither contains the scenarios' own contents or the manifest's commands", () => {
  const b = project({ station: "build", iface: INTERFACE });
  const v = project({ station: "verify", iface: INTERFACE, item: { pr: 64 } });
  for (const { text } of [b.prompt(), v.prompt()]) {
    assertCarriesInterface(text);
    assertNoScenario(text);
  }
});

test("9. Given the item sent back to the contract with scenarios-wrong and its interface.md gone, when the contract sends contract-ok, then it is refused; once interface.md is written again it goes straight back to verify", () => {
  const p = project({ station: "verify", iface: INTERFACE, item: { pr: 64 } });
  p.ok(
    p.work,
    "event",
    ID,
    "scenarios-wrong",
    "--detail",
    "scenario 2 asserts what the examples never agreed",
    "--summary",
    "A hidden scenario checks something the owner never agreed.",
    "--no-launch",
  );
  assert.equal(p.read().station, "contract");
  p.removeInterface();
  assertNamesInterface(p.refused(p.work, ...contractOk));
  assert.equal(p.read().station, "contract");
  p.writeInterface(INTERFACE);
  p.ok(p.work, ...contractOk);
  assert.equal(p.read().station, "verify");
});

test("10. Given the interface is changed at the contract, when the builder's session is launched again, then its prompt carries the new text, not the old", () => {
  const p = project({ station: "contract", iface: INTERFACE });
  p.writeInterface(
    `${INTERFACE}\n- \`party.remove(id: string)\` returns nothing`,
  );
  p.ok(p.work, ...contractOk);
  const { text } = p.prompt();
  assert.ok(
    text.includes("- `party.remove(id: string)` returns nothing"),
    text,
  );
});

test("11. Given this project's role briefs, then the contract's says to write interface.md, and the builder's and the verifier's say how to use the interface the examples assume", () => {
  const brief = (r) => readFileSync(join(ROLES, `${r}.md`), "utf8");
  assert.match(brief("contract"), /interface\.md/);
  assert.match(brief("builder"), /interface/i);
  assert.match(brief("verifier"), /interface/i);
});
