// Issues #236 and #276: the engine's tests run under CI's git settings on every machine. No git
// user (a commit that names none fails, as on CI's runner), git init makes master, and no
// identity from the shell; a scenario run of kim's engine items gets the same settings through
// kim's `scenarios.env`, and the engine outside the tests runs git as its caller's.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadProject, validate } from "./project.mjs";
import { runEnv, runScenarios } from "./scenarios.mjs";
import { useProject } from "./store.mjs";

const HERE = import.meta.dirname;
const ROOT = join(HERE, "..");
const TEST_ENV = join(HERE, "test-env.mjs");
const TEST_GITCONFIG = join(HERE, "test.gitconfig");
const IDENTITY = [
  "GIT_AUTHOR_NAME",
  "GIT_AUTHOR_EMAIL",
  "GIT_COMMITTER_NAME",
  "GIT_COMMITTER_EMAIL",
  "EMAIL",
];
const tmp = (p) => realpathSync(mkdtempSync(join(tmpdir(), p)));

// A machine whose own git config has a user, main as the default branch and signed commits, and
// a shell that names an identity: everything the test settings must hide.
function machine() {
  const dir = tmp("machine-");
  const home = join(dir, "home");
  mkdirSync(home);
  const own = join(home, ".gitconfig");
  writeFileSync(
    own,
    "[user]\n\tname = Machine User\n\temail = machine@example.com\n[init]\n\tdefaultBranch = main\n[commit]\n\tgpgsign = true\n",
  );
  const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, "x") };
  delete env.NODE_TEST_CONTEXT;
  delete env.GIT_CONFIG_NOSYSTEM;
  Object.assign(env, {
    GIT_CONFIG_GLOBAL: own,
    GIT_AUTHOR_NAME: "Shell Author",
    GIT_AUTHOR_EMAIL: "shell-author@example.com",
    GIT_COMMITTER_NAME: "Shell Committer",
    GIT_COMMITTER_EMAIL: "shell-committer@example.com",
    EMAIL: "shell@example.com",
  });
  return { dir, env };
}

