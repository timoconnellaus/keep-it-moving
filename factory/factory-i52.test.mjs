// i52: the scenario run typechecks the scenarios with the project's `commands.typecheck`, once the
// manifest's commands pass, and an error in a scenario file is the contract's fault: the run says
// so, listing every such error (file and line), and the engine's run at verify sends the item back
// to the contract before any verdict or adoption. An error only in the builder's files fails the run
// as the builder's, as today. A project with no `commands.typecheck` runs no typecheck.
//
// Each test drives the real `factory` command against a throwaway project: a repository that is
// its own origin, an item whose workspace is a linked worktree, and `gh`, `orca` and `kim`
// stand-ins on the PATH. The project's typecheck is a stand-in for tsc (`tc.mjs`, committed on
// main): every line marked `TYPE-ERROR TS<code>: <message>` is a type error there, printed as tsc
// prints one (`<file>(<line>,<col>): error TS<code>: <message>`, exit 2), and each run is logged.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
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
const ID = "i52";
const tmp = (name) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)));

const FAKE_GH = `
const fs = require("node:fs");
const args = process.argv.slice(2);
const data = JSON.parse(fs.readFileSync(process.env.FAKE_GH_FILE, "utf8"));
if (args[0] === "pr" && args[1] === "view")
  process.stdout.write(JSON.stringify({ number: 53, state: "OPEN", body: "The build.\\n\\nCloses #52\\n\\nFactory-Item: i52\\n", headRefOid: data.head, statusCheckRollup: [], mergeCommit: null, mergeable: "MERGEABLE" }) + "\\n");
else process.stdout.write("[]\\n");
`;
const FAKE_ORCA = `
require("node:fs").appendFileSync(process.env.FAKE_ORCA_LOG, JSON.stringify(process.argv.slice(2)) + "\\n");
process.stdout.write("{}\\n");
`;

// The stand-in for tsc, committed on main so every checkout has it. Its first argument is the log
// each run appends to.
const TC = `import { appendFileSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
if (process.argv[2]) appendFileSync(process.argv[2], "ran\\n");
const errors = [];
const mark = /TYPE-ERROR (TS[0-9]+): (.*)$/;
const walk = (d) => {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    if (e.name === ".git" || e.name === "node_modules" || e.name === "tc.mjs") continue;
    const f = join(d, e.name);
    if (e.isDirectory()) walk(f);
    else if (/\\.m?[jt]s$/.test(e.name))
      readFileSync(f, "utf8").split("\\n").forEach((l, n) => {
        const m = mark.exec(l);
        if (m) errors.push(relative(".", f) + "(" + (n + 1) + "," + (l.indexOf("TYPE-ERROR") + 1) + "): error " + m[1] + ": " + m[2]);
      });
  }
};
walk(".");
for (const e of errors) console.log(e);
if (errors.length) {
  console.log("\\nFound " + errors.length + " error" + (errors.length > 1 ? "s" : "") + ".");
  process.exit(2);
}
`;

