// Issue #30, through the factory command: who may send scenarios-wrong, what the contract's
// prompt says, and where contract-ok sends the item after it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { itemAt } from "./test-helpers.mjs";

const FINDING = "scenario 3 asserts a status field the examples never agreed";

// A project with item i30 at `station`, as a real item is there (test-helpers.mjs).
function project(station, opts = {}) {
  const p = itemAt(station, { id: "i30", ...opts, item: { pr: 31 } });
  const refused = (cwd, ...args) => {
    const r = p.run(cwd, ...args);
    if (r.status === 0)
      assert.fail(`factory ${args.join(" ")} was not refused`);
    return r.stderr;
  };
  return { ...p, refused };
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
  const p = project("ci-fix");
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
  const p = project("ci-fix");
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

// Item i30 at ci-fix with two hidden scenarios already adopted into the PR (as after the first
// verify-pass), and the contract's fix driven on to ci: scenarios-wrong, contract-ok, a passing
// scenario run at the PR's head, and verify-pass.
function adopted(
  files = {
    "tests/factory-i30-a.test.js": "a1\n",
    "tests/factory-i30-b.test.js": "b1\n",
  },
) {
  const p = project("ci-fix", { files });
  const head = p.head();
  const fixAndPass = () => {
    p.factory(p.work, ...send);
    p.factory(p.root, "event", "i30", "contract-ok", "--no-launch");
    assert.equal(p.state().station, "verify");
    p.save({ scenarioRun: { sha: head, passed: true } });
    p.factory(p.work, "event", "i30", "verify-pass", "--no-launch");
  };
  return {
    p,
    git: p.git,
    head,
    write: p.writeScenario,
    manifest: p.manifest,
    fixAndPass,
    remoteHead: p.remoteHead,
  };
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
