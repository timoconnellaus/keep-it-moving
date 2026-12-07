// Issue #40: scenario runs, the checks before built and the sessions use the Node major CI uses.
//
// One source for the version: `.nvmrc` at the checkout's root, which CI's workflow reads with
// `node-version-file`. The engine finds that major's newest install under `$NVM_DIR/versions/node`
// (NVM_DIR defaulting to ~/.nvm) and puts its `bin` first on the PATH. If it isn't installed, the
// run fails saying so, rather than running on another Node. A project without `.nvmrc` runs as
// before.
//
// These tests use a stand-in nvm folder: each install's `bin/node` answers `-v` with its folder's
// version and hands anything else to the Node running the tests.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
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
import { join } from "node:path";
import { test } from "node:test";
import { newItem } from "./machine.mjs";
import { failureReport, runScenarios } from "./scenarios.mjs";
import { useProject } from "./store.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const REPO = join(import.meta.dirname, "..");
const ID = "i40";
const tmp = (name) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)));

// A stand-in nvm folder with these installs (folder names, as nvm makes them).
function nvm(versions) {
  const dir = tmp("i40-nvm");
  for (const v of versions) {
    const bin = join(dir, "versions", "node", v, "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(
      join(bin, "node"),
      `#!/bin/sh\nif [ "$1" = "-v" ] || [ "$1" = "--version" ]; then echo ${v}; exit 0; fi\nexec ${JSON.stringify(process.execPath)} "$@"\n`,
    );
    chmodSync(join(bin, "node"), 0o755);
  }
  return dir;
}
const binOf = (dir, v) => join(dir, "versions", "node", v, "bin");

// Sets environment variables for the length of `fn`, then puts them back.
function withEnv(vars, fn) {
  const before = Object.fromEntries(
    Object.keys(vars).map((k) => [k, process.env[k]]),
  );
  Object.assign(process.env, vars);
  try {
    return fn();
  } finally {
    for (const [k, v] of Object.entries(before))
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
  }
}

// A project whose one commit (pushed to its origin) has `files`, and item i40's hidden scenarios
// with these `commands`.
function project({ files = {}, commands = ["true"] } = {}) {
  const dir = tmp("i40");
  const root = join(dir, "repo");
  const work = join(dir, "work");
  const origin = join(dir, "origin.git");
  const hidden = join(dir, "hidden");
  mkdirSync(join(root, ".factory", "roles"), { recursive: true });
  mkdirSync(work);
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "nodes",
  repo: "me/nodes",
  paths: { state: ${JSON.stringify(join(dir, "state"))}, home: ${JSON.stringify(hidden)} },
};
`,
  );
  for (const r of ["builder", "verifier", "ci-fixer"])
    writeFileSync(join(root, ".factory", "roles", `${r}.md`), `# ${r}\n`);
  const git = (cwd, ...a) =>
    execFileSync("git", a, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
  git(root, "init", "-q", "-b", "main");
  execFileSync("git", ["init", "-q", "--bare", origin]);
  git(work, "init", "-q", "-b", `factory/${ID}`);
  git(work, "config", "user.email", "f@x");
  git(work, "config", "user.name", "f");
  git(work, "remote", "add", "origin", origin);
  for (const [to, text] of Object.entries({ "app.js": "built\n", ...files })) {
    writeFileSync(join(work, to), text);
    if (to === ".nvmrc") writeFileSync(join(root, to), text);
  }
  git(work, "add", ".");
  git(work, "commit", "-q", "-m", "the build");
  git(work, "push", "-q", "origin", "HEAD");
  const head = git(work, "rev-parse", "HEAD");
  const scen = join(hidden, "scenarios", ID);
  mkdirSync(scen, { recursive: true });
  writeFileSync(join(scen, "s.test.mjs"), "// scenario\n");
  writeFileSync(
    join(scen, "manifest.json"),
    JSON.stringify({
      files: [{ from: "s.test.mjs", to: `tests/factory-${ID}.test.mjs` }],
      commands,
    }),
  );
  writeFileSync(join(scen, "interface.md"), "# Interface\n\n- `x`\n");
  mkdirSync(join(dir, "state"), { recursive: true });
  const stateFile = join(dir, "state", "state.json");
  const setItem = (station) =>
    writeFileSync(
      stateFile,
      JSON.stringify({
        items: {
          [ID]: {
            ...newItem({
              id: ID,
              kind: "factory",
              title: "Node versions",
              source: { issue: 40 },
            }),
            station,
            worktree: work,
            branch: `factory/${ID}`,
            pr: 41,
          },
        },
      }),
    );
  setItem("build");
  // Runs the item's scenarios at the build's head, under this stand-in nvm folder.
  const scenarios = (nvmDir, opts = {}) => {
    useProject({ home: hidden, state: join(dir, "state") });
    return withEnv(
      { FACTORY_ENGINE_HOME: join(dir, "engine"), NVM_DIR: nvmDir },
      () =>
        runScenarios({
          id: ID,
          sha: head,
          repoRoot: work,
          ...opts,
        }),
    );
  };
  // The prompt the session at `station` would be launched with.
  const prompt = (station, nvmDir) => {
    setItem(station);
    const env = { ...process.env };
    for (const k of Object.keys(env))
      if (k.startsWith("FACTORY_")) delete env[k];
    Object.assign(env, {
      FACTORY_PROJECT: root,
      FACTORY_ENGINE_HOME: join(dir, "engine"),
      FACTORY_NO_RETRO: "1",
      NVM_DIR: nvmDir,
    });
    const r = execFileSync(
      process.execPath,
      [FACTORY, "launch", ID, "--dry-run"],
      { cwd: dir, env, encoding: "utf8", stdio: "pipe" },
    );
    const l = JSON.parse(r);
    return l.args[l.args.indexOf("--prompt") + 1];
  };
  return { dir, root, work, head, scenarios, prompt };
}

