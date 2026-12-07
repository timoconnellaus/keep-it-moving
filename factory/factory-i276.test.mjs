// i276: the engine's tests run with no git identity, as CI does (issue #276, with #236's settings).
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { itemAt } from "./test-helpers.mjs";

const ROOT = realpathSync(join(import.meta.dirname, ".."));
const TEST_ENV = join(ROOT, "factory", "test-env.mjs");
const TEST_GITCONFIG = join(ROOT, "factory", "test.gitconfig");
const GLOB = "factory/*.test.mjs";

const tmp = (name) =>
  realpathSync(mkdtempSync(join(tmpdir(), `i276-${name}-`)));

function needsSettings() {
  assert.ok(
    existsSync(TEST_ENV),
    "factory/test-env.mjs exists: the engine tests' git settings",
  );
  assert.ok(
    existsSync(TEST_GITCONFIG),
    "factory/test.gitconfig exists: the engine tests' git config",
  );
}

// A developer's machine: its own git config names a user and makes branches main, and the shell
// names an author and committer.
function devMachineEnv(out) {
  const home = tmp("home");
  const conf =
    "[user]\n\tname = Dev Machine\n\temail = dev@machine.example\n[init]\n\tdefaultBranch = main\n";
  writeFileSync(join(home, ".gitconfig"), conf);
  const env = {
    ...process.env,
    HOME: home,
    GIT_CONFIG_GLOBAL: join(home, ".gitconfig"),
    GIT_AUTHOR_NAME: "Shell Author",
    GIT_AUTHOR_EMAIL: "shell-author@example.com",
    GIT_COMMITTER_NAME: "Shell Committer",
    GIT_COMMITTER_EMAIL: "shell-committer@example.com",
    EMAIL: "shell@example.com",
    I276_OUT: out,
  };
  // A test run of its own, not a child of this one.
  delete env.NODE_TEST_CONTEXT;
  delete env.GIT_CONFIG_NOSYSTEM;
  for (const k of Object.keys(env)) if (k.startsWith("FACTORY_")) delete env[k];
  return env;
}

// What a test sees: its git settings, a commit that names no user, a commit that names its own,
// the branch of a git init without -b, and what a child process of the test sees.
const PROBE = `import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const dir = realpathSync(mkdtempSync(join(tmpdir(), "i276-probe-")));
const git = (...a) => spawnSync("git", a, { cwd: dir, encoding: "utf8" });
git("init", "-q");
writeFileSync(join(dir, "a.txt"), "a\\n");
git("add", "a.txt");
const bare = git("commit", "-q", "-m", "names no user");
const named = git("-c", "user.name=Probe Person", "-c", "user.email=probe@example.com", "commit", "-q", "-m", "names its own user");
const author = git("log", "-1", "--format=%an <%ae>|%cn <%ce>").stdout.trim();
const branch = git("symbolic-ref", "--short", "HEAD").stdout.trim();
const child = spawnSync("sh", ["-c", 'printf "%s|%s|%s|%s|%s|%s|%s" "\${GIT_CONFIG_GLOBAL-unset}" "\${GIT_CONFIG_NOSYSTEM-unset}" "\${GIT_AUTHOR_NAME-unset}" "\${GIT_AUTHOR_EMAIL-unset}" "\${GIT_COMMITTER_NAME-unset}" "\${GIT_COMMITTER_EMAIL-unset}" "\${EMAIL-unset}"'], { encoding: "utf8" }).stdout;
const e = process.env;
writeFileSync(e.I276_OUT, JSON.stringify({
  cwd: realpathSync(process.cwd()),
  env: {
    GIT_CONFIG_GLOBAL: e.GIT_CONFIG_GLOBAL ?? null,
    GIT_CONFIG_NOSYSTEM: e.GIT_CONFIG_NOSYSTEM ?? null,
    GIT_AUTHOR_NAME: e.GIT_AUTHOR_NAME ?? null,
    GIT_AUTHOR_EMAIL: e.GIT_AUTHOR_EMAIL ?? null,
    GIT_COMMITTER_NAME: e.GIT_COMMITTER_NAME ?? null,
    GIT_COMMITTER_EMAIL: e.GIT_COMMITTER_EMAIL ?? null,
    EMAIL: e.EMAIL ?? null,
  },
  bare: { status: bare.status, stderr: bare.stderr },
  named: { status: named.status, stderr: named.stderr },
  author,
  branch,
  child,
}));
`;

function probeFile() {
  const dir = tmp("probe-file");
  const file = join(dir, "probe.test.mjs");
  writeFileSync(file, PROBE);
  return { dir, file, out: join(dir, "out.json") };
}

const real = (p) => (existsSync(p) ? realpathSync(p) : p);

