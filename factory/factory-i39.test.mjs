// Issue #39: a shared helper sets an item up as it really is at a station (itemAt), and an engine
// item's scenarios follow each new path from there on to the next station. The contract and
// verifier briefs say so.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const ROOT = join(import.meta.dirname, "..");
const read = (f) => readFileSync(join(ROOT, f), "utf8");
const helpers = async () => {
  try {
    return await import("./test-helpers.mjs");
  } catch (e) {
    assert.fail(`factory/test-helpers.mjs has no itemAt: ${e.message}`);
  }
};

const FINDING = "scenario 2 asserts a field the examples never agreed";
const wrong = (p, cwd = p.work) =>
  p.factory(
    cwd,
    "event",
    p.id,
    "scenarios-wrong",
    "--summary",
    "The hidden scenarios check something the owner never agreed.",
    "--detail",
    FINDING,
    "--no-launch",
  );
const inTree = (p, sha, file) =>
  p.git("ls-tree", "--name-only", sha, "--", file) === file;

test("1. Given itemAt('verify'), then the item is at verify with its PR, a pushed build on its branch, hidden scenarios and a passing scenario run at its head", async () => {
  const { itemAt } = await helpers();
  const p = itemAt("verify", { id: "i7" });
  const i = p.state();
  assert.equal(p.id, "i7");
  assert.equal(i.id, "i7");
  assert.equal(i.station, "verify");
  assert.equal(i.branch, "factory/i7");
  assert.equal(i.worktree, p.work);
  assert.ok(Number.isInteger(i.pr) && i.pr > 0, `pr: ${i.pr}`);
  assert.equal(p.git("rev-parse", "--abbrev-ref", "HEAD"), "factory/i7");
  assert.equal(p.remoteHead(), p.head());
  assert.equal(p.git("status", "--porcelain"), "");
  assert.equal(i.verdict ?? null, null);
  assert.equal(i.scenarioRun.sha, p.head());
  assert.equal(i.scenarioRun.passed, true);
  const m = JSON.parse(readFileSync(join(p.hidden, "manifest.json"), "utf8"));
  assert.ok(m.files.length >= 1);
  for (const f of m.files) assert.match(f.to, /factory-i7/);
  assert.ok(readFileSync(join(p.hidden, "interface.md"), "utf8").trim());
});

test("2. Given itemAt('verify'), when the verifier sends verify-pass from the workspace, then the item is at ci with the verdict on the pushed commit that adopted the scenarios", async () => {
  const { itemAt } = await helpers();
  const p = itemAt("verify", {
    id: "i7",
    files: {
      "tests/factory-i7-a.test.js": "a1\n",
      "tests/factory-i7-b.test.js": "b1\n",
    },
  });
  const built = p.head();
  p.factory(p.work, "event", "i7", "verify-pass", "--no-launch");
  const i = p.state();
  assert.equal(i.station, "ci");
  const now = p.head();
  assert.notEqual(now, built);
  assert.equal(i.verdict.sha, now);
  assert.equal(i.verdict.scenariosAdded, true);
  assert.equal(p.remoteHead(), now);
  assert.deepEqual(
    p.git("diff", "--name-only", `${built}..${now}`).split("\n"),
    ["tests/factory-i7-a.test.js", "tests/factory-i7-b.test.js"],
  );
  assert.deepEqual(i.scenarioFiles, [
    "tests/factory-i7-a.test.js",
    "tests/factory-i7-b.test.js",
  ]);
});

test("3. Given itemAt('ci'), then the scenarios are already committed and pushed on the PR branch, with a verdict on its head and a passing scenario run", async () => {
  const { itemAt } = await helpers();
  const p = itemAt("ci", {
    id: "i8",
    files: { "tests/factory-i8.test.js": "one\n" },
  });
  const i = p.state();
  assert.equal(i.station, "ci");
  const head = p.head();
  assert.equal(p.remoteHead(), head);
  assert.equal(p.git("status", "--porcelain"), "");
  assert.ok(inTree(p, head, "tests/factory-i8.test.js"));
  assert.equal(p.git("show", `${head}:tests/factory-i8.test.js`), "one");
  assert.equal(i.verdict.sha, head);
  assert.equal(i.verdict.scenariosAdded, true);
  assert.deepEqual(i.scenarioFiles, ["tests/factory-i8.test.js"]);
  assert.equal(i.scenarioRun.passed, true);
});

test("4. Given itemAt('ci-fix') with an item patch, then it is at ci-fix with the scenarios adopted, a verdict on its head, and the patch applied", async () => {
  const { itemAt } = await helpers();
  const p = itemAt("ci-fix", { id: "i8", item: { ciFixes: 2 } });
  const i = p.state();
  assert.equal(i.station, "ci-fix");
  assert.equal(i.ciFixes, 2);
  assert.equal(i.verdict.sha, p.head());
  assert.equal(i.verdict.scenariosAdded, true);
  assert.ok(i.scenarioFiles.length >= 1);
  for (const f of i.scenarioFiles) assert.ok(inTree(p, p.head(), f), f);
  assert.equal(i.scenarioRun.passed, true);
});

