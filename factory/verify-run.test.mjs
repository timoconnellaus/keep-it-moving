// The engine runs the hidden scenarios before any verifier session (README.md, "Verify"):
// - a pass on a new build launches the verifier to review it, told the scenarios passed;
// - a fail launches a short judge (models.roles.judge) with the failure report;
// - a pass back from the contract on the build a verifier reviewed is verify-pass, no session;
// - a pass after a CI fix launches the re-verify (models.roles.reverify) on the diff since;
// - a run that couldn't start is retried once, then held as a factory problem, no session.
//
// Each test drives the real `factory` command against a throwaway project: a repository that is
// its own origin, an item whose workspace is a linked worktree, and `gh`, `orca` and `kim`
// stand-ins on the PATH. FACTORY_VERIFY_INLINE makes the run finish before the command returns.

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
import { apply, newItem, verifyEntry, verifyMode } from "./machine.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const ID = "i80";
const tmp = (name) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)));

const FAKE_GH = `
const fs = require("node:fs");
const args = process.argv.slice(2);
const data = JSON.parse(fs.readFileSync(process.env.FAKE_GH_FILE, "utf8"));
if (args[0] === "pr" && args[1] === "view")
  process.stdout.write(JSON.stringify({ number: 81, state: "OPEN", body: "The build.\\n\\nCloses #80\\n\\nFactory-Item: i80\\n", headRefOid: data.head, statusCheckRollup: [], mergeCommit: null, mergeable: "MERGEABLE" }) + "\\n");
else process.stdout.write("[]\\n");
`;
const FAKE_ORCA = `
require("node:fs").appendFileSync(process.env.FAKE_ORCA_LOG, JSON.stringify(process.argv.slice(2)) + "\\n");
process.stdout.write("{}\\n");
`;

