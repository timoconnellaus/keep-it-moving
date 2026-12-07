// itemAt (test-helpers.mjs): an item at each station as a real item is there, in its own project,
// which the real factory command then drives on.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { itemAt } from "./test-helpers.mjs";

test("every station: a project, a clean workspace on the branch pushed to origin, and a PR", () => {
  for (const station of ["contract", "build", "verify", "ci", "ci-fix"]) {
    const p = itemAt(station);
    const i = p.state();
    assert.equal(i.station, station);
    assert.equal(i.branch, "factory/i1");
    assert.equal(i.worktree, p.work);
    assert.ok(Number.isInteger(i.pr) && i.pr > 0);
    assert.ok(existsSync(join(p.root, ".factory", "config.mjs")));
    assert.ok(existsSync(join(p.root, ".factory", "roles", "contract.md")));
    assert.equal(p.git("branch", "--show-current"), "factory/i1");
    assert.equal(p.git("status", "--porcelain"), "");
    assert.equal(p.remoteHead(), p.head());
    assert.ok(existsSync(join(p.hidden, "interface.md")));
    const m = JSON.parse(readFileSync(join(p.hidden, "manifest.json"), "utf8"));
    assert.deepEqual(
      m.files.map((f) => [f.from, f.to]),
      [["factory-i1.test.js", "tests/factory-i1.test.js"]],
    );
    assert.ok(m.commands.length > 0);
  }
});

test("each call makes its own project", () => {
  const a = itemAt("build");
  const b = itemAt("build");
  assert.notEqual(a.dir, b.dir);
  a.save({ bounces: 3 });
  assert.equal(b.state().bounces, 0);
});

test("at verify: no verdict, and a passing scenario run at the head", () => {
  const p = itemAt("verify");
  const i = p.state();
  assert.equal(i.verdict, null);
  assert.deepEqual(
    { sha: i.scenarioRun.sha, passed: i.scenarioRun.passed },
    { sha: p.head(), passed: true },
  );
  assert.equal(existsSync(join(p.work, "tests/factory-i1.test.js")), false);
});

test("at ci and ci-fix: the scenarios adopted into the PR, with the verdict on that commit", () => {
  for (const station of ["ci", "ci-fix"]) {
    const files = {
      "tests/factory-i7-a.test.js": "a\n",
      "e2e/factory-i7-b.spec.ts": "b\n",
    };
    const p = itemAt(station, { id: "i7", files });
    const i = p.state();
    assert.equal(
      p.git("log", "-1", "--format=%s"),
      "Factory i7: the agreed scenarios as regression tests",
    );
    assert.equal(i.verdict.sha, p.head());
    assert.equal(i.verdict.scenariosAdded, true);
    assert.ok(i.verdict.model && i.verdict.at);
    assert.deepEqual(i.scenarioFiles, Object.keys(files));
    assert.equal(i.scenarioRun.passed, true);
    assert.equal(
      readFileSync(join(p.work, "e2e/factory-i7-b.spec.ts"), "utf8"),
      "b\n",
    );
    assert.equal(
      readFileSync(join(p.hidden, "factory-i7-b.spec.ts"), "utf8"),
      "b\n",
    );
    if (station === "ci-fix") assert.ok(i.ciFixes >= 1);
  }
});

test("opts.item is merged last", () => {
  const p = itemAt("ci-fix", { item: { ciFixes: 2, pr: 44 } });
  assert.equal(p.state().ciFixes, 2);
  assert.equal(p.state().pr, 44);
});

test("from verify, verify-pass ends at ci with the verdict on the new, pushed head", () => {
  const p = itemAt("verify");
  const built = p.head();
  p.factory(p.work, "event", p.id, "verify-pass", "--no-launch");
  const i = p.state();
  assert.equal(i.station, "ci");
  assert.notEqual(p.head(), built);
  assert.equal(i.verdict.sha, p.head());
  assert.equal(p.remoteHead(), p.head());
});

test("factory throws on a refusal, run returns it", () => {
  const p = itemAt("build");
  const args = ["event", p.id, "verify-pass", "--no-launch"];
  assert.throws(() => p.factory(p.work, ...args), /may send only/);
  const r = p.run(p.work, ...args);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /builder of i1 may send only/);
  assert.equal(p.state().station, "build");
});

test("writeScenario and manifest rewrite the hidden scenarios", () => {
  const p = itemAt("ci", { id: "i9" });
  p.writeScenario("tests/factory-i9-new.test.js", "n\n");
  p.manifest(["tests/factory-i9-new.test.js"]);
  assert.equal(
    readFileSync(join(p.hidden, "factory-i9-new.test.js"), "utf8"),
    "n\n",
  );
  const m = JSON.parse(readFileSync(join(p.hidden, "manifest.json"), "utf8"));
  assert.deepEqual(m.files, [
    { from: "factory-i9-new.test.js", to: "tests/factory-i9-new.test.js" },
  ]);
});

// Its fakes (test-fakes.mjs): a session launches with no other setup, and every call is logged.
const launches = (p) =>
  p.fakes
    .calls()
    .filter(
      (c) =>
        c.tool === "orca" && c.args[0] === "agent" && c.args[1] === "launch",
    );

test("an item at build launches as it is: one agent launch in the fakes' log", () => {
  const p = itemAt("build");
  const r = p.run(p.root, "launch", p.id);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(launches(p).length, 1);
});

test("contract-ok from an item at contract moves it to build and launches the builder once", () => {
  const p = itemAt("contract");
  const r = p.run(
    p.work,
    "event",
    p.id,
    "contract-ok",
    "--kind",
    "routine",
    "--size",
    "normal",
  );
  assert.equal(r.status, 0, r.stderr);
  assert.equal(p.state().station, "build");
  assert.equal(launches(p).length, 1);
});

test("opts.answers are the fakes' overrides", () => {
  const p = itemAt("build", {
    answers: {
      gh: { "issue view": { number: 1, title: "Mine" }, "only-mine": "marker" },
    },
  });
  const r = p.run(p.root, "launch", p.id);
  assert.equal(r.status, 0, r.stderr);
  // The item's own fakes answer as the overrides say, where the defaults would not.
  const gh = (...args) =>
    spawnSync(join(p.fakes.bin, "gh"), args, { encoding: "utf8" });
  const view = gh("issue", "view", "1", "--repo", "o/r", "--json", "title");
  assert.equal(view.status, 0, view.stderr);
  assert.deepEqual(JSON.parse(view.stdout), { number: 1, title: "Mine" });
  const mine = gh("only-mine");
  assert.equal(mine.status, 0, mine.stderr);
  assert.equal(mine.stdout.trim(), "marker");
  assert.deepEqual(p.fakes.calls().at(-1), { tool: "gh", args: ["only-mine"] });
});
