// Model by the work (models.mjs; README.md, "Models"), through the real `factory` command: the
// contract tags the item at contract-ok, the builder and its advisor come from the project's
// table, an item's own --builder wins, and CI fix rounds stop at the project's limit.
//
// The harness is factory-i63.test.mjs's: a throwaway project with one item.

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

const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), "factory-models-")));

function gitIn(cwd) {
  return (...a) =>
    execFileSync("git", a, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
}

// A project with one item at `station`, its hidden scenarios written (manifest and one scenario
// file, whose targets carry factory-<id>), and, when `iface` is a string, its interface.md.
function project({
  station,
  iface = INTERFACE,
  item: extra = {},
  config = "",
}) {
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
  ${config}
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
      source: { issue: 1 },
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
    launch: () => JSON.parse(ok(root, "launch", ID, "--dry-run")),
    writeInterface: (t) => writeFileSync(ifaceFile, t),
    removeInterface: () => rmSync(ifaceFile, { force: true }),
  };
}

const TABLE = `models: {
    roles: { builder: "opus", verifier: "opus" },
    byWork: {
      screens: { designer: "fable", design: "fable", builder: "opus" },
      risky: { builder: "opus" },
      routine: { builder: "sonnet", advisor: "opus", "ci-fixer": "haiku" },
      docs: { builder: "sonnet" },
    },
    bySize: { large: { builder: "opus" } },
  },
  ci: { fixRounds: 1 },`;
const tag = (kind, size) => ["--kind", kind, "--size", size];
const contractOk = (...more) => [
  "event",
  ID,
  "contract-ok",
  ...more,
  "--no-launch",
];

test("the contract's contract-ok needs the tag; routine work gets a Sonnet builder with Opus advice, in its launch, its prompt and status", () => {
  const p = project({ station: "contract", config: TABLE });
  const out = p.refused(p.work, ...contractOk());
  assert.match(out, /--kind is one of screens, risky, routine, docs/);
  assert.match(out, /risky: migrations, auth/);
  assert.equal(p.read().station, "contract");
  p.ok(p.work, ...contractOk(...tag("routine", "normal")));
  const i = p.read();
  assert.equal(i.station, "build");
  assert.deepEqual(i.work, { kind: "routine", size: "normal" });
  assert.equal(i.builderModel, "sonnet");
  assert.equal(i.advisorModel, "opus");
  const l = p.launch();
  assert.equal(l.model, "claude-sonnet-5-5");
  assert.equal(l.advisor, "claude-opus-5-5");
  assert.match(p.prompt().text, /You have an advisor \(opus/);
  assert.match(p.prompt().text, /before you send built/);
  assert.match(
    p.ok(p.root, "status", ID),
    /routine, normal: builder Sonnet with Opus advice/,
  );
});

test("a tag that isn't in the lists is refused, from the coordinator too; the coordinator may leave it out", () => {
  const p = project({ station: "contract", config: TABLE });
  assert.match(
    p.refused(p.root, ...contractOk(...tag("chores", "normal"))),
    /--kind is one of/,
  );
  p.ok(p.root, ...contractOk());
  const i = p.read();
  assert.equal(i.station, "build");
  assert.equal(i.work, undefined);
  assert.equal(p.launch().model, "claude-opus-5-5");
  assert.equal(p.launch().advisor, undefined);
});

test("large routine work raises the builder to Opus, with no advice; risky work keeps Opus", () => {
  const large = project({ station: "contract", config: TABLE });
  large.ok(large.work, ...contractOk(...tag("routine", "large")));
  assert.equal(large.read().builderModel, "opus");
  assert.equal(large.read().advisorModel, null);
  assert.match(
    large.ok(large.root, "status", ID),
    /routine, large: builder Opus\n/,
  );
  const risky = project({ station: "contract", config: TABLE });
  risky.ok(risky.work, ...contractOk(...tag("risky", "small")));
  assert.equal(risky.launch().model, "claude-opus-5-5");
});

test("an item's own --builder wins over the table", () => {
  const p = project({
    station: "contract",
    config: TABLE,
    item: { builderModel: "fable", builderPinned: true },
  });
  p.ok(p.work, ...contractOk(...tag("routine", "normal")));
  assert.equal(p.read().builderModel, "fable");
  assert.equal(p.read().advisorModel, null);
  assert.equal(p.launch().model, "claude-fable-5-2");
});

test("another station's model comes from the work's row: routine CI fixes on Haiku", () => {
  const p = project({
    station: "ci-fix",
    config: TABLE,
    item: { work: { kind: "routine", size: "normal" }, pr: 5 },
  });
  assert.equal(p.launch().model, "claude-haiku-5-5");
});

test("past the project's CI fix rounds the item is held for the coordinator, with no next fixer", () => {
  const p = project({
    station: "ci",
    config: TABLE,
    item: {
      pr: 5,
      ciFixes: 1,
      ciRounds: 1,
      verdict: { sha: "abc1234", model: "opus", at: "2026-12-04T00:00:00Z" },
    },
  });
  p.ok(
    p.root,
    "event",
    ID,
    "ci-failed",
    "--detail",
    "typecheck failed",
    "--no-launch",
  );
  const i = p.read();
  assert.equal(i.station, "ci");
  assert.equal(i.waiting.reason, "stuck: CI failed after 1 fix round");
  assert.equal(i.waiting.class, "factory");
});