function script(dir, name, body) {
  const file = join(dir, name);
  writeFileSync(file, `#!${process.execPath}\n${body}`);
  chmodSync(file, 0o755);
}
const git = (cwd, ...a) =>
  execFileSync("git", a, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
const commit = (cwd, message) => {
  git(
    cwd,
    "-c",
    "user.email=f@x",
    "-c",
    "user.name=f",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    message,
  );
  return git(cwd, "rev-parse", "HEAD");
};

// A project with one item at `station`. `scenario` is the scenario file's source (a node test),
// `config` more of the config's fields.
function project({ station = "build", item = {}, scenario, config = "" }) {
  const base = tmp("verify-run");
  const root = join(base, "repo");
  mkdirSync(join(root, ".factory", "roles"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "verify-run",
  repo: "me/verify-run",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, ".home"))} },
  ${config}
};
`,
  );
  writeFileSync(
    join(root, ".factory", "roles", "verifier.md"),
    "# Role: verifier\n",
  );
  git(root, "init", "-q", "-b", "main");
  git(root, "add", ".");
  commit(root, "start");
  git(root, "remote", "add", "origin", root);
  const work = join(base, "ws");
  git(root, "worktree", "add", "-q", "-b", `factory/${ID}`, work);
  const head = commit(work, "the build");

  const engine = join(base, "engine");
  mkdirSync(join(engine, "bin"), { recursive: true });
  writeFileSync(join(engine, "bin", "guard.mjs"), "// stand-in guard\n");
  const bin = join(base, "bin");
  mkdirSync(bin);
  script(bin, "gh", FAKE_GH);
  script(bin, "orca", FAKE_ORCA);
  script(bin, "kim", `process.stdout.write("{}\\n");`);
  const ghFile = join(base, "gh.json");
  writeFileSync(ghFile, JSON.stringify({ head }));
  const orcaLog = join(base, "orca.log");
  writeFileSync(orcaLog, "");

  const scen = join(base, ".home", "scenarios", ID);
  mkdirSync(scen, { recursive: true });
  writeFileSync(join(scen, "check.mjs"), scenario);
  writeFileSync(
    join(scen, "manifest.json"),
    JSON.stringify({
      files: [{ from: "check.mjs", to: `checks/factory-${ID}.mjs` }],
      commands: [`node checks/factory-${ID}.mjs`],
    }),
  );
  writeFileSync(
    join(scen, "interface.md"),
    "# Interface\n\n- `run()` returns ok.\n",
  );

  mkdirSync(join(base, "state"), { recursive: true });
  const it = {
    ...newItem({
      id: ID,
      kind: "change",
      title: "Verify first",
      source: { issue: 80 },
    }),
    station,
    branch: `factory/${ID}`,
    worktree: work,
    pr: 81,
    ...item,
  };
  writeFileSync(
    join(base, "state", "state.json"),
    JSON.stringify({
      version: 1,
      items: { [ID]: it },
      ranking: [],
      line: "running",
      parallel: 5,
      gates: {},
    }),
  );
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    FACTORY_ENGINE_HOME: engine,
    FACTORY_NO_RETRO: "1",
    FACTORY_NO_PROOF: "1",
    FACTORY_VERIFY_INLINE: "1",
    FAKE_GH_FILE: ghFile,
    FAKE_ORCA_LOG: orcaLog,
  };
  for (const k of [
    "FACTORY_HOME",
    "FACTORY_SHARED",
    "FACTORY_PROJECT",
    "FACTORY_REPO",
    "FACTORY_BOT",
  ])
    delete env[k];
  const p = {
    base,
    root,
    work,
    head,
    scen,
    run: (cwd, ...args) =>
      spawnSync(process.execPath, [FACTORY, ...args, "--project", root], {
        cwd,
        env,
        encoding: "utf8",
      }),
    item: () =>
      JSON.parse(readFileSync(join(base, "state", "state.json"), "utf8")).items[
        ID
      ],
    edit: (fn) => {
      const file = join(base, "state", "state.json");
      const s = JSON.parse(readFileSync(file, "utf8"));
      s.items[ID] = fn(s.items[ID]);
      writeFileSync(file, JSON.stringify(s, null, 2));
    },
    setHead: (sha) => writeFileSync(ghFile, JSON.stringify({ head: sha })),
    launches: () =>
      readFileSync(orcaLog, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l))
        .filter((a) => a[0] === "agent" && a[1] === "launch")
        .map((a) => ({
          model: a[a.indexOf("--model") + 1],
          prompt: a[a.indexOf("--prompt") + 1],
        })),
  };
  return p;
}
const ok = (r) => assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
// Plain scripts, not node:test files: a node --test run of these tests would skip a nested one.
const PASS = `console.log("ok: the list shows the client's name");\n`;
const FAIL = `console.log("FAIL the list shows the client's name: expected Ada, got raw-id-7");
process.exit(1);\n`;

test("1. Given a new build whose scenarios pass, when the builder sends built, then the engine runs them and launches the verifier to review, told they passed at the commit and not to run them again", () => {
  const p = project({ scenario: PASS });
  ok(p.run(p.work, "event", ID, "built", "--pr", "81"));
  const item = p.item();
  assert.equal(item.station, "verify");
  assert.equal(item.scenarioRun.sha, p.head);
  assert.equal(item.scenarioRun.passed, true);
  assert.equal(item.scenarioRun.by, "engine");
  const l = p.launches();
  assert.equal(l.length, 1);
  assert.equal(
    l[0].model,
    "claude-fable-5-2",
    "the review is the other model from the builder",
  );
  assert.match(
    l[0].prompt,
    new RegExp(`The hidden scenarios passed at ${p.head}`),
  );
  assert.match(l[0].prompt, /don't run `factory scenarios i80` yourself/);
  assert.match(l[0].prompt, /Your job is the review/);
  // The scenarios' own source never reaches the prompt.
  assert.doesNotMatch(l[0].prompt, /console\.log/);
});

test("2. Given a build whose scenarios fail, then the engine launches a short judge on Opus, handed the failure report and the interface, to choose verify-fail or scenarios-wrong", () => {
  const p = project({ scenario: FAIL });
  ok(p.run(p.work, "event", ID, "built", "--pr", "81"));
  const item = p.item();
  assert.equal(item.scenarioRun.passed, false);
  const l = p.launches();
  assert.equal(l.length, 1);
  assert.equal(l[0].model, "claude-opus-5-5");
  assert.match(l[0].prompt, /The hidden scenarios failed at/);
  assert.match(l[0].prompt, /the list shows the client's name/);
  assert.match(l[0].prompt, /verify-fail/);
  assert.match(l[0].prompt, /scenarios-wrong/);
  assert.match(l[0].prompt, /`run\(\)` returns ok/);
  assert.doesNotMatch(l[0].prompt, /Your job is the review/);
  // The judge can't pass a failed run.
  const r = p.run(p.work, "event", ID, "verify-pass", "--sha", p.head);
  assert.notEqual(r.status, 0);
});

test("3. Given models.roles.judge and models.roles.reverify in the config, then the judge runs on the judge's model", () => {
  const p = project({
    scenario: FAIL,
    config: `models: { roles: { judge: "sonnet", reverify: "haiku" } },`,
  });
  ok(p.run(p.work, "event", ID, "built", "--pr", "81"));
  assert.equal(p.launches()[0].model, "claude-sonnet-5-5");
});

test("4. Given the contract fixed the scenarios and the build is the one a verifier reviewed, when they pass, then verify-pass is recorded with no session", () => {
  const p = project({ station: "contract", scenario: PASS });
  // The scenarios were adopted into the PR at the reviewed commit, as after the first verify-pass.
  mkdirSync(join(p.work, "checks"));
  writeFileSync(join(p.work, "checks", `factory-${ID}.mjs`), PASS);
  git(p.work, "add", ".");
  const adopted = commit(
    p.work,
    `Factory ${ID}: the agreed scenarios as regression tests`,
  );
  p.setHead(adopted);
  p.edit((i) => ({
    ...i,
    contractReturn: "verify",
    verified: adopted,
    scenarioFiles: [`checks/factory-${ID}.mjs`],
  }));
  ok(p.run(p.root, "event", ID, "contract-ok", "--detail", "scenario fixed"));
  const item = p.item();
  assert.equal(item.station, "ci");
  assert.equal(item.verdict.sha, adopted);
  assert.equal(item.verdict.model, "engine");
  assert.equal(p.launches().length, 0, "a session was launched");
});

test("5. Given the contract fixed the scenarios and the build was never reviewed, when they pass, then the verifier reviews it", () => {
  const p = project({
    station: "contract",
    scenario: PASS,
    item: { contractReturn: "verify" },
  });
  ok(p.run(p.root, "event", ID, "contract-ok"));
  assert.equal(p.item().station, "verify");
  const l = p.launches();
  assert.equal(l.length, 1);
  assert.match(l[0].prompt, /Your job is the review/);
});

test("6. Given a CI fix after a reviewed build, when the scenarios pass, then the re-verify runs on Sonnet and reads only the diff since the reviewed commit", () => {
  const p = project({
    station: "ci-fix",
    scenario: PASS,
    item: { ciFixes: 1 },
  });
  p.edit((i) => ({ ...i, verdict: { sha: p.head, model: "fable", at: "x" } }));
  const fix = commit(p.work, "the CI fix");
  p.setHead(fix);
  ok(p.run(p.work, "event", ID, "fixed"));
  const item = p.item();
  assert.equal(item.verified, p.head);
  const l = p.launches();
  assert.equal(l.length, 1);
  assert.equal(l[0].model, "claude-sonnet-5-5");
  assert.match(l[0].prompt, new RegExp(`git diff ${p.head}\\.\\.${fix}`));
  assert.match(l[0].prompt, /Don't review the rest of the PR again/);
  assert.match(l[0].prompt, /may not edit tests/);
});

test("7. Given a checkout whose setup fails, then the run is tried once more and the item is held as a factory problem with the log's tail, and no session is launched", () => {
  const setupLog = join(tmp("setup"), "setup.log");
  const p = project({
    scenario: PASS,
    config: `scenarios: { setup: ${JSON.stringify(`echo setting up >> ${setupLog}; echo the registry is down; exit 3`)} },`,
  });
  ok(p.run(p.work, "event", ID, "built", "--pr", "81"));
  assert.equal(
    readFileSync(setupLog, "utf8").trim().split("\n").length,
    2,
    "not tried exactly twice",
  );
  const item = p.item();
  assert.equal(item.station, "verify");
  assert.equal(item.waiting.class, "factory");
  assert.match(item.waiting.reason, /couldn't start/);
  const held = item.history.at(-1);
  assert.match(held.detail, /the registry is down/);
  assert.equal(p.launches().length, 0);
});

test("8. Given an item at verify, when its session is launched without a mode, then the engine starts the scenario run, not a session; a dry run shows the review", () => {
  const p = project({ station: "verify", scenario: PASS });
  const dry = p.run(p.root, "launch", ID, "--dry-run");
  ok(dry);
  const l = JSON.parse(dry.stdout);
  assert.equal(l.role, "verifier");
  assert.equal(l.mode, "review");
  const judge = JSON.parse(
    p.run(p.root, "launch", ID, "--dry-run", "--mode", "judge").stdout,
  );
  assert.equal(judge.model, "claude-opus-5-5");
});

// The machine's part: what the engine does after a run.
const at = (station, history, extra = {}) => ({
  ...newItem({ id: "x", kind: "change", title: "t" }),
  station,
  history,
  ...extra,
});

test("verifyMode: judge on a fail, pass on the reviewed build back from the contract, reverify after a fix, review otherwise", () => {
  const h = (...events) =>
    events.map(([event, station]) => ({ at: "t", event, station }));
  const built = at("verify", h(["start", "contract"], ["built", "verify"]));
  assert.equal(verifyMode(built, { passed: false, sha: "aaaaaaa" }), "judge");
  assert.equal(verifyMode(built, { passed: true, sha: "aaaaaaa" }), "review");
  // A build after a bounce is reviewed again, though an older commit was.
  assert.equal(
    verifyMode(
      { ...built, verified: "aaaaaaa" },
      { passed: true, sha: "bbbbbbb" },
    ),
    "review",
  );
  const back = at(
    "verify",
    h(
      ["built", "verify"],
      ["scenarios-wrong", "contract"],
      ["contract-ok", "verify"],
    ),
    { verified: "aaaaaaa" },
  );
  assert.equal(verifyMode(back, { passed: true, sha: "aaaaaaa" }), "pass");
  assert.equal(verifyMode(back, { passed: true, sha: "bbbbbbb" }), "review");
  const fixed = at(
    "verify",
    h(
      ["ci-failed", "ci-fix"],
      ["fixed", "verify"],
      ["blocked", "verify"],
      ["resolve", "verify"],
    ),
    { verified: "aaaaaaa" },
  );
  assert.equal(verifyEntry(fixed), "fixed");
  assert.equal(verifyMode(fixed, { passed: true, sha: "bbbbbbb" }), "reverify");
  assert.equal(
    verifyMode(
      { ...fixed, verified: undefined },
      { passed: true, sha: "bbbbbbb" },
    ),
    "review",
  );
});

test("apply keeps the cleared verdict's commit as verified", () => {
  const item = at("ci-fix", [], {
    verdict: { sha: "aaaaaaa", model: "fable", at: "t" },
    ciFixes: 1,
  });
  const next = apply(item, { type: "fixed", sha: "bbbbbbb" });
  assert.equal(next.station, "verify");
  assert.equal(next.verdict, null);
  assert.equal(next.verified, "aaaaaaa");
  const wrong = apply(
    { ...item, station: "ci-fix" },
    { type: "scenarios-wrong" },
  );
  assert.equal(wrong.verified, "aaaaaaa");
});

// The project's typecheck after the scenarios (i52). The stand-in prints what `tc.json` says (tsc's
// lines) with its exit code, and notes each run in `tc.log`.
function withTypecheck(p, { lines = [], exit = 0 } = {}) {
  const tc = join(p.base, "tc.cjs");
  writeFileSync(
    tc,
    `const fs = require("node:fs");