test("5. Given itemAt('ci-fix') with two adopted scenarios, when the CI fixer sends scenarios-wrong, the contract fixes one and sends contract-ok, and the verifier passes it, then the item ends at ci with the verdict on a new commit changing only that file", async () => {
  const { itemAt } = await helpers();
  const p = itemAt("ci-fix", {
    id: "i30",
    files: {
      "tests/factory-i30-a.test.js": "a1\n",
      "tests/factory-i30-b.test.js": "b1\n",
    },
  });
  const before = p.head();
  wrong(p);
  let i = p.state();
  assert.equal(i.station, "contract");
  assert.equal(i.history.at(-1).detail, FINDING);
  assert.equal(i.history.at(-1).by, "ci-fixer");
  p.writeScenario("tests/factory-i30-b.test.js", "b2\n");
  p.factory(p.root, "event", "i30", "contract-ok", "--no-launch");
  assert.equal(p.state().station, "verify");
  p.save({ scenarioRun: { sha: p.head(), passed: true } });
  p.factory(p.work, "event", "i30", "verify-pass", "--no-launch");
  i = p.state();
  assert.equal(i.station, "ci");
  const now = p.head();
  assert.notEqual(now, before);
  assert.equal(i.verdict.sha, now);
  assert.equal(p.remoteHead(), now);
  assert.equal(
    p.git("diff", "--name-only", `${before}..${now}`),
    "tests/factory-i30-b.test.js",
  );
  assert.equal(p.git("show", `${now}:tests/factory-i30-b.test.js`), "b2");
  assert.equal(p.git("status", "--porcelain"), "");
});

test("6. Given itemAt('verify'), when the verifier sends scenarios-wrong and the contract sends contract-ok, then verify-pass after a passing run ends at ci with the scenarios adopted", async () => {
  const { itemAt } = await helpers();
  const p = itemAt("verify", { id: "i9" });
  const built = p.head();
  wrong(p);
  assert.equal(p.state().station, "contract");
  assert.equal(p.state().history.at(-1).by, "verifier");
  p.factory(p.root, "event", "i9", "contract-ok", "--no-launch");
  assert.equal(p.state().station, "verify");
  p.save({ scenarioRun: { sha: p.head(), passed: true } });
  p.factory(p.work, "event", "i9", "verify-pass", "--no-launch");
  const i = p.state();
  assert.equal(i.station, "ci");
  assert.notEqual(p.head(), built);
  assert.equal(i.verdict.sha, p.head());
  assert.equal(i.verdict.scenariosAdded, true);
  for (const f of i.scenarioFiles) assert.ok(inTree(p, p.head(), f), f);
});

test("7. Given itemAt('build'), when the builder sends scenarios-wrong from its workspace, then it is refused with the events it may send, and the item stays at build", async () => {
  const { itemAt } = await helpers();
  const p = itemAt("build", { id: "i9" });
  const r = p.run(
    p.work,
    "event",
    "i9",
    "scenarios-wrong",
    "--detail",
    FINDING,
    "--no-launch",
  );
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /builder of i9 may send only/);
  assert.equal(p.state().station, "build");
});

test("8. Given two items made with itemAt, when one moves on, then the other's project and state are untouched", async () => {
  const { itemAt } = await helpers();
  const a = itemAt("verify", { id: "i9" });
  const b = itemAt("verify", { id: "i9" });
  assert.notEqual(a.dir, b.dir);
  a.factory(a.work, "event", "i9", "verify-pass", "--no-launch");
  assert.equal(a.state().station, "ci");
  assert.equal(b.state().station, "verify");
  assert.equal(b.state().verdict ?? null, null);
});

test("9. The scenarios-wrong tests made their own temp projects: now they set items up with itemAt", () => {
  for (const f of [
    "factory/scenarios-wrong-command.test.mjs",
    "factory/factory-i30-cli.test.mjs",
  ]) {
    const text = read(f);
    assert.match(
      text,
      /import\s*\{[^}]*\bitemAt\b[^}]*\}\s*from\s*["']\.\/test-helpers\.mjs["']/,
      `${f} imports itemAt from ./test-helpers.mjs`,
    );
    assert.doesNotMatch(text, /mkdtempSync/, `${f} makes no temp project`);
    assert.doesNotMatch(text, /state\.json/, `${f} writes no state of its own`);
  }
});

// Step 3 of a brief: from its "3. **" to its "4. **".
const step = (text, n) => {
  const start = text.indexOf(`\n${n}. **`);
  assert.ok(start >= 0, `no step ${n}`);
  const end = text.indexOf(`\n${n + 1}. **`, start);
  return text.slice(start, end < 0 ? undefined : end);
};

test("10. The contract brief's step 3 asks an engine item that adds or changes a transition for one scenario per origin station, from itemAt, through the new path and on to the next station", () => {
  const s = step(read(".factory/roles/contract.md"), 3);
  assert.match(s, /factory\/test-helpers\.mjs/);
  assert.match(s, /itemAt\(/);
  assert.match(s, /engine/i);
  assert.match(s, /transition/i);
  assert.match(s, /origin/i);
  assert.match(s, /next station/i);
  assert.match(s, /verify-pass/);
});

test("11. The verifier brief has it check that such a scenario exists for each origin station", () => {
  const text = read(".factory/roles/verifier.md");
  assert.match(text, /itemAt/);
  assert.match(text, /each origin/i);
  assert.match(text, /transition/i);
});