// Runs `script` (an .mjs file's text) with `node --import factory/test-env.mjs` on `m`'s machine.
function underTestEnv(m, script) {
  const file = join(m.dir, "script.mjs");
  writeFileSync(file, script);
  const r = spawnSync(process.execPath, ["--import", TEST_ENV, file], {
    cwd: m.dir,
    env: m.env,
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

// What a repository's commit looks like, and git's own answer, from inside the settings.
const PROBE = `
import { spawnSync, execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
const git = (cwd, ...a) => spawnSync("git", a, { cwd, encoding: "utf8" });
const out = {};
const repo = join(process.cwd(), "repo");
mkdirSync(repo);
git(repo, "init", "-q");
out.branch = git(repo, "symbolic-ref", "--short", "HEAD").stdout.trim();
const bare = git(repo, "commit", "-q", "--allow-empty", "-m", "no user");
out.bare = { status: bare.status, stderr: bare.stderr };
const named = git(repo, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-q", "--allow-empty", "-m", "named");
out.named = { status: named.status, stderr: named.stderr };
out.who = git(repo, "log", "-1", "--format=%an <%ae>|%cn <%ce>|%G?").stdout.trim();
git(repo, "config", "user.name", "Repo");
git(repo, "config", "user.email", "repo@example.com");
out.repoCommit = git(repo, "commit", "-q", "--allow-empty", "-m", "repo user").status;
out.repoWho = git(repo, "log", "-1", "--format=%an <%ae>|%cn <%ce>").stdout.trim();
out.env = Object.fromEntries(${JSON.stringify(["GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM", ...IDENTITY])}.map((k) => [k, process.env[k] ?? null]));
out.childEnv = execFileSync("sh", ["-c", "env"], { encoding: "utf8" });
out.childNode = execFileSync(process.execPath, ["-e", "console.log(JSON.stringify(process.env))"], { encoding: "utf8" });
console.log(JSON.stringify(out));
`;

test("factory/test.gitconfig makes master, uses only configured users, and names none", () => {
  const get = (key) =>
    spawnSync("git", ["config", "--file", TEST_GITCONFIG, "--get", key], {
      encoding: "utf8",
    });
  assert.equal(get("init.defaultBranch").stdout.trim(), "master");
  assert.equal(get("user.useConfigOnly").stdout.trim(), "true");
  assert.notEqual(get("user.name").status, 0);
  assert.notEqual(get("user.email").status, 0);
});

test("under the test settings a commit with no user fails, whatever the machine and shell say", () => {
  const out = underTestEnv(machine(), PROBE);
  assert.notEqual(out.bare.status, 0);
  assert.match(out.bare.stderr, /Author identity unknown/);
  assert.match(out.bare.stderr, /auto-detection is disabled/);
});

test("under the test settings a commit that names its user is that user's, unsigned", () => {
  const out = underTestEnv(machine(), PROBE);
  assert.equal(out.named.status, 0, out.named.stderr);
  const [author, committer, sig] = out.who.split("|");
  assert.equal(author, "Test <test@example.com>");
  assert.equal(committer, "Test <test@example.com>");
  assert.equal(sig, "N");
  assert.equal(out.repoCommit, 0);
  assert.equal(out.repoWho, "Repo <repo@example.com>|Repo <repo@example.com>");
});

test("under the test settings git init without -b makes master", () => {
  assert.equal(underTestEnv(machine(), PROBE).branch, "master");
});

test("the test settings reach the test and every child it spawns, with no shell identity", () => {
  const out = underTestEnv(machine(), PROBE);
  assert.equal(out.env.GIT_CONFIG_GLOBAL, TEST_GITCONFIG);
  assert.equal(out.env.GIT_CONFIG_NOSYSTEM, "1");
  for (const k of IDENTITY) assert.equal(out.env[k], null, k);
  const sh = Object.fromEntries(
    out.childEnv
      .split("\n")
      .filter((l) => l.includes("="))
      .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
  );
  const node = JSON.parse(out.childNode);
  for (const env of [sh, node]) {
    assert.equal(env.GIT_CONFIG_GLOBAL, TEST_GITCONFIG);
    assert.equal(env.GIT_CONFIG_NOSYSTEM, "1");
    for (const k of IDENTITY) assert.equal(env[k], undefined, k);
  }
});

test("npm run test:factory loads the test settings for the engine's test files", () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  assert.equal(
    pkg.scripts["test:factory"],
    'node --import ./factory/test-env.mjs --test "factory/*.test.mjs"',
  );
});

test("a node --test file run under the test settings sees them", () => {
  const m = machine();
  const file = join(m.dir, "seen.test.mjs");
  writeFileSync(
    file,
    `import { test } from "node:test";
import { writeFileSync } from "node:fs";
test("seen", () => writeFileSync(${JSON.stringify(join(m.dir, "seen.json"))}, JSON.stringify(process.env)));
`,
  );
  const r = spawnSync(
    process.execPath,
    ["--import", TEST_ENV, "--test", file],
    { cwd: m.dir, env: m.env, encoding: "utf8" },
  );
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const seen = JSON.parse(readFileSync(join(m.dir, "seen.json"), "utf8"));
  assert.equal(seen.GIT_CONFIG_GLOBAL, TEST_GITCONFIG);
  assert.equal(seen.GIT_CONFIG_NOSYSTEM, "1");
  for (const k of IDENTITY) assert.equal(seen[k], undefined, k);
});

test("a scenario command's environment: strings set, null removes, a path is the checkout's", () => {
  const env = runEnv(
    { PATH: "/bin", GIT_AUTHOR_EMAIL: "a@x", KEEP: "k" },
    "/runs/i1",
    {
      GIT_CONFIG_GLOBAL: { path: "factory/test.gitconfig" },
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_EMAIL: null,
    },
    { CI: "1" },
  );
  assert.deepEqual(env, {
    PATH: "/bin",
    KEEP: "k",
    CI: "1",
    GIT_CONFIG_GLOBAL: "/runs/i1/factory/test.gitconfig",
    GIT_CONFIG_NOSYSTEM: "1",
  });
  assert.deepEqual(runEnv({ A: "1" }, "/c", null, { B: "2" }), {
    A: "1",
    B: "2",
  });
});

test("the project config validates scenarios.env", () => {
  const base = { name: "p", repo: "me/p" };
  const ok = validate({
    ...base,
    scenarios: {
      env: { A: "1", B: null, C: { path: "factory/test.gitconfig" } },
    },
  });
  assert.deepEqual(ok.scenarios.env, {
    A: "1",
    B: null,
    C: { path: "factory/test.gitconfig" },
  });
  assert.equal(validate(base).scenarios.env, null);
  for (const env of [
    "A=1",
    { "A-B": "1" },
    { A: 1 },
    { A: { path: "/abs" } },
    { A: { path: "../out" } },
    { A: { path: "x", other: 1 } },
  ])
    assert.throws(
      () => validate({ ...base, scenarios: { env } }),
      /scenarios\.env/,
      JSON.stringify(env),
    );
});

test("kim's config gives a scenario run the test settings, and keeps its other settings", async () => {
  const P = await loadProject(ROOT, { factories: false });
  assert.deepEqual(P.scenarios.env, {
    GIT_CONFIG_GLOBAL: { path: "factory/test.gitconfig" },
    GIT_CONFIG_NOSYSTEM: "1",
    ...Object.fromEntries(IDENTITY.map((k) => [k, null])),
  });
  assert.equal(P.scenarios.setup, "bun install --frozen-lockfile");
  assert.equal(P.ports.env, "E2E_PORT");
});

test("a scenario run with the test settings gives its node --test file the checkout's, and no shell identity", () => {
  const m = machine();
  const work = join(m.dir, "work");
  const origin = join(m.dir, "origin.git");
  const hidden = join(m.dir, "hidden");
  mkdirSync(join(work, "factory"), { recursive: true });
  const git = (cwd, ...a) =>
    execFileSync("git", a, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
  git(m.dir, "init", "-q", "--bare", "-b", "main", origin);
  git(work, "init", "-q", "-b", "factory/i9");
  git(work, "remote", "add", "origin", origin);
  writeFileSync(
    join(work, "factory", "test.gitconfig"),
    readFileSync(TEST_GITCONFIG),
  );
  git(work, "add", ".");
  git(
    work,
    "-c",
    "user.email=f@x",
    "-c",
    "user.name=f",
    "commit",
    "-q",
    "-m",
    "the build",
  );
  git(work, "push", "-q", "origin", "HEAD");
  const scen = join(hidden, "scenarios", "i9");
  mkdirSync(scen, { recursive: true });
  writeFileSync(
    join(scen, "env.test.mjs"),
    `import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
test("env", () => {
  const c = spawnSync("git", ["commit", "--allow-empty", "-m", "x"], { encoding: "utf8" });
  writeFileSync("../seen-" + process.pid + ".json", JSON.stringify({ env: process.env, cwd: process.cwd(), commit: c.status, stderr: c.stderr }));
});
`,
  );
  writeFileSync(
    join(scen, "manifest.json"),
    JSON.stringify({
      files: [{ from: "env.test.mjs", to: "factory/factory-i9.test.mjs" }],
      commands: ["node --test factory/factory-i9.test.mjs"],
    }),
  );
  useProject({ home: hidden, state: join(m.dir, "state") });
  const P = validate({
    name: "p",
    repo: "me/p",
    scenarios: {
      env: {
        GIT_CONFIG_GLOBAL: { path: "factory/test.gitconfig" },
        GIT_CONFIG_NOSYSTEM: "1",
        ...Object.fromEntries(IDENTITY.map((k) => [k, null])),
      },
    },
  });
  // The shell that starts the factory has a machine's user and identity.
  const old = { ...process.env };
  Object.assign(process.env, m.env, {
    FACTORY_ENGINE_HOME: join(m.dir, "engine"),
  });
  delete process.env.GIT_CONFIG_NOSYSTEM;
  delete process.env.NODE_TEST_CONTEXT;
  let r;
  try {
    r = runScenarios({
      id: "i9",
      sha: git(work, "rev-parse", "HEAD"),
      repoRoot: work,
      keep: true,
      env: P.scenarios.env,
    });
  } finally {
    for (const k of Object.keys(process.env))
      if (!(k in old)) delete process.env[k];
    Object.assign(process.env, old);
  }
  assert.equal(r.passed, true, readFileSync(r.log, "utf8"));
  const runs = join(hidden, "runs");
  const seenFile = readdirSync(runs).find((f) => f.startsWith("seen-"));
  const seen = JSON.parse(readFileSync(join(runs, seenFile), "utf8"));
  assert.equal(
    seen.env.GIT_CONFIG_GLOBAL,
    join(seen.cwd, "factory", "test.gitconfig"),
  );
  assert.equal(seen.env.GIT_CONFIG_NOSYSTEM, "1");
  for (const k of IDENTITY) assert.equal(seen.env[k], undefined, k);
  assert.notEqual(seen.commit, 0);
  assert.match(seen.stderr, /auto-detection is disabled/);
});

test("no engine module loads the test settings or sets git's config for its own git", () => {
  for (const f of readdirSync(HERE)) {
    if (!f.endsWith(".mjs") || f.endsWith(".test.mjs")) continue;
    if (f === "test-env.mjs" || f === "test-helpers.mjs") continue;
    const text = readFileSync(join(HERE, f), "utf8");
    assert.doesNotMatch(
      text,
      /(import|from)\s*\(?\s*["'][^"']*test-env\.mjs/,
      f,
    );
    assert.doesNotMatch(text, /GIT_CONFIG_(GLOBAL|NOSYSTEM)/, f);
  }
});
