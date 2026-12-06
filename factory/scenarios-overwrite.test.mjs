// Issue #50: adding the hidden scenarios never overwrites a file the builder wrote. contract-ok
// refuses a manifest whose target doesn't carry the item's id (factory-<id>), and the adoption at
// verify-pass and the scenario run refuse a target the build already has that isn't one of the
// item's own scenario files, leaving the builder's file and the branch as they were.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { newItem } from "./machine.mjs";
import { runScenarios, targetProblem } from "./scenarios.mjs";
import { useProject } from "./store.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const BUILDERS = 'test("the builder\'s own", () => {});\n';

// A project with item i50 at `station`, its workspace a clone with an origin whose one commit is
// the build (`built`, path → text), and the hidden scenarios (`scenarios`, to → text).
function project(station, { built = {}, scenarios = {}, extra = {} } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "overwrite-")));
  const root = join(dir, "repo");
  const work = join(dir, "work");
  const origin = join(dir, "origin.git");
  const hidden = join(dir, "hidden");
  mkdirSync(join(root, ".factory"), { recursive: true });
  mkdirSync(work);
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "ow",
  repo: "me/ow",
  paths: { state: ${JSON.stringify(join(dir, "state"))}, home: ${JSON.stringify(hidden)} },
};
`,
  );
  const git = (cwd, ...a) =>
    execFileSync("git", a, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
  git(root, "init", "-q", "-b", "main");
  execFileSync("git", ["init", "-q", "--bare", origin]);
  git(work, "init", "-q", "-b", "factory/i50");
  git(work, "config", "user.email", "f@x");
  git(work, "config", "user.name", "f");
  git(work, "remote", "add", "origin", origin);
  for (const [to, text] of Object.entries({ "app.js": "built\n", ...built })) {
    mkdirSync(dirname(join(work, to)), { recursive: true });
    writeFileSync(join(work, to), text);
  }
  git(work, "add", ".");
  git(work, "commit", "-q", "-m", "the build");
  git(work, "push", "-q", "origin", "HEAD");
  const head = git(work, "rev-parse", "HEAD");
  const writeScenarios = (files) => {
    const d = join(hidden, "scenarios", "i50");
    mkdirSync(d, { recursive: true });
    for (const [to, text] of Object.entries(files))
      writeFileSync(join(d, to.split("/").at(-1)), text);
    writeFileSync(
      join(d, "manifest.json"),
      JSON.stringify({
        files: Object.keys(files).map((to) => ({
          from: to.split("/").at(-1),
          to,
        })),
        commands: ["true"],
      }),
    );
    // The contract's interface.md, which contract-ok needs (i63).
    writeFileSync(
      join(d, "interface.md"),
      "# Interface\n\n- `app.run(input)` returns the result.\n",
    );
  };
  writeScenarios(scenarios);
  const item = {
    ...newItem({
      id: "i50",
      kind: "factory",
      title: "Scenarios never overwrite",
      source: { issue: 50 },
    }),
    station,
    worktree: work,
    branch: "factory/i50",
    pr: 51,
    ...extra,
  };
  mkdirSync(join(dir, "state"), { recursive: true });
  const stateFile = join(dir, "state", "state.json");
  writeFileSync(stateFile, JSON.stringify({ items: { i50: item } }));
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("FACTORY_")) delete env[k];
  Object.assign(env, {
    FACTORY_PROJECT: root,
    FACTORY_ENGINE_HOME: join(dir, "engine"),
    FACTORY_NO_RETRO: "1",
    FACTORY_NO_PROOF: "1",
  });
  const factory = (cwd, ...args) =>
    execFileSync(process.execPath, [FACTORY, ...args], {
      cwd,
      env,
      encoding: "utf8",
      stdio: "pipe",
    });
  const refused = (cwd, ...args) => {
    try {
      factory(cwd, ...args);
    } catch (e) {
      return String(e.stderr);
    }
    assert.fail(`factory ${args.join(" ")} was not refused`);
  };
  const state = () => JSON.parse(readFileSync(stateFile, "utf8")).items.i50;
  const save = (patch) => {
    const all = JSON.parse(readFileSync(stateFile, "utf8"));
    all.items.i50 = { ...all.items.i50, ...patch };
    writeFileSync(stateFile, JSON.stringify(all));
  };
  const remoteHead = () => git(origin, "rev-parse", "factory/i50");
  // The verifier's pass at the build's head, after a passing scenario run there.
  const verifyPass = () => {
    save({ scenarioRun: { sha: head, passed: true } });
    return ["event", "i50", "verify-pass", "--no-launch"];
  };
  return {
    dir,
    root,
    work,
    hidden,
    head,
    git: (...a) => git(work, ...a),
    factory,
    refused,
    state,
    save,
    remoteHead,
    verifyPass,
    writeScenarios,
  };
}

test("targetProblem: a target is the item's when its file name carries factory-<id>", () => {
  const m = (...to) => ({ files: to.map((t) => ({ from: "x", to: t })) });
  assert.equal(targetProblem(m("tests/factory-i50.test.mjs"), "i50"), null);
  assert.equal(targetProblem(m("e2e/factory-i50-flow.spec.ts"), "i50"), null);
  assert.equal(targetProblem(m("test/factory-s91-2.test.ts"), "s91-2"), null);
  assert.match(
    targetProblem(m("apps/x/test/foo.test.ts"), "i50"),
    /factory-i50.*apps\/x\/test\/foo\.test\.ts/,
  );
  // Another item's id, or the id only in a folder's name, isn't the item's.
  assert.ok(targetProblem(m("tests/factory-i5.test.mjs"), "i50"));
  assert.ok(targetProblem(m("tests/factory-i500.test.mjs"), "i50"));
  assert.ok(targetProblem(m("factory-i50/foo.test.mjs"), "i50"));
});

test("contract-ok refuses a manifest with a target that isn't named factory-<id>", () => {
  const p = project("contract", {
    scenarios: { "apps/x/test/foo.test.ts": "s\n" },
  });
  assert.match(
    p.refused(p.work, "event", "i50", "contract-ok", "--no-launch"),
    /factory-i50.*apps\/x\/test\/foo\.test\.ts/,
  );
  assert.equal(p.state().station, "contract");
});

test("contract-ok after scenarios-wrong refuses one too, and takes the renamed manifest", () => {
  const p = project("verify", {
    scenarios: { "tests/factory-i50.test.mjs": "s\n" },
  });
  p.factory(
    p.work,
    "event",
    "i50",
    "scenarios-wrong",
    "--detail",
    "scenario 2 is wrong",
    "--no-launch",
  );
  p.writeScenarios({ "tests/foo.test.mjs": "s2\n" });
  assert.match(
    p.refused(p.work, "event", "i50", "contract-ok", "--no-launch"),
    /factory-i50/,
  );
  assert.equal(p.state().station, "contract");
  p.writeScenarios({ "tests/factory-i50.test.mjs": "s2\n" });
  p.factory(p.work, "event", "i50", "contract-ok", "--no-launch");
  assert.equal(p.state().station, "verify");
});

test("verify-pass holds for the factory on a target the build already has, leaving the builder's file and the branch untouched (#301, example 6)", () => {
  const p = project("verify", {
    built: { "tests/factory-i50.test.mjs": BUILDERS },
    scenarios: {
      "tests/factory-i50-new.test.mjs": "new\n",
      "tests/factory-i50.test.mjs": "hidden\n",
    },
  });
  p.factory(p.work, ...p.verifyPass());
  assert.equal(
    readFileSync(join(p.work, "tests/factory-i50.test.mjs"), "utf8"),
    BUILDERS,
  );
  assert.equal(p.git("status", "--porcelain"), "");
  assert.equal(p.git("rev-parse", "HEAD"), p.head);
  assert.equal(p.remoteHead(), p.head);
  const i = p.state();
  assert.equal(i.station, "verify");
  assert.equal(i.verdict ?? null, null);
  assert.equal(i.waiting?.class, "factory");
  const said = `${i.waiting.reason}\n${i.history.at(-1).detail ?? ""}`;
  assert.match(said, /tests\/factory-i50\.test\.mjs/);
  assert.match(said, /overwrite the builder's file/);
});

test("verify-pass adopts scenarios at new targets, as before", () => {
  const p = project("verify", {
    scenarios: { "tests/factory-i50.test.mjs": "hidden\n" },
  });
  p.factory(p.work, ...p.verifyPass());
  const i = p.state();
  assert.equal(i.station, "ci");
  assert.deepEqual(i.scenarioFiles, ["tests/factory-i50.test.mjs"]);
  assert.equal(p.remoteHead(), i.verdict.sha);
  assert.equal(
    p.git("diff", "--name-only", `${p.head}..${i.verdict.sha}`),
    "tests/factory-i50.test.mjs",
  );
});

test("a second adoption replaces the item's own adopted scenario file", () => {
  const p = project("verify", {
    scenarios: { "tests/factory-i50.test.mjs": "hidden\n" },
  });
  p.factory(p.work, ...p.verifyPass());
  const first = p.state().verdict.sha;
  p.save({ station: "verify", verdict: null });
  p.writeScenarios({ "tests/factory-i50.test.mjs": "fixed\n" });
  p.save({ scenarioRun: { sha: first, passed: true } });
  p.factory(p.work, "event", "i50", "verify-pass", "--no-launch");
  const i = p.state();
  assert.equal(i.station, "ci");
  assert.equal(
    readFileSync(join(p.work, "tests/factory-i50.test.mjs"), "utf8"),
    "fixed\n",
  );
  assert.equal(p.remoteHead(), i.verdict.sha);
});

test("the scenario run refuses a target the build already has, and runs new or adopted targets", () => {
  const p = project("verify", {
    built: { "tests/factory-i50.test.mjs": BUILDERS },
    scenarios: { "tests/factory-i50.test.mjs": "hidden\n" },
  });
  useProject({ home: p.hidden, state: join(p.dir, "state") });
  const engine = process.env.FACTORY_ENGINE_HOME;
  process.env.FACTORY_ENGINE_HOME = join(p.dir, "engine");
  try {
    const run = (own) =>
      runScenarios({ id: "i50", sha: p.head, repoRoot: p.work, own });
    assert.throws(() => run(), /factory-i50\.test\.mjs.*builder's file/);
    assert.equal(
      readFileSync(join(p.work, "tests/factory-i50.test.mjs"), "utf8"),
      BUILDERS,
    );
    // One of the item's own scenario files (adopted before) is replaced.
    assert.equal(run(["tests/factory-i50.test.mjs"]).passed, true);
    p.writeScenarios({ "tests/factory-i50-b.test.mjs": "hidden\n" });
    assert.equal(run().passed, true);
  } finally {
    if (engine === undefined) delete process.env.FACTORY_ENGINE_HOME;
    else process.env.FACTORY_ENGINE_HOME = engine;
  }
});
