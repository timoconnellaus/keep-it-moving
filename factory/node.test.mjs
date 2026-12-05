// Issue #40: the scenario runs, the checks before built and fixed, and the sessions' prompts use
// the Node CI uses: the major in the checkout's .nvmrc, its newest nvm install.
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
import { checkRefusal, runChecks } from "./checks.mjs";
import { newItem } from "./machine.mjs";
import { findNode, nvmrcMajor, projectNode } from "./node.mjs";
import { failureReport, runScenarios } from "./scenarios.mjs";
import { useProject } from "./store.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const tmp = (p) => realpathSync(mkdtempSync(join(tmpdir(), p)));

// A stand-in nvm folder: each version's bin/node is a script printing its version.
function nvm(...versions) {
  const dir = tmp("nvm-");
  for (const v of versions) {
    const bin = join(dir, "versions", "node", v, "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "node"), `#!/bin/sh\necho ${v}\n`);
    chmodSync(join(bin, "node"), 0o755);
  }
  return dir;
}
const checkout = (nvmrc) => {
  const dir = tmp("checkout-");
  if (nvmrc != null) writeFileSync(join(dir, ".nvmrc"), nvmrc);
  return dir;
};

test(".nvmrc names a major, with or without a v", () => {
  assert.equal(nvmrcMajor(checkout("22\n")), 22);
  assert.equal(nvmrcMajor(checkout("v22\n")), 22);
  assert.equal(nvmrcMajor(checkout(null)), null);
});

test("the newest install of the major, compared numerically", () => {
  const NVM_DIR = nvm("v22.9.0", "v22.10.1", "v20.19.0", "v25.1.0", "v22.2.0");
  assert.deepEqual(findNode(22, { env: { NVM_DIR } }), {
    version: "v22.10.1",
    bin: join(NVM_DIR, "versions", "node", "v22.10.1", "bin"),
  });
  assert.equal(findNode(24, { env: { NVM_DIR } }), null);
  assert.equal(findNode(22, { env: { NVM_DIR: join(NVM_DIR, "none") } }), null);
  const missing = projectNode(checkout("24\n"), { env: { NVM_DIR } });
  assert.match(missing.missing, /Node 24 isn't installed/);
  assert.match(missing.missing, /nvm install 24/);
  assert.equal(projectNode(checkout(null), { env: { NVM_DIR } }), null);
});

test("checks run with the .nvmrc Node's bin first on the PATH", () => {
  const NVM_DIR = nvm("v22.9.0", "v22.10.1");
  const paths = [];
  const spawn = (c, a, o) => (paths.push(o.env.PATH), { status: 0 });
  const env = { NVM_DIR, PATH: "/usr/bin" };
  const run = (cwd) =>
    runChecks([{ run: "a" }, { run: "b" }], { cwd, home: "/h", env, spawn });
  assert.equal(run(checkout("22\n")), null);
  const bin = join(NVM_DIR, "versions", "node", "v22.10.1", "bin");
  assert.deepEqual(paths, [`${bin}:/usr/bin`, `${bin}:/usr/bin`]);
  // Without an .nvmrc, the engine's own Node's folder comes first, as before.
  paths.length = 0;
  assert.equal(run(checkout(null)), null);
  assert.ok(paths[0].startsWith(`${join(process.execPath, "..")}:`));
});

test("checks don't run when the .nvmrc Node isn't installed", () => {
  const NVM_DIR = nvm("v20.1.0");
  let spawned = 0;
  const spawn = () => (spawned++, { status: 0 });
  const failed = runChecks([{ run: "npm test" }], {
    cwd: checkout("22\n"),
    home: "/h",
    env: { NVM_DIR, PATH: "/usr/bin" },
    spawn,
  });
  assert.equal(spawned, 0);
  const text = checkRefusal("built", failed);
  assert.match(text, /Node 22 isn't installed/);
  assert.match(text, /nvm install 22/);
});

// A throwaway project whose build (one commit on an origin) has `.nvmrc` `nvmrc`, with scenario
// commands that print the Node they see.
function scenarioProject(nvmrc) {
  const dir = tmp("node-run-");
  const work = join(dir, "work");
  const origin = join(dir, "origin.git");
  const hidden = join(dir, "hidden");
  mkdirSync(work);
  const git = (cwd, ...a) =>
    execFileSync("git", a, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
  execFileSync("git", ["init", "-q", "--bare", origin]);
  git(work, "init", "-q", "-b", "factory/i40");
  git(work, "config", "user.email", "f@x");
  git(work, "config", "user.name", "f");
  git(work, "remote", "add", "origin", origin);
  writeFileSync(join(work, "app.js"), "built\n");
  if (nvmrc != null) writeFileSync(join(work, ".nvmrc"), nvmrc);
  git(work, "add", ".");
  git(work, "commit", "-q", "-m", "the build");
  git(work, "push", "-q", "origin", "HEAD");
  const scen = join(hidden, "scenarios", "i40");
  mkdirSync(scen, { recursive: true });
  writeFileSync(join(scen, "t.txt"), "x\n");
  writeFileSync(
    join(scen, "manifest.json"),
    JSON.stringify({
      files: [{ from: "t.txt", to: "factory-i40.txt" }],
      commands: ["node -v > seen.txt; cp seen.txt ../seen-$$.txt; node -v"],
    }),
  );
  return { dir, work, hidden, head: git(work, "rev-parse", "HEAD") };
}

function withEnv(vars, fn) {
  const old = Object.fromEntries(
    Object.keys(vars).map((k) => [k, process.env[k]]),
  );
  Object.assign(process.env, vars);
  try {
    return fn();
  } finally {
    for (const [k, v] of Object.entries(old))
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
  }
}

test("a scenario run uses the .nvmrc Node, names it first in its log, and refuses a missing one", () => {
  const NVM_DIR = nvm("v22.9.0", "v22.10.1", "v24.1.0");
  for (const [nvmrc, expect] of [
    ["22\n", "v22.10.1"],
    ["v25\n", null],
  ]) {
    const p = scenarioProject(nvmrc);
    useProject({ home: p.hidden, state: join(p.dir, "state") });
    const r = withEnv(
      { NVM_DIR, FACTORY_ENGINE_HOME: join(p.dir, "engine") },
      () =>
        runScenarios({
          id: "i40",
          sha: p.head,
          repoRoot: p.work,
          setup: "node -v > ../setup-ran.txt",
        }),
    );
    const log = readFileSync(r.log, "utf8");
    if (expect) {
      assert.equal(r.passed, true, log);
      assert.match(log.split("\n")[0], new RegExp(expect));
      assert.match(log, new RegExp(`\\n${expect}\\n`));
    } else {
      assert.equal(r.passed, false);
      assert.match(failureReport(r.failure), /Node 25 isn't installed/);
      assert.match(failureReport(r.failure), /nvm install 25/);
      assert.doesNotMatch(log, /\$ node -v/);
    }
  }
});

test("the builder's, verifier's and CI fixer's prompts name the .nvmrc Node's install", () => {
  const NVM_DIR = nvm("v22.9.0", "v22.10.1");
  const dir = tmp("node-prompt-");
  const root = join(dir, "repo");
  const state = join(dir, "state");
  mkdirSync(join(root, ".factory", "roles"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default { name: "n", repo: "me/n", paths: { state: ${JSON.stringify(state)}, home: ${JSON.stringify(join(dir, "hidden"))} } };\n`,
  );
  mkdirSync(state, { recursive: true });
  const env = { ...process.env, NVM_DIR };
  for (const k of Object.keys(env)) if (k.startsWith("FACTORY_")) delete env[k];
  Object.assign(env, {
    FACTORY_PROJECT: root,
    FACTORY_ENGINE_HOME: join(dir, "engine"),
    FACTORY_NO_RETRO: "1",
  });
  const prompt = (station) => {
    const item = {
      ...newItem({ id: "i40", kind: "factory", title: "Node", source: {} }),
      station,
      worktree: join(dir, "work"),
    };
    writeFileSync(
      join(state, "state.json"),
      JSON.stringify({ items: { i40: item } }),
    );
    const r = spawnSync(
      process.execPath,
      [FACTORY, "launch", "i40", "--dry-run"],
      { cwd: dir, env, encoding: "utf8" },
    );
    assert.equal(r.status, 0, r.stderr);
    const l = JSON.parse(r.stdout);
    return l.args[l.args.indexOf("--prompt") + 1];
  };
  const bin = join(NVM_DIR, "versions", "node", "v22.10.1", "bin");
  assert.doesNotMatch(prompt("build"), /versions\/node|is the version CI uses/);
  writeFileSync(join(root, ".nvmrc"), "22\n");
  for (const station of ["build", "verify", "ci-fix"]) {
    const text = prompt(station);
    assert.match(text, /Node 22 is the version CI uses/, station);
    assert.ok(text.includes(`PATH=${bin}:$PATH npm test`), station);
  }
});
