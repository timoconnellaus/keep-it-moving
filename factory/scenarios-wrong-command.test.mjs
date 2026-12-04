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
  return { root, work, factory, refused, state };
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