test("1. with factory/test-env.mjs imported, a commit in a repository with no user fails: auto-detection is disabled", () => {
  needsSettings();
  const p = probeFile();
  const r = spawnSync(process.execPath, ["--import", TEST_ENV, p.file], {
    cwd: ROOT,
    env: devMachineEnv(p.out),
    encoding: "utf8",
  });
  assert.equal(r.status, 0, `the probe ran: ${r.stderr}`);
  const seen = JSON.parse(readFileSync(p.out, "utf8"));
  assert.notEqual(seen.bare.status, 0, "the commit that names no user fails");
  assert.match(seen.bare.stderr, /auto-detection is disabled/);
  assert.match(seen.bare.stderr, /Author identity unknown/);
});

test("2. on a machine whose git config names a user, npm run test:factory's tests commit as nobody but the user they name", () => {
  needsSettings();
  const script = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"))
    .scripts["test:factory"];
  assert.ok(
    script.includes(GLOB),
    `test:factory still runs ${GLOB}: ${script}`,
  );
  const p = probeFile();
  // npm run test:factory's own command, run on the probe in place of the engine's test files.
  const r = spawnSync("sh", ["-c", script.replace(GLOB, p.file)], {
    cwd: ROOT,
    env: devMachineEnv(p.out),
    encoding: "utf8",
  });
  assert.equal(r.status, 0, `the probe ran: ${r.stdout}${r.stderr}`);
  const seen = JSON.parse(readFileSync(p.out, "utf8"));
  assert.notEqual(
    seen.bare.status,
    0,
    "a commit naming no user doesn't take the machine's",
  );
  assert.match(seen.bare.stderr, /auto-detection is disabled/);
  assert.equal(seen.named.status, 0, `named commit: ${seen.named.stderr}`);
  assert.equal(
    seen.author,
    "Probe Person <probe@example.com>|Probe Person <probe@example.com>",
    "a test that names its own user commits as that user",
  );
  assert.ok(isAbsolute(seen.env.GIT_CONFIG_GLOBAL ?? ""));
  assert.equal(real(seen.env.GIT_CONFIG_GLOBAL), TEST_GITCONFIG);
  assert.equal(seen.env.GIT_CONFIG_NOSYSTEM, "1");
});

test("3. GIT_AUTHOR_*, GIT_COMMITTER_* and EMAIL set in the shell are unset in the test and its child processes", () => {
  needsSettings();
  const script = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"))
    .scripts["test:factory"];
  const p = probeFile();
  const r = spawnSync("sh", ["-c", script.replace(GLOB, p.file)], {
    cwd: ROOT,
    env: devMachineEnv(p.out),
    encoding: "utf8",
  });
  assert.equal(r.status, 0, `the probe ran: ${r.stdout}${r.stderr}`);
  const seen = JSON.parse(readFileSync(p.out, "utf8"));
  assert.deepEqual(
    {
      GIT_AUTHOR_NAME: seen.env.GIT_AUTHOR_NAME,
      GIT_AUTHOR_EMAIL: seen.env.GIT_AUTHOR_EMAIL,
      GIT_COMMITTER_NAME: seen.env.GIT_COMMITTER_NAME,
      GIT_COMMITTER_EMAIL: seen.env.GIT_COMMITTER_EMAIL,
      EMAIL: seen.env.EMAIL,
    },
    {
      GIT_AUTHOR_NAME: null,
      GIT_AUTHOR_EMAIL: null,
      GIT_COMMITTER_NAME: null,
      GIT_COMMITTER_EMAIL: null,
      EMAIL: null,
    },
  );
  const [global, nosystem, ...who] = seen.child.split("|");
  assert.equal(
    real(global),
    TEST_GITCONFIG,
    "a child process has the test config too",
  );
  assert.equal(nosystem, "1");
  assert.deepEqual(who, ["unset", "unset", "unset", "unset", "unset"]);
});

test("4/5. factory/test.gitconfig makes branches master, takes identity from config only, and names no user", () => {
  needsSettings();
  const get = (key) =>
    spawnSync("git", ["config", "--file", TEST_GITCONFIG, "--get", key], {
      encoding: "utf8",
    });
  assert.equal(get("init.defaultBranch").stdout.trim(), "master");
  assert.equal(get("user.useConfigOnly").stdout.trim(), "true");
  assert.notEqual(get("user.name").status, 0, "no user.name");
  assert.notEqual(get("user.email").status, 0, "no user.email");
});

test("7. with factory/test-env.mjs imported, git init without -b makes master, whatever the machine's default", () => {
  needsSettings();
  const p = probeFile();
  const r = spawnSync(process.execPath, ["--import", TEST_ENV, p.file], {
    cwd: ROOT,
    env: devMachineEnv(p.out),
    encoding: "utf8",
  });
  assert.equal(r.status, 0, `the probe ran: ${r.stderr}`);
  assert.equal(JSON.parse(readFileSync(p.out, "utf8")).branch, "master");
});

