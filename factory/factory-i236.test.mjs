// i236 (with #276): the engine's tests run under CI's git settings on every machine. Each example
// stands up a "machine" whose own git config differs from CI's (default branch main, a user, signed
// commits), then runs a test the way `npm run test:factory` does and looks at what git did there.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const ENV_MODULE = join(REPO, "factory", "test-env.mjs");
const GITCONFIG = join(REPO, "factory", "test.gitconfig");
const MARK = "machine-marker-q7z3";
const IDENTITY_VARS = [
  "GIT_AUTHOR_NAME",
  "GIT_AUTHOR_EMAIL",
  "GIT_COMMITTER_NAME",
  "GIT_COMMITTER_EMAIL",
  "EMAIL",
];

function needsSettings() {
  assert.ok(
    existsSync(ENV_MODULE),
    "factory/test-env.mjs sets the engine tests' git settings",
  );
  assert.ok(
    existsSync(GITCONFIG),
    "factory/test.gitconfig holds the engine tests' git config",
  );
}

// A machine whose own git config is not CI's: its branch is main, it has a user, it signs
// commits (with a gpg that leaves a mark and fails), and it carries a made-up marker setting.
function machine({ user = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "i236-machine-"));
  const gpgMark = join(dir, "gpg-was-called");
  const gpg = join(dir, "fake-gpg.sh");
  writeFileSync(gpg, `#!/bin/sh\ntouch "${gpgMark}"\nexit 1\n`);
  chmodSync(gpg, 0o755);
  const config = join(dir, "machine.gitconfig");
  writeFileSync(
    config,
    [
      "[init]",
      "\tdefaultBranch = main",
      ...(user
        ? [
            "[user]",
            `\tname = Machine ${MARK}`,
            `\temail = ${MARK}@example.com`,
          ]
        : []),
      "[commit]",
      "\tgpgsign = true",
      "[gpg]",
      `\tprogram = ${gpg}`,
      "[factory]",
      `\tprobe = ${MARK}`,
      "",
    ].join("\n"),
  );
  return { dir, config, gpgMark };
}

// The environment of a shell on that machine: its git config, nothing of a test runner's.
function machineEnv(m, extra = {}) {
  const env = { ...process.env, GIT_CONFIG_GLOBAL: m.config, ...extra };
  delete env.GIT_CONFIG_NOSYSTEM;
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_OPTIONS;
  for (const k of IDENTITY_VARS) if (!(k in extra)) delete env[k];
  return env;
}

// package.json's test:factory, run on one file in place of the glob.
function testFactoryOn(file) {
  const pkg = JSON.parse(readFileSync(join(REPO, "package.json"), "utf8"));
  const script = pkg.scripts["test:factory"];
  assert.match(
    script,
    /--import \.\/factory\/test-env\.mjs/,
    "test:factory loads factory/test-env.mjs",
  );
  assert.ok(
    script.includes('"factory/*.test.mjs"'),
    `test:factory still runs "factory/*.test.mjs": ${script}`,
  );
  return script.replace('"factory/*.test.mjs"', JSON.stringify(file));
}

// Writes a node:test file whose one test runs `body` (with `out`, `dir`, `join`, `execFileSync`,
// `spawnSync` in scope) and saves `out`, runs it with `command(file)` from the checkout's root on
// the machine, and returns what it saved.
function probe(m, body, { env = {}, command = testFactoryOn } = {}) {
  const file = join(m.dir, "probe.test.mjs");
  const outFile = join(m.dir, "probe-out.json");
  writeFileSync(
    file,
    `import { test } from "node:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
test("probe", () => {
  const out = {};
  const dir = ${JSON.stringify(m.dir)};
  ${body}
  writeFileSync(${JSON.stringify(outFile)}, JSON.stringify(out));
});
`,
  );
  const r = spawnSync("sh", ["-c", command(file)], {
    cwd: REPO,
    env: machineEnv(m, env),
    encoding: "utf8",
  });
  assert.equal(
    r.status,
    0,
    `the probe test ran and passed:\n${r.stdout}\n${r.stderr}`,
  );
  return JSON.parse(readFileSync(outFile, "utf8"));
}

const has = (sha) =>
  spawnSync("git", ["cat-file", "-e", `${sha}^{commit}`], { cwd: REPO })
    .status === 0;

