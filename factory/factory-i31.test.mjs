// Factory item i31: a scenario run's whole failing output is readable by the verifier.
//
// `factory scenarios <id>` runs an item's hidden scenarios from a clean checkout. When they fail,
// the verifier must be able to read every failure's name and message, not just the last 40 lines
// of the run. "Readable" means either printed by the command, or in a file whose path the command
// prints, as long as that file is outside the project's hidden home (every session but the
// contract is denied it, so a log there is no help to the verifier).
//
// Each test drives the real `factory` command against a throwaway project: a git repository with a
// config, its state and hidden home in a temporary folder, and an item with a manifest.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { test } from "node:test";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const ID = "i9";

// A line that only the scenario file's source holds: it must never reach the verifier.
const SOURCE_MARKER = "only-in-the-scenario-source-5e1c";

const pad = (n) => String(n).padStart(2, "0");
const nameOf = (tag, n) => `${tag}-case-${pad(n)}-name`;
const messageOf = (tag, n) => `${tag}-message-${pad(n)}-detail`;

// A scenario script that fails `count` tests, each with its name and message and then `trace`
// lines of stack, the way a test runner reports them, then a summary. Before them it prints
// `before` lines of passing output. Its names and messages are built at run time, so the source
// never holds them, and it holds SOURCE_MARKER, which it never prints.
function failingScript({ tag, count, trace = 60, before = 0, code = 1 }) {
  return `// ${SOURCE_MARKER}
const pad = (n) => String(n).padStart(2, "0");
for (let k = 0; k < ${before}; k++) console.log("  ok passing check " + k);
for (let n = 1; n <= ${count}; n++) {
  console.log(" FAIL  checks/run.test.mjs > ${tag}-case-" + pad(n) + "-name");
  console.log("AssertionError: ${tag}-message-" + pad(n) + "-detail");
  for (let k = 0; k < ${trace}; k++)
    console.log("    at frame" + n + "_" + k + " (node:internal/modules/run_main:123:" + k + ")");
}
console.error(" Tests  ${count} failed | 0 passed (${count})");
process.exit(${code});
`;
}

const passingScript = (lines = 3) => `// ${SOURCE_MARKER}
for (let k = 0; k < ${lines}; k++) console.log("  ok passing check " + k);
`;

const tmp = (name) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)));

