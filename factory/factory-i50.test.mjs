// Factory item i50: adding the hidden scenarios never overwrites a file the builder wrote.
//
// Composable OS s39-8: the contract's manifest put a scenario at the builder's own test file, and
// both the scenario run and the adoption after verify-pass copied over it, so the builder's tests
// never ran and were replaced in the PR. Now:
//
// - contract-ok refuses a manifest whose `to` doesn't carry the item's id (`factory-<id>` in the
//   file name);
// - adopting the scenarios (verify-pass) and running them (`factory scenarios`) refuse a `to` that
//   exists at the build's commit and isn't one of the item's own scenario files, leaving the
//   builder's file as it was;
// - re-adopting or re-running the item's own scenario files works as today.
//
// Each test drives the real `factory` command against a throwaway project: a git repository with
// a config, its state and hidden home in a temporary folder, and one item.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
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

const FACTORY = join(import.meta.dirname, "factory.mjs");
const ID = "i7";
const BUILDERS = "// the builder's own 15 tests\nconsole.log('builder');\n";
const SCENARIO = "// the hidden scenario\nconsole.log('scenario');\n";

const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), "factory-i50-")));

function gitIn(cwd) {
  return (...a) =>
    execFileSync("git", a, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
}

// A project with one item at `station`. Its workspace is a git repository on the item's branch
// with a bare origin; `build` maps a path to the text the builder committed there. `scenarios`
// maps each manifest target (`to`) to the scenario's text; `commands` are the manifest's.
function project({
  station,
  build = {},
  scenarios = {},
  commands = ["node -e 0"],
  item: extra = {},
}) {
  const dir = tmp();
  const root = join(dir, "repo");
  const work = join(dir, "work");
  const origin = join(dir, "origin.git");
  const state = join(dir, "state");
  const hidden = join(dir, "hidden");
  mkdirSync(join(root, ".factory", "roles"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "no-overwrite",
  repo: "me/no-overwrite",
  paths: { state: ${JSON.stringify(state)}, home: ${JSON.stringify(hidden)} },
};
`,
  );
  writeFileSync(join(root, ".factory", "roles", "contract.md"), "# contract\n");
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

  // The item's workspace: the build committed on its branch and pushed to its origin.
  execFileSync("git", ["init", "-q", "--bare", origin]);
  mkdirSync(work);
  const git = gitIn(work);
  git("init", "-q", "-b", `factory/${ID}`);
  git("config", "user.email", "f@x");
  git("config", "user.name", "f");
  git("remote", "add", "origin", origin);
  writeFileSync(join(work, "app.js"), "built\n");
  for (const [to, text] of Object.entries(build)) {
    mkdirSync(dirname(join(work, to)), { recursive: true });
    writeFileSync(join(work, to), text);
  }
  git("add", ".");
  git("commit", "-q", "-m", "the build");
  git("push", "-q", "origin", "HEAD");
  const head = git("rev-parse", "HEAD");

  writeScenarios(hidden, scenarios, commands);

  const item = {
    ...newItem({
      id: ID,
      kind: "factory",
      title: "No overwrite",
      source: { issue: 50 },
    }),
    station,
    worktree: work,
    branch: `factory/${ID}`,
    pr: 51,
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
  // Runs `factory`; returns its exit status and all it printed.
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
  const save = (patch) => {
    const file = join(state, "state.json");
    const all = JSON.parse(readFileSync(file, "utf8"));
    all.items[ID] = { ...all.items[ID], ...patch };
    writeFileSync(file, JSON.stringify(all));
  };
  const remoteHead = () =>
    execFileSync("git", ["rev-parse", `factory/${ID}`], {
      cwd: origin,
      encoding: "utf8",
    }).trim();
  return {
    dir,
    root,
    work,
    hidden,
    head,
    git,
    factory,
    ok,
    refused,
    read,
    save,
    remoteHead,
    writeScenarios: (s, c = commands) => writeScenarios(hidden, s, c),
  };
}

// The hidden scenarios: each file under its own name in the hidden home, and the manifest naming
// where each goes in the checkout.
function writeScenarios(hidden, scenarios, commands) {
  const dir = join(hidden, "scenarios", ID);
  mkdirSync(dir, { recursive: true });
  const files = Object.entries(scenarios).map(([to, text], n) => {
    const from = `s${n}-${to.split("/").at(-1)}`;
    writeFileSync(join(dir, from), text);
    return { from, to };
  });
  writeFileSync(
    join(dir, "manifest.json"),
    JSON.stringify({ files, commands }),
  );
  // The contract's interface.md, which contract-ok needs (i63).
  writeFileSync(
    join(dir, "interface.md"),
    "# Interface\n\n- `app.run(input)` returns the result.\n",
  );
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

// The verifier's verify-pass after a passing scenario run at the build's head.
function verifyPass(p) {
  p.save({ scenarioRun: { sha: p.git("rev-parse", "HEAD"), passed: true } });
  return p.factory(p.work, "event", ID, "verify-pass", "--no-launch");
}

// ---------------------------------------------------------------------------------------------
// contract-ok: every target carries the item's id

test("given a manifest with a target that doesn't carry the item's id, when the contract sends contract-ok, then it is refused naming the factory-<id> rule, and the item stays at the contract", () => {
  const p = project({
    station: "contract",
    scenarios: { "apps/x/test/foo.test.ts": SCENARIO },
  });
  const out = p.refused(p.work, ...contractOk);
  assert.match(out, /factory-i7/, out);
  assert.match(out, /apps\/x\/test\/foo\.test\.ts/, out);
  assert.equal(p.read().station, "contract");
});

test("given a manifest where one target carries the item's id and another doesn't, when the contract sends contract-ok, then it is refused naming the one that doesn't", () => {
  const p = project({
    station: "contract",
    scenarios: {
      "tests/factory-i7.test.ts": SCENARIO,
      "tests/jobs-billable.test.ts": SCENARIO,
    },
  });
  const out = p.refused(p.work, ...contractOk);
  assert.match(out, /factory-i7/, out);
  assert.match(out, /tests\/jobs-billable\.test\.ts/, out);
  assert.equal(p.read().station, "contract");
});

test("given a manifest whose every target carries factory-<id> in its file name, when the contract sends contract-ok, then it is accepted and the item goes to build", () => {
  const p = project({
    station: "contract",
    scenarios: {
      "tests/factory-i7.test.ts": SCENARIO,
      "e2e/factory-i7.spec.ts": SCENARIO,
      "factory/factory-i7-engine.test.mjs": SCENARIO,
    },
  });
  p.ok(p.work, ...contractOk);
  assert.equal(p.read().station, "build");
});

test("given an item sent back to the contract with scenarios-wrong, when the contract renames a scenario to a target without the item's id and sends contract-ok, then it is refused; with the id it goes straight back to verify", () => {
  const p = project({
    station: "verify",
    scenarios: { "tests/factory-i7.test.ts": SCENARIO },
  });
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
  p.writeScenarios({ "tests/billing.test.ts": SCENARIO });
  const out = p.refused(p.work, ...contractOk);
  assert.match(out, /factory-i7/, out);
  assert.match(out, /tests\/billing\.test\.ts/, out);
  assert.equal(p.read().station, "contract");
  p.writeScenarios({ "tests/factory-i7.test.ts": SCENARIO });
  p.ok(p.work, ...contractOk);
  assert.equal(p.read().station, "verify");
});

// ---------------------------------------------------------------------------------------------
// Adoption after verify-pass

test("given a scenario target the builder already wrote at the build's commit, when the verifier sends verify-pass, then the item is held for the factory naming the file (#301, example 6), and the builder's file and the branch are unchanged", () => {
  const target = "tests/factory-i7.test.mjs";
  const p = project({
    station: "verify",
    build: { [target]: BUILDERS },
    scenarios: { [target]: SCENARIO },
  });
  const r = verifyPass(p);
  assert.equal(r.status, 0, r.output);
  assert.equal(readFileSync(join(p.work, target), "utf8"), BUILDERS);
  assert.equal(p.git("rev-parse", "HEAD"), p.head);
  assert.equal(p.remoteHead(), p.head);
  assert.equal(p.git("show", `HEAD:${target}`), BUILDERS.trim());
  const i = p.read();
  assert.equal(i.station, "verify");
  assert.ok(!i.verdict?.scenariosAdded);
  assert.equal(i.waiting?.class, "factory");
  assert.ok(i.waiting.reason.includes(target), i.waiting.reason);
});

test("given two scenarios, the first new and the second at a file the builder wrote, when the verifier sends verify-pass, then nothing is committed or pushed, the builder's file is unchanged and the item is held for the factory", () => {
  const fresh = "tests/factory-i7.test.mjs";
  const taken = "tests/factory-i7-billing.test.mjs";
  const p = project({
    station: "verify",
    build: { [taken]: BUILDERS },
    scenarios: { [fresh]: SCENARIO, [taken]: SCENARIO },
  });
  const r = verifyPass(p);
  assert.equal(r.status, 0, r.output);
  assert.ok(p.read().waiting?.reason.includes(taken), r.output);
  assert.equal(readFileSync(join(p.work, taken), "utf8"), BUILDERS);
  assert.equal(p.git("rev-parse", "HEAD"), p.head);
  assert.equal(p.remoteHead(), p.head);
  assert.equal(p.read().station, "verify");
});

test("given scenario targets not in the build, when the verifier sends verify-pass, then the scenarios are committed and pushed as today", () => {
  const target = "tests/factory-i7.test.mjs";
  const p = project({
    station: "verify",
    scenarios: { [target]: SCENARIO },
  });
  const r = verifyPass(p);
  assert.equal(r.status, 0, r.output);
  const now = p.git("rev-parse", "HEAD");
  assert.notEqual(now, p.head);
  assert.equal(p.remoteHead(), now);
  assert.equal(
    p.git("diff", "--name-status", `${p.head}..${now}`),
    `A\t${target}`,
  );
  const i = p.read();
  assert.equal(i.station, "ci");
  assert.equal(i.verdict.sha, now);
  assert.deepEqual(i.scenarioFiles, [target]);
});

test("given the item's own scenario file already adopted into the PR, when the contract changes it and verify passes again, then it is re-adopted over its old copy as today", () => {
  const target = "tests/factory-i7.test.mjs";
  const OLD = "// the hidden scenario, first version\n";
  const p = project({
    station: "verify",
    build: { [target]: OLD },
    scenarios: { [target]: SCENARIO },
    item: { scenarioFiles: [target] },
  });
  const r = verifyPass(p);
  assert.equal(r.status, 0, r.output);
  const now = p.git("rev-parse", "HEAD");
  assert.notEqual(now, p.head);
  assert.equal(p.remoteHead(), now);
  assert.equal(readFileSync(join(p.work, target), "utf8"), SCENARIO);
  assert.equal(p.git("diff", "--name-only", `${p.head}..${now}`), target);
  assert.equal(p.read().station, "ci");
});

// ---------------------------------------------------------------------------------------------
// The scenario run (`factory scenarios`)

// The scenario run fetches the commit from the project's origin: point the project's checkout at
// the item's.
function runnable(p) {
  gitIn(p.root)("remote", "add", "origin", p.work);
  return () => p.factory(p.root, "scenarios", ID, "--sha", p.head);
}

test("given a scenario target the builder wrote at the commit being run, when the scenarios run, then the run is refused naming the file, and no passing run is recorded", () => {
  const target = "checks/factory-i7.mjs";
  const p = project({
    station: "verify",
    build: { [target]: BUILDERS },
    scenarios: { [target]: SCENARIO },
    commands: [`node ${target}`],
  });
  const r = runnable(p)();
  assert.notEqual(r.status, 0, `the run was not refused:\n${r.output}`);
  assert.ok(r.output.includes(target), r.output);
  assert.doesNotMatch(r.output, /^PASS at/m);
  assert.ok(!p.read().scenarioRun?.passed);
  assert.equal(p.git("show", `${p.head}:${target}`), BUILDERS.trim());
});

test("given the item's own scenario file already in the PR at the commit being run, when the scenarios run, then they run and pass as today", () => {
  const target = "checks/factory-i7.mjs";
  const p = project({
    station: "verify",
    build: {
      [target]: "// the hidden scenario, first version\nprocess.exit(1);\n",
    },
    scenarios: { [target]: SCENARIO },
    commands: [`node ${target}`],
    item: { scenarioFiles: [target] },
  });
  const r = runnable(p)();
  assert.equal(r.status, 0, r.output);
  assert.match(r.output, /PASS at/);
  assert.equal(p.read().scenarioRun.passed, true);
});

test("given scenario targets not in the commit being run, when the scenarios run, then they run and pass as today", () => {
  const target = "checks/factory-i7.mjs";
  const p = project({
    station: "verify",
    scenarios: { [target]: SCENARIO },
    commands: [`node ${target}`],
  });
  const r = runnable(p)();
  assert.equal(r.status, 0, r.output);
  assert.match(r.output, /PASS at/);
  assert.equal(p.read().scenarioRun.passed, true);
  assert.ok(!existsSync(join(p.work, target)));
});