const INSTALLS = ["v20.19.0", "v22.9.0", "v22.10.1", "v25.5.0"];

test("1. Given .nvmrc says 22 and Node 22.9.0 and 22.10.1 are installed, when the scenarios run, then the setup and every command run with 22.10.1's node first on the PATH", () => {
  const dir = nvm(INSTALLS);
  const out = tmp("i40-out");
  const o = (f) => JSON.stringify(join(out, f));
  const p = project({
    files: { ".nvmrc": "22\n" },
    commands: [
      `node -v > ${o("cmd-version")}`,
      `command -v node > ${o("cmd-path")}`,
    ],
  });
  const r = p.scenarios(dir, { setup: `node -v > ${o("setup-version")}` });
  assert.equal(r.passed, true, r.failure && failureReport(r.failure));
  const read = (f) => readFileSync(join(out, f), "utf8").trim();
  assert.equal(read("setup-version"), "v22.10.1");
  assert.equal(read("cmd-version"), "v22.10.1");
  assert.equal(read("cmd-path"), join(binOf(dir, "v22.10.1"), "node"));
});

test("2. Given .nvmrc says v22, when the scenarios run, then the run's log's first line names v22.10.1", () => {
  const dir = nvm(INSTALLS);
  const p = project({ files: { ".nvmrc": "v22\n" } });
  const r = p.scenarios(dir);
  assert.equal(r.passed, true, r.failure && failureReport(r.failure));
  const first = readFileSync(r.log, "utf8").split("\n")[0];
  assert.match(first, /v22\.10\.1/);
});