// The tree at `sha`, extracted to a temporary directory.
function treeAt(sha) {
  const dir = mkdtempSync(join(tmpdir(), `i236-${sha}-`));
  execFileSync("sh", ["-c", `git archive ${sha} | tar -x -C "${dir}"`], {
    cwd: REPO,
  });
  return dir;
}

// Runs a test file of an old tree under factory/test-env.mjs, on the machine.
function replay(sha, file, m, pattern = null) {
  const dir = treeAt(sha);
  try {
    const r = spawnSync(
      process.execPath,
      [
        "--import",
        ENV_MODULE,
        "--test",
        "--test-reporter=tap",
        ...(pattern ? [`--test-name-pattern=${pattern}`] : []),
        file,
      ],
      { cwd: dir, env: machineEnv(m), encoding: "utf8" },
    );
    return { ...r, output: `${r.stdout}\n${r.stderr}` };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("1. Given a machine whose git config says init.defaultBranch = main, when npm run test:factory runs a test that calls git init without -b, then that repository's branch is master", () => {
  needsSettings();
  const m = machine();
  // The machine really does make main.
  const plain = join(m.dir, "plain");
  execFileSync("git", ["init", "-q", plain], { env: machineEnv(m) });
  assert.equal(
    execFileSync("git", ["symbolic-ref", "--short", "HEAD"], {
      cwd: plain,
      env: machineEnv(m),
      encoding: "utf8",
    }).trim(),
    "main",
  );
  const out = probe(
    m,
    `const r = join(dir, "repo");
  execFileSync("git", ["init", "-q", r]);
  out.branch = execFileSync("git", ["symbolic-ref", "--short", "HEAD"], { cwd: r, encoding: "utf8" }).trim();`,
  );
  assert.equal(out.branch, "master");
});

test("2. Given factory/test-env.mjs is imported, when a test file runs in a node --test child process, then GIT_CONFIG_GLOBAL is the absolute path of factory/test.gitconfig there too, with GIT_CONFIG_NOSYSTEM=1, in it and in what it spawns", () => {
  needsSettings();
  execFileSync(
    "git",
    ["ls-files", "--error-unmatch", "factory/test.gitconfig"],
    {
      cwd: REPO,
      stdio: "pipe",
    },
  );
  const m = machine();
  const out = probe(
    m,
    `out.global = process.env.GIT_CONFIG_GLOBAL;
  out.nosystem = process.env.GIT_CONFIG_NOSYSTEM;
  out.child = JSON.parse(execFileSync(process.execPath, ["-e", "process.stdout.write(JSON.stringify({ global: process.env.GIT_CONFIG_GLOBAL, nosystem: process.env.GIT_CONFIG_NOSYSTEM }))"], { encoding: "utf8" }));`,
  );
  for (const seen of [out, out.child]) {
    assert.ok(isAbsolute(seen.global), `absolute: ${seen.global}`);
    assert.equal(realpathSync(seen.global), realpathSync(GITCONFIG));
    assert.equal(seen.nosystem, "1");
  }
});

test("3. Given factory/test-env.mjs is imported, when a test runs git commit in a repository with no user set, then the commit fails with auto-detection is disabled, and no commit is made", () => {
  needsSettings();
  const m = machine({ user: false });
  const out = probe(
    m,
    `const r = join(dir, "repo");
  execFileSync("git", ["init", "-q", r]);
  writeFileSync(join(r, "a.txt"), "a\\n");
  execFileSync("git", ["add", "a.txt"], { cwd: r });
  const c = spawnSync("git", ["commit", "-q", "-m", "a"], { cwd: r, encoding: "utf8" });
  out.status = c.status;
  out.stderr = c.stderr;
  out.head = spawnSync("git", ["rev-parse", "-q", "--verify", "HEAD"], { cwd: r }).status;`,
  );
  assert.notEqual(out.status, 0, "the commit failed");
  assert.match(out.stderr, /auto-detection is disabled/);
  assert.notEqual(out.head, 0, "the repository has no commit");
});

test("4. Given a machine whose own git config sets user.name and user.email, when a test under npm run test:factory commits, then no commit uses them: without its own user the commit fails, and with one it is that user's", () => {
  needsSettings();
  const m = machine();
  const out = probe(
    m,
    `const r = join(dir, "repo");
  execFileSync("git", ["init", "-q", r]);
  writeFileSync(join(r, "a.txt"), "a\\n");
  execFileSync("git", ["add", "a.txt"], { cwd: r });
  const bare = spawnSync("git", ["commit", "-q", "-m", "a"], { cwd: r, encoding: "utf8" });
  out.bareStatus = bare.status;
  out.bareStderr = bare.stderr;
  execFileSync("git", ["-c", "user.name=Probe", "-c", "user.email=probe@example.com", "commit", "-q", "-m", "a"], { cwd: r });
  out.author = execFileSync("git", ["log", "-1", "--format=%an <%ae>|%cn <%ce>"], { cwd: r, encoding: "utf8" }).trim();`,
  );
  assert.notEqual(out.bareStatus, 0, "a commit with no user of its own failed");
  assert.match(out.bareStderr, /auto-detection is disabled/);
  assert.equal(
    out.author,
    "Probe <probe@example.com>|Probe <probe@example.com>",
  );
});

test("5. Given a machine whose own git config sets commit.gpgsign = true, when a test under npm run test:factory commits, then the commit is not signed", () => {
  needsSettings();
  const m = machine();
  // The machine really does sign (and its gpg fails).
  const plain = join(m.dir, "plain");
  execFileSync("git", ["init", "-q", plain], { env: machineEnv(m) });
  writeFileSync(join(plain, "a.txt"), "a\n");
  execFileSync("git", ["add", "a.txt"], { cwd: plain, env: machineEnv(m) });
  const signed = spawnSync("git", ["commit", "-q", "-m", "a"], {
    cwd: plain,
    env: machineEnv(m),
    encoding: "utf8",
  });
  assert.notEqual(signed.status, 0, "the machine's own commit tried to sign");
  rmSync(m.gpgMark, { force: true });
  const out = probe(
    m,
    `const r = join(dir, "repo");
  execFileSync("git", ["init", "-q", r]);
  writeFileSync(join(r, "a.txt"), "a\\n");
  execFileSync("git", ["add", "a.txt"], { cwd: r });
  const c = spawnSync("git", ["-c", "user.name=Probe", "-c", "user.email=probe@example.com", "commit", "-q", "-m", "a"], { cwd: r, encoding: "utf8" });
  out.status = c.status;
  out.stderr = c.stderr;
  out.raw = c.status === 0 ? execFileSync("git", ["cat-file", "commit", "HEAD"], { cwd: r, encoding: "utf8" }) : "";`,
  );
  assert.equal(out.status, 0, `the test's commit was made: ${out.stderr}`);
  assert.ok(!out.raw.includes("gpgsig"), "the commit carries no signature");
  assert.ok(!existsSync(m.gpgMark), "gpg was never called");
});

test("6. Given GIT_AUTHOR_NAME, GIT_AUTHOR_EMAIL, GIT_COMMITTER_NAME, GIT_COMMITTER_EMAIL and EMAIL are set in the shell, when factory/test-env.mjs is imported, then they are unset in the test and in its child processes", () => {
  needsSettings();
  const m = machine();
  const shell = {
    GIT_AUTHOR_NAME: `Shell ${MARK}`,
    GIT_AUTHOR_EMAIL: `shell-${MARK}@example.com`,
    GIT_COMMITTER_NAME: `Shell ${MARK}`,
    GIT_COMMITTER_EMAIL: `shell-${MARK}@example.com`,
    EMAIL: `shell-${MARK}@example.com`,
  };
  const out = probe(
    m,
    `const keys = ${JSON.stringify(IDENTITY_VARS)};
  out.here = Object.fromEntries(keys.map((k) => [k, process.env[k] ?? null]));
  out.child = JSON.parse(execFileSync(process.execPath, ["-e", "const keys = " + JSON.stringify(JSON.stringify(keys)) + "; process.stdout.write(JSON.stringify(Object.fromEntries(JSON.parse(keys).map((k) => [k, process.env[k] ?? null]))))"], { encoding: "utf8" }));`,
    { env: shell },
  );
  const none = Object.fromEntries(IDENTITY_VARS.map((k) => [k, null]));
  assert.deepEqual(out.here, none);
  assert.deepEqual(out.child, none);
});

test("7. Given the test helpers as they were at eed69d2 (git init for the checkout without -b main), when factory/build-up-to-main.test.mjs runs with factory/test-env.mjs imported, then it fails on this machine as it did on CI", (t) => {
  needsSettings();
  if (!has("eed69d2")) {
    t.skip("eed69d2 is not in this clone (CI checks out one commit)");
    return;
  }
  const r = replay("eed69d2", "factory/build-up-to-main.test.mjs", machine());
  assert.notEqual(r.status, 0, "the old tests fail");
  assert.match(r.output, /refusing to merge unrelated histories/);
});

test("8. Given the tree at e6c04cb with factory/test-env.mjs imported, when scenario 7 of factory/factory-i52.test.mjs runs, then it fails with Author identity unknown", (t) => {
  needsSettings();
  if (!has("e6c04cb")) {
    t.skip("e6c04cb is not in this clone (CI checks out one commit)");
    return;
  }
  const r = replay(
    "e6c04cb",
    "factory/factory-i52.test.mjs",
    machine(),
    "^7\\. ",
  );
  assert.notEqual(r.status, 0, "scenario 7 fails");
  assert.match(r.output, /# fail 1/);
  assert.match(r.output, /Author identity unknown/);
});

test("9. Given the tree at b3262fb (the CI fix) with factory/test-env.mjs imported, when scenario 7 of factory/factory-i52.test.mjs runs, then it passes", (t) => {
  needsSettings();
  if (!has("b3262fb")) {
    t.skip("b3262fb is not in this clone (CI checks out one commit)");
    return;
  }
  const r = replay(
    "b3262fb",
    "factory/factory-i52.test.mjs",
    machine(),
    "^7\\. ",
  );
  assert.equal(r.status, 0, r.output);
  assert.match(r.output, /# pass 1/);
});

test("10. Given a scenario run of an engine item, when its manifest runs a test file with node --test in the form the contract's brief names, then the test gets the same GIT_CONFIG_GLOBAL and GIT_CONFIG_NOSYSTEM as npm run test:factory", () => {
  needsSettings();
  const form = "node --import ./factory/test-env.mjs --test";
  for (const brief of ["contract.md", "builder.md"]) {
    const text = readFileSync(join(REPO, ".factory", "roles", brief), "utf8");
    assert.ok(
      text.includes(form),
      `.factory/roles/${brief} names an engine test file's command as ${form} <file>`,
    );
  }
  const m = machine();
  const body = `out.global = process.env.GIT_CONFIG_GLOBAL; out.nosystem = process.env.GIT_CONFIG_NOSYSTEM;`;
  const viaScript = probe(m, body);
  const viaForm = probe(m, body, {
    command: (file) => `${form} ${JSON.stringify(file)}`,
  });
  assert.deepEqual(viaForm, viaScript);
  assert.equal(realpathSync(viaForm.global), realpathSync(GITCONFIG));
  assert.equal(viaForm.nosystem, "1");
});

test("11. Given a factory command run outside the tests, when it runs git, then the engine leaves GIT_CONFIG_GLOBAL as the machine has it and git reads the machine's config", () => {
  needsSettings();
  const m = machine();
  const repo = join(m.dir, "work");
  execFileSync("git", ["init", "-q", repo], { env: machineEnv(m) });
  const modules = [
    "context.mjs",
    "machine.mjs",
    "scenarios.mjs",
    "checks.mjs",
    "workspace.mjs",
    "merge-queue.mjs",
    "verify.mjs",
    "launch.mjs",
  ].map((f) => JSON.stringify(join(REPO, "factory", f)));
  const script = `
const mods = [${modules.join(", ")}];
for (const f of mods) await import(f);
const { sh, identity } = await import(mods[0]);
process.stdout.write(JSON.stringify({
  global: process.env.GIT_CONFIG_GLOBAL ?? null,
  nosystem: process.env.GIT_CONFIG_NOSYSTEM ?? null,
  probe: sh("git", ["config", "--global", "factory.probe"], { cwd: ${JSON.stringify(repo)} }).trim(),
  identity: identity(${JSON.stringify(repo)}),
}));
`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: repo,
    env: machineEnv(m),
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.global, m.config);
  assert.equal(out.nosystem, null);
  assert.equal(out.probe, MARK, "git read the machine's own config");
  assert.deepEqual(
    out.identity,
    [],
    "the engine's commit uses the machine's own user",
  );
});
