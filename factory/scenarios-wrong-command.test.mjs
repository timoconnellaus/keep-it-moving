// Issue #30, through the factory command: who may send scenarios-wrong, what the contract's
// prompt says, and where contract-ok sends the item after it.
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
import { join } from "node:path";
import { test } from "node:test";
import { newItem } from "./machine.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const SHA = "b17263ea9d5c";
const FINDING = "scenario 3 asserts a status field the examples never agreed";

// A project with one item at `station`, its workspace a folder the item names.
function project(station, extra = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "scenarios-wrong-")));
  const root = join(dir, "repo");
  const work = join(dir, "work");
  mkdirSync(join(root, ".factory", "roles"), { recursive: true });
  mkdirSync(work);
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "sw",
  repo: "me/sw",
  paths: { state: ${JSON.stringify(join(dir, "state"))}, home: ${JSON.stringify(join(dir, "hidden"))} },
};
`,
  );
  writeFileSync(
    join(root, ".factory", "roles", "contract.md"),
    "# Role: contract\n",
  );
  const git = (...a) => execFileSync("git", a, { cwd: root, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  git(
    "-c",
    "user.email=f@x",
    "-c",
    "user.name=f",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "start",
  );
  const item = {
    ...newItem({
      id: "i30",
      kind: "factory",
      title: "Scenarios wrong",
      source: { issue: 30 },
    }),
    station,
    worktree: work,
    branch: "factory/i30",
    pr: 31,
    ...extra,
  };
  // The contract's interface.md, which contract-ok needs (i63).
  mkdirSync(join(dir, "hidden", "scenarios", "i30"), { recursive: true });
  writeFileSync(
    join(dir, "hidden", "scenarios", "i30", "interface.md"),
    "# Interface\n\n- `app.run(input)` returns the result.\n",
  );
  mkdirSync(join(dir, "state"), { recursive: true });
  writeFileSync(
    join(dir, "state", "state.json"),
    JSON.stringify({ items: { i30: item } }),
  );
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("FACTORY_")) delete env[k];
  Object.assign(env, {
    FACTORY_PROJECT: root,
    FACTORY_ENGINE_HOME: join(dir, "engine"),
    FACTORY_NO_RETRO: "1",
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
  const state = () =>
    JSON.parse(readFileSync(join(dir, "state", "state.json"), "utf8")).items
      .i30;
  const save = (patch) => {
    const file = join(dir, "state", "state.json");
    const all = JSON.parse(readFileSync(file, "utf8"));
    all.items.i30 = { ...all.items.i30, ...patch };
    writeFileSync(file, JSON.stringify(all));
  };
  return { dir, root, work, factory, refused, state, save };
}

const send = [
  "event",
  "i30",
  "scenarios-wrong",
  "--detail",
  FINDING,
  "--no-launch",
];

test("the verifier may send scenarios-wrong: the item goes to the contract with the finding", () => {
  const p = project("verify");
  p.factory(p.work, ...send);
  const i = p.state();
  assert.equal(i.station, "contract");
  assert.equal(i.pr, 31);
  assert.equal(i.bounces, 0);
  assert.equal(i.history.at(-1).detail, FINDING);
});

test("the CI fixer may send scenarios-wrong", () => {
  const p = project("ci-fix", {
    ciFixes: 1,
    verdict: { sha: SHA, model: "fable", at: "x" },
  });
  p.factory(p.work, ...send);
  const i = p.state();
  assert.equal(i.station, "contract");
  assert.equal(i.verdict, null);
  assert.equal(i.history.at(-1).by, "ci-fixer");
});

test("the builder may not send scenarios-wrong", () => {
  const p = project("build");
  assert.match(p.refused(p.work, ...send), /builder of i30 may send only/);
  assert.equal(p.state().station, "build");
});

test("the contract may not send scenarios-wrong", () => {
  const p = project("contract");
  assert.match(p.refused(p.work, ...send), /contract of i30 may send only/);
  assert.equal(p.state().station, "contract");
});

test("the contract's prompt carries the finding, and says the build stands", () => {
  const p = project("verify");
  p.factory(p.work, ...send);
  const { role, args } = JSON.parse(
    p.factory(p.root, "launch", "i30", "--dry-run"),
  );
  assert.equal(role, "contract");
  const prompt = args[args.indexOf("--prompt") + 1];
  assert.ok(prompt.includes(FINDING), prompt);
  assert.match(prompt, /scenarios-wrong/);
  assert.match(prompt, /the verifier found your hidden scenarios wrong/);
  assert.match(prompt, /straight back to verify/);
});

test("from the CI fixer, the contract's prompt says the CI fixer found them wrong", () => {
  const p = project("ci-fix", {
    ciFixes: 1,
    verdict: { sha: SHA, model: "fable", at: "x" },
  });
  p.factory(p.work, ...send);
  const { args } = JSON.parse(p.factory(p.root, "launch", "i30", "--dry-run"));
  const prompt = args[args.indexOf("--prompt") + 1];
  assert.ok(prompt.includes(FINDING), prompt);
  assert.match(prompt, /the CI fixer found your hidden scenarios wrong/);
  assert.doesNotMatch(prompt, /the verifier found/);
});

test("contract-ok from there returns to verify, not build", () => {
  const p = project("verify");
  p.factory(p.work, ...send);
  p.factory(
    p.work,
    "event",
    "i30",
    "contract-ok",
    "--detail",
    "scenario 3 fixed",
    "--no-launch",
  );
  const i = p.state();
  assert.equal(i.station, "verify");
  assert.equal(i.bounces, 0);
});

// The workspace as a real clone with an origin, the two hidden scenarios already adopted into
// the PR (as after the first verify-pass), and the item at ci-fix.
function adopted(
  files = {
    "tests/factory-i30-a.test.js": "a1\n",
    "tests/factory-i30-b.test.js": "b1\n",
  },
) {
  const p = project("ci-fix", { ciFixes: 1 });
  const origin = join(p.dir, "origin.git");
  const git = (...a) =>
    execFileSync("git", a, { cwd: p.work, encoding: "utf8" }).trim();
  execFileSync("git", ["init", "-q", "--bare", origin]);
  git("init", "-q", "-b", "factory/i30");
  git("config", "user.email", "f@x");
  git("config", "user.name", "f");
  git("remote", "add", "origin", origin);
  writeFileSync(join(p.work, "app.js"), "built\n");
  git("add", ".");
  git("commit", "-q", "-m", "the build");
  const hidden = join(p.dir, "hidden", "scenarios", "i30");
  mkdirSync(join(p.work, "tests"), { recursive: true });
  mkdirSync(hidden, { recursive: true });
  const manifest = (names) =>
    writeFileSync(
      join(hidden, "manifest.json"),
      JSON.stringify({
        files: names.map((to) => ({ from: to.split("/").at(-1), to })),
        commands: ["node --test tests"],
      }),
    );
  const write = (to, text) => {
    writeFileSync(join(hidden, to.split("/").at(-1)), text);
  };
  for (const [to, text] of Object.entries(files)) {
    write(to, text);
    writeFileSync(join(p.work, to), text);
  }
  manifest(Object.keys(files));
  git("add", ".");
  git(
    "commit",
    "-q",
    "-m",
    "Factory i30: the agreed scenarios as regression tests",
  );
  git("push", "-q", "origin", "HEAD");
  const head = git("rev-parse", "HEAD");
  p.save({
    verdict: { sha: head, model: "fable", at: "x", scenariosAdded: true },
    scenarioFiles: Object.keys(files),
  });
  // The contract's fix, contract-ok, a passing scenario run at the PR's head, and verify-pass.
  const fixAndPass = () => {
    p.factory(p.work, ...send);
    p.factory(p.root, "event", "i30", "contract-ok", "--no-launch");
    assert.equal(p.state().station, "verify");
    p.save({ scenarioRun: { sha: head, passed: true } });
    p.factory(p.work, "event", "i30", "verify-pass", "--no-launch");
  };
  const remoteHead = () =>
    execFileSync("git", ["rev-parse", "factory/i30"], {
      cwd: origin,
      encoding: "utf8",
    }).trim();
  return { p, git, head, write, manifest, fixAndPass, remoteHead };
}

test("a second adoption, after the contract fixes one of two scenarios, ends at ci with the verdict on the new commit", () => {
  const { p, git, head, write, fixAndPass, remoteHead } = adopted();
  write("tests/factory-i30-b.test.js", "b2\n");
  fixAndPass();
  const i = p.state();
  assert.equal(i.station, "ci");
  const now = git("rev-parse", "HEAD");
  assert.notEqual(now, head);
  assert.equal(i.verdict.sha, now);
  assert.equal(i.verdict.scenariosAdded, true);
  assert.equal(remoteHead(), now);
  assert.equal(
    git("diff", "--name-only", `${head}..${now}`),
    "tests/factory-i30-b.test.js",
  );
  assert.equal(
    readFileSync(join(p.work, "tests/factory-i30-b.test.js"), "utf8"),
    "b2\n",
  );
  assert.equal(git("status", "--porcelain"), "");
});

test("a scenario the contract renames leaves the PR, so no stale test stays behind", () => {
  const { p, git, head, write, manifest, fixAndPass } = adopted();
  write("tests/factory-i30-c.test.js", "c1\n");
  manifest(["tests/factory-i30-a.test.js", "tests/factory-i30-c.test.js"]);
  fixAndPass();
  const i = p.state();
  assert.equal(i.station, "ci");
  assert.deepEqual(i.scenarioFiles, [
    "tests/factory-i30-a.test.js",
    "tests/factory-i30-c.test.js",
  ]);
  const now = git("rev-parse", "HEAD");
  assert.equal(i.verdict.sha, now);
  assert.deepEqual(
    git("diff", "--name-status", `${head}..${now}`).split("\n"),
    ["D\ttests/factory-i30-b.test.js", "A\ttests/factory-i30-c.test.js"],
  );
});

test("nothing the contract changed: the verdict stays on the PR's head, with no new commit", () => {
  const { p, git, head, fixAndPass, remoteHead } = adopted();
  fixAndPass();
  const i = p.state();
  assert.equal(i.station, "ci");
  assert.equal(i.verdict.sha, head);
  assert.equal(git("rev-parse", "HEAD"), head);
  assert.equal(remoteHead(), head);
});

test("a removed scenario leaves the script's node --test list too", async () => {
  const { unregisterScriptTests } = await import("./scenarios.mjs");
  const pkg = `${JSON.stringify({ scripts: { lint: "biome check . && node --test scripts/a.test.mjs scripts/b.test.mjs" } }, null, 2)}\n`;
  const out = unregisterScriptTests(pkg, ["scripts/b.test.mjs"]);
  assert.equal(
    JSON.parse(out).scripts.lint,
    "biome check . && node --test scripts/a.test.mjs",
  );
  assert.equal(unregisterScriptTests(out, ["scripts/b.test.mjs"]), null);
});