// A project as the factory sees it: a git repository with a config (its own origin, so a run can
// fetch the commit), its state with one item at verify, and its hidden home with the item's
// scenarios. `scripts` maps a file name to its source; `commands` are the manifest's.
function project({ scripts, commands, setup = null }) {
  const base = tmp("factory-i31");
  const root = join(base, "repo");
  const state = join(base, "state");
  const hidden = join(base, ".home");
  mkdirSync(join(root, ".factory"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "scenario-output",
  repo: "me/scenario-output",
  paths: { state: ${JSON.stringify(state)}, home: ${JSON.stringify(hidden)} },
  ${setup ? `scenarios: { setup: ${JSON.stringify(setup)} },` : ""}
};
`,
  );
  const git = (...a) => execFileSync("git", a, { cwd: root, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  git("add", ".");
  git(
    "-c",
    "user.email=f@x",
    "-c",
    "user.name=f",
    "commit",
    "-q",
    "-m",
    "start",
  );
  git("remote", "add", "origin", root);
  const sha = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: root,
    encoding: "utf8",
  }).trim();

  mkdirSync(state, { recursive: true });
  writeFileSync(
    join(state, "state.json"),
    JSON.stringify({
      items: {
        [ID]: {
          id: ID,
          kind: "issue",
          title: "a test item",
          station: "verify",
          history: [],
        },
      },
    }),
  );
  writeScenarios(hidden, scripts, commands);
  return { base, root, state, hidden, sha };
}

function writeScenarios(hidden, scripts, commands) {
  const dir = join(hidden, "scenarios", ID);
  mkdirSync(dir, { recursive: true });
  for (const [file, source] of Object.entries(scripts))
    writeFileSync(join(dir, file), source);
  writeFileSync(
    join(dir, "manifest.json"),
    JSON.stringify({
      files: Object.keys(scripts).map((f) => ({
        from: f,
        to: `checks/${f}`,
      })),
      commands,
    }),
  );
}

// Runs `factory scenarios` for the item, as the verifier does; returns its exit status and all it
// printed.
function scenarios(p) {
  const env = {
    ...process.env,
    FACTORY_ENGINE_HOME: join(p.base, "engine"),
    FACTORY_NO_RETRO: "1",
  };
  for (const k of [
    "FACTORY_HOME",
    "FACTORY_SHARED",
    "FACTORY_PROJECT",
    "FACTORY_REPO",
  ])
    delete env[k];
  const r = spawnSync(
    process.execPath,
    [FACTORY, "scenarios", ID, "--sha", p.sha],
    { cwd: p.root, env, encoding: "utf8", maxBuffer: 1 << 28 },
  );
  return { status: r.status, output: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

const inside = (path, dir) => {
  const rel = relative(dir, path);
  return !rel.startsWith("..") && !isAbsolute(rel);
};

// What the verifier can read after a run: what the command printed, and every file it names that
// lies outside the hidden home.
function readable(p, output) {
  const hidden = realpathSync(p.hidden);
  const named = output.match(/(?:~\/|\/)[^\s'"`<>()[\]{},;]+/g) ?? [];
  const parts = [output];
  for (let path of new Set(named)) {
    path = path.replace(/[.:]+$/, "");
    if (path.startsWith("~/")) path = join(homedir(), path.slice(2));
    if (!existsSync(path) || !statSync(path).isFile()) continue;
    const real = realpathSync(path);
    if (inside(real, hidden)) continue;
    parts.push(readFileSync(real, "utf8"));
  }
  return parts.join("\n");
}

function assertAllFailures(seen, tag, count) {
  const missing = [];
  for (let n = 1; n <= count; n++) {
    if (!seen.includes(nameOf(tag, n))) missing.push(nameOf(tag, n));
    if (!seen.includes(messageOf(tag, n))) missing.push(messageOf(tag, n));
  }
  assert.deepEqual(
    missing,
    [],
    `the verifier can't read ${missing.length} of the run's failure lines`,
  );
}

test("given a run with twelve failures, each followed by a long stack, when it fails, then the verifier can read every failure's name", () => {
  const p = project({
    scripts: { "run.mjs": failingScript({ tag: "twelve", count: 12 }) },
    commands: ["node checks/run.mjs"],
  });
  const r = scenarios(p);
  assert.notEqual(r.status, 0);
  const seen = readable(p, r.output);
  const missing = Array.from({ length: 12 }, (_, i) =>
    nameOf("twelve", i + 1),
  ).filter((name) => !seen.includes(name));
  assert.deepEqual(missing, [], "failures the verifier can't see by name");
});

test("given a run with twelve failures, when it fails, then the verifier can read every failure's message, the first as well as the last", () => {
  const p = project({
    scripts: { "run.mjs": failingScript({ tag: "msgs", count: 12 }) },
    commands: ["node checks/run.mjs"],
  });
  const r = scenarios(p);
  assert.notEqual(r.status, 0);
  assertAllFailures(readable(p, r.output), "msgs", 12);
});

test("given failures whose stacks run to thousands of lines, when the run fails, then the first failure is still readable", () => {
  const p = project({
    scripts: {
      "run.mjs": failingScript({ tag: "deep", count: 5, trace: 1000 }),
    },
    commands: ["node checks/run.mjs"],
  });
  const r = scenarios(p);
  assert.notEqual(r.status, 0);
  assertAllFailures(readable(p, r.output), "deep", 5);
});

test("given two commands, the first passing with long output and the second failing many times, when the run fails, then every failure of the second is readable", () => {
  const p = project({
    scripts: {
      "first.mjs": passingScript(300),
      "run.mjs": failingScript({ tag: "second", count: 12 }),
    },
    commands: ["node checks/first.mjs", "node checks/run.mjs"],
  });
  const r = scenarios(p);
  assert.notEqual(r.status, 0);
  assertAllFailures(readable(p, r.output), "second", 12);
});

