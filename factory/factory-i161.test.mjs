// Issue #161: contract-ok is refused when a line of map.md calls work optional, and the builder is
// told everything in the interface and the item is required.
//
// i134's contract wrote a requirement into interface.md, then its map.md called the same work
// "optionally" a slot span; the builder followed the map and left it out. Now a map.md line saying
// 'optionally', 'is optional', 'if time' or 'nice to have' (case ignored; not the bare word
// 'optional') refuses contract-ok, quoting the line; and the builder's map heading says nothing in
// the map makes any of the interface optional.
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

- \`slots.span(item)\` records a slot span while the line is full.
`;
const REQUIRED =
  "Everything in the interface and the item is required, whether or not a hidden scenario checks it; nothing in the map makes any of it optional.";
// i134's map line, as its contract wrote it.
const I134_LINE =
  "- factory/line.mjs noRoom / the heartbeat's start (cmd-queue.mjs): optionally a slot span for the item next to start while there is no room.";

const mapWith = (line) => `# Map

- factory/times.mjs: add the slot split (copy the idle split at times.mjs:40).
${line}
- Run \`npm run test:factory\` before built.
`;

function project(station, { map = null, extra = {} } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "factory-i161-")));
  const root = join(dir, "repo");
  const work = join(dir, "work");
  const state = join(dir, "state");
  const hidden = join(dir, "hidden");
  mkdirSync(join(root, ".factory", "roles"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "mapopt",
  repo: "me/mapopt",
  paths: { state: ${JSON.stringify(state)}, home: ${JSON.stringify(hidden)} },
};
`,
  );
  for (const r of ["contract", "builder", "verifier"])
    writeFileSync(join(root, ".factory", "roles", `${r}.md`), `# ${r}\n`);
  mkdirSync(work);

  const scen = join(hidden, "scenarios", ID);
  mkdirSync(scen, { recursive: true });
  writeFileSync(join(scen, "slots.test.mjs"), "// a scenario\n");
  writeFileSync(
    join(scen, "manifest.json"),
    JSON.stringify({
      files: [{ from: "slots.test.mjs", to: `tests/factory-${ID}.test.mjs` }],
      commands: ["node -e 0"],
    }),
  );
  writeFileSync(join(scen, "interface.md"), INTERFACE);
  if (map !== null) writeFileSync(join(scen, "map.md"), map);

  const item = {
    ...newItem({
      id: ID,
      kind: "factory",
      title: "Slot time",
      source: { issue: 161 },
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

// The refusal's own words: everything in interface.md is required, and the two ways out.
function assertRefused(p, r, line) {
  assert.notEqual(r.status, 0, r.output);
  assert.ok(r.output.includes(line.trim()), `quotes the line:\n${r.output}`);
  assert.match(r.output, /everything in interface\.md is required/i);
  assert.match(r.output, /drop the word/i);
  assert.match(r.output, /drop the behaviour from the interface/i);
  assert.equal(p.read().station, "contract");
}

test("given i134's map line calling the slot span 'optionally', when the contract sends contract-ok, then it is refused quoting the line, and the item stays at the contract", () => {
  const p = project("contract", { map: mapWith(I134_LINE) });
  assertRefused(p, contractOk(p), I134_LINE);
});

test("given a map line saying the work 'is optional', when the contract sends contract-ok, then it is refused quoting the line", () => {
  const line = "- The slot span for the next item is optional.";
  const p = project("contract", { map: mapWith(line) });
  assertRefused(p, contractOk(p), line);
});

test("given a map line saying 'if time', when the contract sends contract-ok, then it is refused quoting the line", () => {
  const line = "- If time, add the slot span in line.mjs noRoom.";
  const p = project("contract", { map: mapWith(line) });
  assertRefused(p, contractOk(p), line);
});

test("given a map line saying 'Nice To Have' in another case, when the contract sends contract-ok, then it is refused quoting the line (case ignored)", () => {
  const line = "- The slot span in noRoom: NICE TO HAVE.";
  const p = project("contract", { map: mapWith(line) });
  assertRefused(p, contractOk(p), line);
});

test("given 'OPTIONALLY' in capitals, when the contract sends contract-ok, then it is refused (case ignored)", () => {
  const line = "- OPTIONALLY record the span in cmd-queue.mjs.";
  const p = project("contract", { map: mapWith(line) });
  assertRefused(p, contractOk(p), line);
});

test("given a map using the bare word 'optional' for a flag and a field, when the contract sends contract-ok, then it passes and the item goes to build", () => {
  const p = project("contract", {
    map: mapWith(
      "- `--issue` is an optional flag; the span's `note` field stays optional in the type.",
    ),
  });
  const r = contractOk(p);
  assert.equal(r.status, 0, r.output);
  assert.equal(p.read().station, "build");
});

test("given no map.md, when the contract sends contract-ok, then it passes as before", () => {
  const p = project("contract");
  const r = contractOk(p);
  assert.equal(r.status, 0, r.output);
  assert.equal(p.read().station, "build");
});

test("given a refused map, when the contract drops the word and sends contract-ok again, then it passes", () => {
  const p = project("contract", { map: mapWith(I134_LINE) });
  assert.notEqual(contractOk(p).status, 0);
  writeFileSync(
    join(p.scen, "map.md"),
    mapWith(
      "- factory/line.mjs noRoom: a slot span for the item next to start while there is no room.",
    ),
  );
  const r = contractOk(p);
  assert.equal(r.status, 0, r.output);
  assert.equal(p.read().station, "build");
});

test("given an item called back by scenarios-wrong, when its map.md says 'nice to have', then contract-ok is refused; with the line fixed it returns to verify", () => {
  const p = project("verify", { extra: { pr: 9 } });
  const wrong = p.factory(
    p.work,
    "event",
    ID,
    "scenarios-wrong",
    "--summary",
    "A scenario frees the slot too early.",
    "--detail",
    "scenario 2 frees the slot on a timer",
    "--no-launch",
  );
  assert.equal(wrong.status, 0, wrong.output);
  const line = "- A second span for the retry would be nice to have.";
  writeFileSync(join(p.scen, "map.md"), mapWith(line));
  assertRefused(p, contractOk(p), line);
  writeFileSync(join(p.scen, "map.md"), mapWith("- No second span."));
  const ok = contractOk(p);
  assert.equal(ok.status, 0, ok.output);
  assert.equal(p.read().station, "verify");
});

test("given a map.md, when the builder is launched, then its prompt says everything in the interface and the item is required, beside the map", () => {
  const map = mapWith("- factory/line.mjs noRoom: the slot span.");
  const p = project("build", { map });
  const { role, text } = p.prompt();
  assert.equal(role, "builder");
  assert.ok(text.includes(REQUIRED), text);
  assert.ok(text.includes(map.trim()), text);
  // The sentence sits with the map: after the interface, before the map's own text.
  assert.ok(text.indexOf(REQUIRED) > text.indexOf(INTERFACE.trim()), text);
  assert.ok(text.indexOf(REQUIRED) < text.indexOf(map.trim()), text);
});