test("6. a scenario run of an engine item that runs a test file with node --test gives it the same git settings as npm run test:factory", () => {
  needsSettings();
  const id = "i9";
  const to = `factory/factory-${id}.test.mjs`;
  const p = itemAt("verify", { id, files: { [to]: PROBE } });
  // The build carries the engine's test settings, as kim's does.
  mkdirSync(join(p.work, "factory"), { recursive: true });
  copyFileSync(TEST_ENV, join(p.work, "factory", "test-env.mjs"));
  copyFileSync(TEST_GITCONFIG, join(p.work, "factory", "test.gitconfig"));
  copyFileSync(join(ROOT, "package.json"), join(p.work, "package.json"));
  p.git("add", ".");
  p.git("commit", "-q", "-m", "the engine's test settings");
  p.git("push", "-q", "origin", "HEAD");
  const sha = p.head();
  // kim's own config, with this project's state and home, and nothing to install or typecheck.
  writeFileSync(
    join(p.root, ".factory", "config.mjs"),
    `import kimConfig from ${JSON.stringify(pathToFileURL(join(ROOT, ".factory", "config.mjs")).href)};
// No floor in kim to report to.
const { kim: _floor, ...kim } = kimConfig;
export default {
  ...kim,
  paths: { state: ${JSON.stringify(join(p.dir, "state"))}, home: ${JSON.stringify(join(p.dir, "hidden"))} },
  commands: { ...kim.commands, install: "true", typecheck: "true" },
  scenarios: { ...(kim.scenarios ?? {}), setup: "true" },
};
`,
  );
  const out = join(tmp("scenario-out"), "out.json");
  const env = devMachineEnv(out);
  const r = spawnSync(
    process.execPath,
    [join(ROOT, "factory", "factory.mjs"), "scenarios", id, "--sha", sha],
    {
      cwd: p.work,
      env: {
        ...env,
        FACTORY_PROJECT: p.root,
        FACTORY_ENGINE_HOME: join(p.dir, "engine"),
        FACTORY_NO_RETRO: "1",
      },
      encoding: "utf8",
    },
  );
  assert.ok(
    existsSync(out),
    `the scenario ran its test: ${r.stdout}${r.stderr}`,
  );
  const seen = JSON.parse(readFileSync(out, "utf8"));
  assert.ok(isAbsolute(seen.env.GIT_CONFIG_GLOBAL ?? ""), "an absolute path");
  assert.equal(
    real(seen.env.GIT_CONFIG_GLOBAL),
    join(seen.cwd, "factory", "test.gitconfig"),
    "the checkout's own factory/test.gitconfig",
  );
  assert.equal(seen.env.GIT_CONFIG_NOSYSTEM, "1");
  assert.notEqual(seen.bare.status, 0, "a commit naming no user fails");
  assert.match(seen.bare.stderr, /auto-detection is disabled/);
  assert.equal(seen.branch, "master");
  assert.equal(seen.env.GIT_AUTHOR_EMAIL, null);
  assert.match(r.stdout, /PASS at /);
});

test("9. a factory command run outside the tests runs git with the GIT_CONFIG_GLOBAL it was given", () => {
  needsSettings();
  const p = itemAt("verify", { id: "i8" });
  const shim = tmp("shim");
  const log = join(shim, "git.log");
  const realGit = execFileSync("sh", ["-c", "command -v git"], {
    encoding: "utf8",
  }).trim();
  writeFileSync(
    join(shim, "git"),
    `#!/bin/sh\nprintf '%s|%s\\n' "\${GIT_CONFIG_GLOBAL-unset}" "\${GIT_CONFIG_NOSYSTEM-unset}" >> ${JSON.stringify(log)}\nexec ${JSON.stringify(realGit)} "$@"\n`,
  );
  chmodSync(join(shim, "git"), 0o755);
  const mine = join(tmp("own-config"), "gitconfig");
  writeFileSync(
    mine,
    "[user]\n\tname = Owner\n\temail = owner@example.com\n[init]\n\tdefaultBranch = main\n",
  );
  const env = { ...process.env, GIT_CONFIG_GLOBAL: mine };
  delete env.GIT_CONFIG_NOSYSTEM;
  for (const k of Object.keys(env)) if (k.startsWith("FACTORY_")) delete env[k];
  const r = spawnSync(
    process.execPath,
    [
      join(ROOT, "factory", "factory.mjs"),
      "event",
      p.id,
      "verify-pass",
      "--no-launch",
    ],
    {
      cwd: p.work,
      env: {
        ...env,
        PATH: `${shim}:${env.PATH ?? ""}`,
        FACTORY_PROJECT: p.root,
        FACTORY_ENGINE_HOME: join(p.dir, "engine"),
        FACTORY_NO_RETRO: "1",
      },
      encoding: "utf8",
    },
  );
  assert.equal(r.status, 0, `verify-pass: ${r.stdout}${r.stderr}`);
  assert.equal(p.state().station, "ci");
  const calls = readFileSync(log, "utf8").trim().split("\n");
  assert.ok(calls.length > 0, "the engine ran git");
  for (const c of calls) assert.equal(c, `${mine}|unset`);
});