function script(dir, name, body) {
  const file = join(dir, name);
  writeFileSync(file, `#!${process.execPath}\n${body}`);
  chmodSync(file, 0o755);
}
const git = (cwd, ...a) =>
  execFileSync("git", a, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
const commit = (cwd, message) => {
  git(cwd, "add", "-A");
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

// Scenarios: plain scripts the manifest runs with node, each printing its example. One that "has a
// type error" runs fine under node; only the typecheck sees the marked line.
const PASSING = (n) => `console.log("ok: agreed example ${n}");\n`;
const MISTYPED = (n, line, code, message) =>
  [
    ...Array.from({ length: line - 1 }, (_, k) =>
      k === 0 ? `// scenario ${n}` : `const step${k} = ${k};`,
    ),
    `const label = "Gym"; // TYPE-ERROR ${code}: ${message}`,
    `console.log("ok: agreed example ${n}", label);`,
    "",
  ].join("\n");
const FAILING = `console.log("FAIL agreed example 1: expected Ada, got raw-id-7");
process.exit(1);\n`;

// A project with one item at `station`. `scenarios` maps each scenario's place in the checkout
// (`to`) to its source; `build` maps the builder's files to their source; `typecheck` is whether the
// config names the stand-in as `commands.typecheck`.
function project({
  station = "build",
  scenarios,
  build = { "src/app.mjs": "export const built = true;\n" },
  typecheck = true,
  item = {},
}) {
  const base = tmp("i52");
  const root = join(base, "repo");
  const tcLog = join(base, "typecheck.log");
  mkdirSync(join(root, ".factory", "roles"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "scenario-typecheck",
  repo: "me/scenario-typecheck",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, ".home"))} },
  ${typecheck ? `commands: { typecheck: ${JSON.stringify(`node tc.mjs ${tcLog}`)} },` : ""}
};
`,
  );
  for (const r of ["verifier", "contract"])
    writeFileSync(join(root, ".factory", "roles", `${r}.md`), `# Role: ${r}\n`);
  writeFileSync(join(root, "tc.mjs"), TC);
  git(root, "init", "-q", "-b", "main");
  commit(root, "start");
  git(root, "remote", "add", "origin", root);
  const work = join(base, "ws");
  git(root, "worktree", "add", "-q", "-b", `factory/${ID}`, work);
  for (const [to, text] of Object.entries(build)) {
    mkdirSync(dirname(join(work, to)), { recursive: true });
    writeFileSync(join(work, to), text);
  }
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
  const from = (to) => to.split("/").at(-1);
  const writeScenario = (to, text) => writeFileSync(join(scen, from(to)), text);
  for (const [to, text] of Object.entries(scenarios)) writeScenario(to, text);
  writeFileSync(
    join(scen, "manifest.json"),
    JSON.stringify({
      files: Object.keys(scenarios).map((to) => ({ from: from(to), to })),
      commands: Object.keys(scenarios).map((to) => `node ${to}`),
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
      title: "Typecheck the scenarios",
      source: { issue: 52 },
    }),
    station,
    branch: `factory/${ID}`,
    worktree: work,
    pr: 53,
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
  return {
    base,
    root,
    work,
    head,
    writeScenario,
    run: (cwd, ...args) =>
      spawnSync(process.execPath, [FACTORY, ...args, "--project", root], {
        cwd,
        env,
        encoding: "utf8",
      }),
    // `factory scenarios` at the build's commit, as the contract and the verifier run it.
    scenarios: () =>
      spawnSync(
        process.execPath,
        [FACTORY, "scenarios", ID, "--sha", head, "--project", root],
        { cwd: root, env, encoding: "utf8" },
      ),
    item: () =>
      JSON.parse(readFileSync(join(base, "state", "state.json"), "utf8")).items[
        ID
      ],
    typechecks: () =>
      existsSync(tcLog)
        ? readFileSync(tcLog, "utf8").split("\n").filter(Boolean).length
        : 0,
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
}
const ok = (r) => assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
const failed = (r) => assert.notEqual(r.status, 0, `${r.stdout}\n${r.stderr}`);
const out = (r) => `${r.stdout}${r.stderr}`;

// An error as the report names it: its file, then its line, then its code, on one line, in tsc's
// form (`file(7,15): error TS2540`) or the form `file:7:15 ... TS2540`.
const names = (text, file, line, code) =>
  text
    .split("\n")
    .some((l) =>
      new RegExp(
        `${file.replace(/[.]/g, "\\.")}(?:\\(|:)${line}\\D.*${code}`,
      ).test(l),
    );

const A = `checks/factory-${ID}-a.mjs`;
const B = `checks/factory-${ID}-b.mjs`;
const C = `checks/factory-${ID}-c.mjs`;

test("1. Given a project whose config names commands.typecheck, and scenarios that run and typecheck, when the scenario run's commands pass, then the typecheck runs too and the run passes as it does today", () => {
  const p = project({ scenarios: { [A]: PASSING(1), [B]: PASSING(2) } });
  const r = p.scenarios();
  ok(r);
  assert.match(r.stdout, new RegExp(`PASS at ${p.head}`));
  assert.equal(p.typechecks(), 1, "the typecheck didn't run once");
  assert.equal(p.item().scenarioRun.passed, true);

  // At verify, the engine's run passes and the verifier reviews the build, as today.
  const q = project({ scenarios: { [A]: PASSING(1) } });
  ok(q.run(q.work, "event", ID, "built", "--pr", "53"));
  const item = q.item();
  assert.equal(item.station, "verify");
  assert.equal(item.scenarioRun.passed, true);
  assert.equal(q.typechecks(), 1);
  const l = q.launches();
  assert.equal(l.length, 1);
  assert.match(l[0].prompt, /Your job is the review/);
});

test("2. Given a scenario file at its files[].to that runs but has a type error, when the scenario run goes, then it fails as the contract's fault, naming the file, the line and the error", () => {
  const msg = "Cannot assign to 'label' because it is a read-only property.";
  const p = project({
    scenarios: { [A]: MISTYPED(1, 7, "TS2540", msg), [B]: PASSING(2) },
  });
  const r = p.scenarios();
  failed(r);
  const text = out(r);
  assert.match(text, new RegExp(`FAIL at ${p.head}`));
  assert.match(text, /The scenarios don't typecheck/);
  assert.match(text, /the contract's/);
  assert.ok(names(text, A, 7, "TS2540"), `no ${A}:7 TS2540 in:\n${text}`);
  assert.match(text, /read-only property/);
  assert.equal(p.item().scenarioRun.passed, false);

  // At verify, the engine sends the item back to the contract with the errors, before any verdict:
  // no judge, no verifier.
  const q = project({
    scenarios: { [A]: MISTYPED(1, 7, "TS2540", msg), [B]: PASSING(2) },
  });
  ok(q.run(q.work, "event", ID, "built", "--pr", "53"));
  const item = q.item();
  assert.equal(item.station, "contract");
  assert.equal(item.contractReturn, "verify");
  assert.equal(item.verdict ?? null, null);
  const last = item.history.at(-1);
  assert.equal(last.event, "scenarios-wrong");
  assert.ok(
    names(last.detail, A, 7, "TS2540"),
    `the finding doesn't name ${A}:7 TS2540:\n${last.detail}`,
  );
  const l = q.launches();
  assert.equal(l.length, 1, "not exactly one session launched");
  assert.match(l[0].prompt, /# Role: contract/);
  assert.ok(
    names(l[0].prompt, A, 7, "TS2540"),
    "the contract's prompt doesn't name the error",
  );
});

test("3. Given three scenario files with a type error each, when the scenario run goes, then the report lists all three errors together, not only the first", () => {
  const scenarios = {
    [A]: MISTYPED(
      1,
      3,
      "TS2540",
      "Cannot assign to 'label' because it is a read-only property.",
    ),
    [B]: MISTYPED(
      2,
      5,
      "TS2322",
      "Type 'string' is not assignable to type '\"Gym\"'.",
    ),
    [C]: MISTYPED(
      3,
      9,
      "TS2345",
      "Argument of type 'string' is not assignable to parameter of type 'never'.",
    ),
  };
  const p = project({ scenarios });
  const r = p.scenarios();
  failed(r);
  const text = out(r);
  assert.match(text, /The scenarios don't typecheck/);
  for (const [file, line, code] of [
    [A, 3, "TS2540"],
    [B, 5, "TS2322"],
    [C, 9, "TS2345"],
  ])
    assert.ok(
      names(text, file, line, code),
      `no ${file}:${line} ${code} in:\n${text}`,
    );

  const q = project({ scenarios });
  ok(q.run(q.work, "event", ID, "built", "--pr", "53"));
  const item = q.item();
  assert.equal(item.station, "contract");
  const detail = item.history.at(-1).detail;
  for (const [file, line, code] of [
    [A, 3, "TS2540"],
    [B, 5, "TS2322"],
    [C, 9, "TS2345"],
  ])
    assert.ok(
      names(detail, file, line, code),
      `the finding misses ${file}:${line} ${code}`,
    );
});

test("4. Given the scenarios typecheck but the builder's own file has a type error, when the scenario run goes, then it fails as the builder's, not as the contract's fault", () => {
  const build = {
    "src/app.mjs":
      "export const built = true;\nexport const n = 1; // TYPE-ERROR TS2322: Type 'number' is not assignable to type 'string'.\n",
  };
  const p = project({ scenarios: { [A]: PASSING(1) }, build });
  const r = p.scenarios();
  failed(r);
  const text = out(r);
  assert.match(text, new RegExp(`FAIL at ${p.head}`));
  // The failing step is the typecheck, reported as any failing step is, with the builder's error.
  assert.match(text, /The step that failed: node tc\.mjs/);
  assert.ok(names(text, "src/app.mjs", 2, "TS2322"), text);
  assert.doesNotMatch(text, /The scenarios don't typecheck/);

  // At verify, the judge weighs it as a failed run, and the item stays at verify.
  const q = project({ scenarios: { [A]: PASSING(1) }, build });
  ok(q.run(q.work, "event", ID, "built", "--pr", "53"));
  const item = q.item();
  assert.equal(item.station, "verify");
  assert.equal(item.scenarioRun.passed, false);
  assert.match(item.scenarioRun.failed, /node tc\.mjs/);
  const l = q.launches();
  assert.equal(l.length, 1);
  assert.match(l[0].prompt, /The hidden scenarios failed at/);
  assert.match(l[0].prompt, /# Role: verifier/);
});

test("5. Given a project with no commands.typecheck, when the scenario run goes, then no typecheck runs and the run stands on the manifest's commands alone", () => {
  const p = project({
    typecheck: false,
    scenarios: {
      [A]: MISTYPED(
        1,
        4,
        "TS2540",
        "Cannot assign to 'label' because it is a read-only property.",
      ),
    },
  });
  const r = p.scenarios();
  ok(r);
  assert.match(r.stdout, new RegExp(`PASS at ${p.head}`));
  assert.equal(p.typechecks(), 0, "a typecheck ran");
});

test("6. Given the manifest's commands fail, when the scenario run goes, then the typecheck is not run and the failure is reported as today", () => {
  const p = project({
    scenarios: {
      [A]: FAILING,
      [B]: MISTYPED(
        2,
        4,
        "TS2322",
        "Type 'string' is not assignable to type 'number'.",
      ),
    },
  });
  const r = p.scenarios();
  failed(r);
  const text = out(r);
  assert.match(
    text,
    new RegExp(`The step that failed: node ${A.replace(/[.]/g, "\\.")}`),
  );
  assert.match(text, /expected Ada, got raw-id-7/);
  assert.equal(p.typechecks(), 0, "the typecheck ran after a failing command");

  // At verify, the judge weighs the failing command, as today.
  const q = project({ scenarios: { [A]: FAILING } });
  ok(q.run(q.work, "event", ID, "built", "--pr", "53"));
  const item = q.item();
  assert.equal(item.station, "verify");
  assert.equal(q.typechecks(), 0);
  assert.match(q.launches()[0].prompt, /The hidden scenarios failed at/);
});

test("7. Given a scenario type error found by the run (verify → contract), when the contract fixes the hidden copies and sends contract-ok, then the run passes before any verdict or adoption, and verify-pass takes the item on to ci", () => {
  const p = project({
    scenarios: {
      [A]: MISTYPED(
        1,
        6,
        "TS2540",
        "Cannot assign to 'label' because it is a read-only property.",
      ),
      [B]: PASSING(2),
    },
  });
  ok(p.run(p.work, "event", ID, "built", "--pr", "53"));
  let item = p.item();
  assert.equal(item.station, "contract");
  assert.equal(item.verdict ?? null, null);
  // Nothing was adopted into the PR.
  assert.equal(git(p.work, "rev-parse", "HEAD"), p.head);
  assert.equal(existsSync(join(p.work, A)), false);

  // The contract fixes its hidden copy and sends contract-ok: straight back to verify, where the
  // run (typecheck included) passes and the verifier reviews the build.
  p.writeScenario(A, PASSING(1));
  const before = p.typechecks();
  ok(
    p.run(
      p.root,
      "event",
      ID,
      "contract-ok",
      "--detail",
      "the scenario typechecks",
    ),
  );
  item = p.item();
  assert.equal(item.station, "verify");
  assert.equal(item.scenarioRun.passed, true);
  assert.equal(item.scenarioRun.sha, p.head);
  assert.equal(p.typechecks(), before + 1, "the typecheck didn't run again");
  assert.equal(item.verdict ?? null, null);
  const review = p.launches().at(-1);
  assert.match(review.prompt, /Your job is the review/);

  // The verifier passes it: the verdict is given, the fixed scenarios are adopted, and on to ci.
  ok(p.run(p.work, "event", ID, "verify-pass", "--sha", p.head));
  item = p.item();
  assert.equal(item.station, "ci");
  assert.ok(item.verdict?.sha, "no verdict");
  assert.equal(readFileSync(join(p.work, A), "utf8"), PASSING(1));
});