test("given a setup that fails with its error first and a long output after, when the run fails, then the setup's error is readable", () => {
  const setupError = "setup-error-the-install-could-not-resolve-a-package";
  const p = project({
    scripts: { "run.mjs": passingScript() },
    commands: ["node checks/run.mjs"],
    setup: `node -e 'console.log("${setupError}"); for (let k = 0; k < 300; k++) console.log("npm notice line " + k); process.exit(1)'`,
  });
  const r = scenarios(p);
  assert.notEqual(r.status, 0);
  assert.match(r.output, /FAIL/);
  assert.ok(
    readable(p, r.output).includes(setupError),
    "the setup's error is not readable",
  );
});

test("given a run that failed once, when the scenarios change and it runs a second time, then the verifier reads the second run's failures, not the first's", () => {
  const p = project({
    scripts: { "run.mjs": failingScript({ tag: "firstrun", count: 12 }) },
    commands: ["node checks/run.mjs"],
  });
  assert.notEqual(scenarios(p).status, 0);
  writeScenarios(
    p.hidden,
    { "run.mjs": failingScript({ tag: "secondrun", count: 12 }) },
    ["node checks/run.mjs"],
  );
  const r = scenarios(p);
  assert.notEqual(r.status, 0);
  const seen = readable(p, r.output);
  assertAllFailures(seen, "secondrun", 12);
  assert.ok(
    !seen.includes(nameOf("firstrun", 1)),
    "the first run's failures are shown as the second's",
  );
});

test("given a run with one short failure, when it fails, then the command says FAIL, exits non-zero and shows the failure", () => {
  const p = project({
    scripts: {
      "run.mjs": failingScript({ tag: "one", count: 1, trace: 2 }),
    },
    commands: ["node checks/run.mjs"],
  });
  const r = scenarios(p);
  assert.notEqual(r.status, 0);
  assert.match(r.output, new RegExp(`FAIL at ${p.sha}`));
  assertAllFailures(readable(p, r.output), "one", 1);
});

test("given a run whose scenarios all pass, when it finishes, then the command says PASS, exits zero and shows no failure", () => {
  const p = project({
    scripts: { "run.mjs": passingScript(200) },
    commands: ["node checks/run.mjs"],
  });
  const r = scenarios(p);
  assert.equal(r.status, 0, r.output);
  assert.match(r.output, new RegExp(`PASS at ${p.sha}`));
  assert.doesNotMatch(r.output, /FAIL/);
});

test("given a failing run, when the verifier reads everything the command shows it, then the scenarios' source is not in it", () => {
  const p = project({
    scripts: { "run.mjs": failingScript({ tag: "secret", count: 12 }) },
    commands: ["node checks/run.mjs"],
  });
  const r = scenarios(p);
  assert.notEqual(r.status, 0);
  const seen = readable(p, r.output);
  assert.ok(
    !seen.includes(SOURCE_MARKER),
    "the scenario file's source reached the verifier",
  );
});

test("given a failing run, when the command names a file for its output, then that file is outside the hidden home", () => {
  const p = project({
    scripts: { "run.mjs": failingScript({ tag: "where", count: 12 }) },
    commands: ["node checks/run.mjs"],
  });
  const r = scenarios(p);
  assert.notEqual(r.status, 0);
  const hidden = realpathSync(p.hidden);
  const named = (r.output.match(/(?:~\/|\/)[^\s'"`<>()[\]{},;]+/g) ?? [])
    .map((path) => path.replace(/[.:]+$/, ""))
    .map((path) =>
      path.startsWith("~/") ? join(homedir(), path.slice(2)) : path,
    )
    .filter((path) => existsSync(path) && statSync(path).isFile())
    .map((path) => realpathSync(path))
    .filter((path) => inside(path, hidden));
  assert.deepEqual(
    named,
    [],
    "the command points the verifier at a file in the hidden home, which it can't open",
  );
  // And the failures are readable all the same.
  assertAllFailures(readable(p, r.output), "where", 12);
});