test("3. Given .nvmrc says 22 and no Node 22 is installed, when the scenarios run, then neither the setup nor any command runs and the run fails saying Node 22 isn't installed and how to install it", () => {
  const dir = nvm(["v20.19.0", "v25.5.0"]);
  const out = tmp("i40-out");
  const p = project({
    files: { ".nvmrc": "22\n" },
    commands: [`touch ${JSON.stringify(join(out, "ran"))}`],
  });
  const r = p.scenarios(dir, {
    setup: `touch ${JSON.stringify(join(out, "setup-ran"))}`,
  });
  assert.equal(r.passed, false);
  assert.equal(
    existsSync(join(out, "ran")),
    false,
    "a command ran on another Node",
  );
  assert.equal(existsSync(join(out, "setup-ran")), false, "the setup ran");
  assert.ok(r.failure, "the run gives its failure");
  const report = failureReport(r.failure);
  assert.match(report, /Node 22/);
  assert.match(report, /not installed|isn't installed/);
  assert.match(report, /nvm install 22/);
});

test("4. Given a project with no .nvmrc, when the scenarios run, then they don't run on a Node from the nvm folder, as before", () => {
  const dir = nvm(INSTALLS);
  const out = tmp("i40-out");
  const p = project({
    commands: [`command -v node > ${JSON.stringify(join(out, "path"))}`],
  });
  const r = p.scenarios(dir);
  assert.equal(r.passed, true, r.failure && failureReport(r.failure));
  const used = readFileSync(join(out, "path"), "utf8").trim();
  assert.ok(!used.startsWith(dir), `ran ${used} from the nvm folder`);
});

// The checks before built (checks.built, issue #34) run in the item's workspace: on the Node its
// .nvmrc names.
test("5. Given a workspace whose .nvmrc says 22, when the checks before built run, then each runs with 22.10.1's bin first on the PATH", async () => {
  const { runChecks } = await import("./checks.mjs");
  const dir = nvm(INSTALLS);
  const ws = tmp("i40-ws");
  writeFileSync(join(ws, ".nvmrc"), "22\n");
  const calls = [];
  const failed = runChecks([{ run: "npm test" }], {
    cwd: ws,
    home: tmp("i40-home"),
    env: { PATH: "/usr/bin:/bin", NVM_DIR: dir },
    spawn: (command, args, options) => {
      calls.push({ command, args, options });
      return { status: 0, stdout: "", stderr: "" };
    },
  });
  assert.equal(failed, null);
  assert.equal(calls.length, 1);
  const first = calls[0].options.env.PATH.split(":")[0];
  assert.equal(first, binOf(dir, "v22.10.1"));
});

test("6. Given a workspace whose .nvmrc says 22 and no Node 22 installed, when the checks before built run, then none runs and the failure says Node 22 isn't installed and how to install it", async () => {
  const { runChecks, checkRefusal } = await import("./checks.mjs");
  const dir = nvm(["v25.5.0"]);
  const ws = tmp("i40-ws");
  writeFileSync(join(ws, ".nvmrc"), "22\n");
  let called = 0;
  const failed = runChecks([{ run: "npm test" }], {
    cwd: ws,
    home: tmp("i40-home"),
    env: { PATH: "/usr/bin:/bin", NVM_DIR: dir },
    spawn: () => {
      called++;
      return { status: 0, stdout: "", stderr: "" };
    },
  });
  assert.equal(called, 0, "a check ran on another Node");
  assert.ok(failed, "the checks fail");
  const text = checkRefusal("built", failed);
  assert.match(text, /Node 22/);
  assert.match(text, /not installed|isn't installed/);
  assert.match(text, /nvm install 22/);
});

test("7. Given a workspace with no .nvmrc, when the checks run, then the engine's own Node's bin is first on the PATH, as before", async () => {
  const { runChecks } = await import("./checks.mjs");
  const dir = nvm(INSTALLS);
  const ws = tmp("i40-ws");
  const calls = [];
  runChecks([{ run: "npm test" }], {
    cwd: ws,
    home: tmp("i40-home"),
    env: { PATH: "/usr/bin:/bin", NVM_DIR: dir },
    spawn: (command, args, options) => {
      calls.push(options);
      return { status: 0, stdout: "", stderr: "" };
    },
  });
  assert.equal(calls[0].env.PATH.split(":")[0], join(process.execPath, ".."));
});

for (const [n, station, role] of [
  [8, "build", "builder"],
  [9, "verify", "verifier"],
  [10, "ci-fix", "CI fixer"],
])
  test(`${n}. Given .nvmrc says 22, when the ${role} is launched, then its prompt names Node 22 and the folder of its node to run the tests with`, () => {
    const dir = nvm(INSTALLS);
    const p = project({ files: { ".nvmrc": "22\n" } });
    const text = p.prompt(station, dir);
    assert.match(text, /Node 22/);
    assert.ok(
      text.includes(binOf(dir, "v22.10.1")),
      `the prompt doesn't name ${binOf(dir, "v22.10.1")}`,
    );
  });

test("11. Given a project with no .nvmrc, when the builder is launched, then its prompt names no Node install from the nvm folder", () => {
  const dir = nvm(INSTALLS);
  const p = project();
  const text = p.prompt("build", dir);
  assert.match(text, /You are the builder/);
  assert.ok(!text.includes(dir), "the prompt names an nvm install");
});

test("12. kim's own .nvmrc says 22, and both of CI's jobs read their Node from it", () => {
  assert.equal(readFileSync(join(REPO, ".nvmrc"), "utf8").trim(), "22");
  const ci = readFileSync(join(REPO, ".github/workflows/ci.yml"), "utf8");
  assert.equal(ci.match(/node-version-file: \.nvmrc/g)?.length, 2, ci);
  assert.doesNotMatch(ci, /node-version: /);
});