fs.appendFileSync(${JSON.stringify(join(p.base, "tc.log"))}, "ran\\n");
const t = JSON.parse(fs.readFileSync(${JSON.stringify(join(p.base, "tc.json"))}, "utf8"));
process.stdout.write(t.lines.map((l) => l + "\\n").join(""));
process.exit(t.exit);
`,
  );
  const say = (t) => writeFileSync(join(p.base, "tc.json"), JSON.stringify(t));
  say({ lines, exit });
  const config = join(p.root, ".factory", "config.mjs");
  writeFileSync(
    config,
    readFileSync(config, "utf8").replace(
      "export default {",
      `export default {\n  commands: { typecheck: ${JSON.stringify(`node ${tc}`)} },`,
    ),
  );
  writeFileSync(
    join(p.root, ".factory", "roles", "contract.md"),
    "# Role: contract\n",
  );
  return {
    say,
    runs: () => {
      try {
        return readFileSync(join(p.base, "tc.log"), "utf8")
          .split("\n")
          .filter(Boolean).length;
      } catch {
        return 0;
      }
    },
  };
}
const SCENARIO_ERRORS = [
  `checks/factory-${ID}.mjs(3,7): error TS2322: Type 'string' is not assignable to type 'number'.`,
  `checks/factory-${ID}.mjs(9,1): error TS2304: Cannot find name 'party'.`,
];

test("Given scenarios that don't typecheck, then the engine sends them back to the contract itself, with every error, and launches the contract, no judge", () => {
  const p = project({ scenario: PASS });
  const tc = withTypecheck(p, {
    lines: [
      "src/app.ts(1,1): error TS2304: Cannot find name 'x'.",
      ...SCENARIO_ERRORS,
      "Found 3 errors.",
    ],
    exit: 2,
  });
  ok(p.run(p.work, "event", ID, "built", "--pr", "81"));
  assert.equal(tc.runs(), 1);
  const item = p.item();
  assert.equal(item.station, "contract");
  assert.equal(item.contractReturn, "verify");
  assert.equal(item.verdict ?? null, null);
  assert.equal(item.scenarioRun ?? null, null);
  const last = item.history.at(-1);
  assert.equal(last.event, "scenarios-wrong");
  assert.equal(last.by, "engine");
  assert.match(last.detail, /^The scenarios don't typecheck/);
  assert.match(last.detail, /The errors in the scenario files \(2\):/);
  for (const e of SCENARIO_ERRORS) assert.ok(last.detail.includes(e));
  const l = p.launches();
  assert.equal(l.length, 1);
  assert.match(l[0].prompt, /Why you were called: scenarios-wrong: /);
  assert.ok(l[0].prompt.includes(SCENARIO_ERRORS[1]));
  assert.match(l[0].prompt, /the engine's scenario run/);
  assert.doesNotMatch(l[0].prompt, /verify-fail/);
});

test("Given a typecheck that fails only on the build's files, then it is the build's failure: the judge is launched and the item stays at verify", () => {
  const p = project({ scenario: PASS });
  withTypecheck(p, {
    lines: ["src/app.ts(1,1): error TS2304: Cannot find name 'x'."],
    exit: 2,
  });
  ok(p.run(p.work, "event", ID, "built", "--pr", "81"));
  const item = p.item();
  assert.equal(item.station, "verify");
  assert.equal(item.scenarioRun.passed, false);
  assert.match(item.scenarioRun.failed, /tc\.cjs/);
  const report = readFileSync(item.scenarioRun.report, "utf8");
  assert.match(report, /^The step that failed: node .*tc\.cjs \(exit 2\)/);
  assert.match(report, /src\/app\.ts\(1,1\)/);
  const l = p.launches();
  assert.equal(l.length, 1);
  assert.match(l[0].prompt, /The hidden scenarios failed at/);
});

test("Given no commands.typecheck, or a scenario command that fails, then no typecheck runs", () => {
  const plain = project({ scenario: PASS });
  ok(plain.run(plain.work, "event", ID, "built", "--pr", "81"));
  assert.equal(plain.item().scenarioRun.passed, true);

  const p = project({ scenario: FAIL });
  const tc = withTypecheck(p, { lines: SCENARIO_ERRORS, exit: 2 });
  ok(p.run(p.work, "event", ID, "built", "--pr", "81"));
  assert.equal(tc.runs(), 0);
  assert.equal(p.item().station, "verify");
  assert.match(p.item().scenarioRun.failed, /node checks/);
});

test("Given the contract fixed the scenarios' types, when it sends contract-ok, then the item goes back to verify and the run, typecheck included, goes again", () => {
  const p = project({ scenario: PASS });
  const tc = withTypecheck(p, { lines: SCENARIO_ERRORS, exit: 2 });
  ok(p.run(p.work, "event", ID, "built", "--pr", "81"));
  assert.equal(p.item().station, "contract");
  tc.say({ lines: [], exit: 0 });
  ok(p.run(p.root, "event", ID, "contract-ok", "--detail", "types fixed"));
  assert.equal(tc.runs(), 2);
  const item = p.item();
  assert.equal(item.station, "verify");
  assert.equal(item.scenarioRun.passed, true);
  assert.equal(item.verdict ?? null, null);
  const l = p.launches();
  assert.equal(l.length, 2);
  assert.match(l[1].prompt, /Your job is the review/);
});
