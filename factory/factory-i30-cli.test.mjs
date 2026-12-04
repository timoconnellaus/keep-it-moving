// Issue #30, through the `factory` command: the verifier and the CI fixer may send
// scenarios-wrong from their item's workspace (the builder may not), and the contract session that
// follows is told the finding in its prompt.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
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
const FINDING =
  "scenario 4 asserts a `waiting.reason` wording the issue never agreed";

const tmp = (name) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)));

// A project (a git repository with a config), its state with one item at `station`, and the
// item's workspace folder.
function setup(station, extra = {}) {
  const base = tmp("i30-cli");
  const root = join(base, "repo");
  mkdirSync(join(root, ".factory"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "thirty",
  repo: "me/thirty",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, ".home"))} },
};
`,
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
  const worktree = join(base, "workspace");
  mkdirSync(worktree, { recursive: true });
  const item = {
    ...newItem({
      id: "i30",
      kind: "factory",
      title: "Scenarios wrong",
      source: { issue: 30 },
    }),
    station,
    branch: "factory/i30",
    worktree,
    pr: 31,
    ...extra,
  };
  // The contract's interface.md, which contract-ok needs (i63).
  mkdirSync(join(base, ".home", "scenarios", "i30"), { recursive: true });
  writeFileSync(
    join(base, ".home", "scenarios", "i30", "interface.md"),
    "# Interface\n\n- `app.run(input)` returns the result.\n",
  );
  mkdirSync(join(base, "state"), { recursive: true });
  writeFileSync(
    join(base, "state", "state.json"),
    JSON.stringify(
      {
        version: 1,
        items: { i30: item },
        ranking: [],
        line: "running",
        parallel: 1,
      },
      null,
      2,
    ),
  );
  const env = {
    ...process.env,
    FACTORY_ENGINE_HOME: join(base, "engine"),
    FACTORY_NO_RETRO: "1",
  };
  for (const k of [
    "FACTORY_HOME",
    "FACTORY_SHARED",
    "FACTORY_PROJECT",
    "FACTORY_REPO",
  ])
    delete env[k];
  const factory = (cwd, ...args) =>
    spawnSync(process.execPath, [FACTORY, ...args, "--project", root], {
      cwd,
      env,
      encoding: "utf8",
    });
  const state = () =>
    JSON.parse(readFileSync(join(base, "state", "state.json"), "utf8")).items
      .i30;
  return { base, root, worktree, factory, state };
}

const sendWrong = (p, cwd = p.worktree, finding = FINDING) =>
  p.factory(
    cwd,
    "event",
    "i30",
    "scenarios-wrong",
    "--detail",
    finding,
    "--summary",
    "The hidden scenarios check something the owner never agreed.",
    "--no-launch",
  );

test("1. Given an item at verify, when the verifier sends scenarios-wrong from its workspace, then the item is at the contract with the finding", () => {
  const p = setup("verify");
  const r = sendWrong(p);
  assert.equal(r.status, 0, r.stderr);
  const i = p.state();
  assert.equal(i.station, "contract");
  assert.equal(i.waiting, null);
  assert.equal(i.history.at(-1).event, "scenarios-wrong");
  assert.equal(i.history.at(-1).detail, FINDING);
  assert.equal(i.pr, 31);
});

test("2. Given an item at ci-fix, when the CI fixer sends scenarios-wrong from its workspace, then the item is at the contract", () => {
  const p = setup("ci-fix", {
    verdict: { sha: "b17263ea9d5c", model: "fable", at: "x" },
    ciFixes: 1,
  });
  const r = sendWrong(p);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(p.state().station, "contract");
  assert.equal(p.state().history.at(-1).detail, FINDING);
});

test("3. Given an item at build, when the builder sends scenarios-wrong from its workspace, then it is refused and the item stays at build", () => {
  // The verifier of another item at verify may send it: the event exists.
  const v = setup("verify");
  const ok = sendWrong(v);
  assert.equal(ok.status, 0, ok.stderr);
  const p = setup("build");
  const r = sendWrong(p);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /refused/);
  assert.equal(p.state().station, "build");
});

test("4. Given an item at the contract, when the contract session sends scenarios-wrong, then it is refused", () => {
  const v = setup("verify");
  assert.equal(sendWrong(v).status, 0);
  const p = setup("contract");
  const r = sendWrong(p);
  assert.notEqual(r.status, 0);
  assert.equal(p.state().station, "contract");
});

test("5. Given the verifier sent scenarios-wrong, when the contract's session is launched, then its prompt names the event and carries the finding", () => {
  const p = setup("verify");
  assert.equal(sendWrong(p).status, 0);
  const r = p.factory(p.base, "launch", "i30", "--dry-run");
  assert.equal(r.status, 0, r.stderr);
  const launched = JSON.parse(r.stdout);
  assert.equal(launched.role, "contract");
  const prompt = launched.args[launched.args.indexOf("--prompt") + 1];
  assert.match(prompt, /You are the contract for factory item i30/);
  assert.ok(prompt.includes("scenarios-wrong"), prompt);
  assert.ok(prompt.includes(FINDING), prompt);
});

test("6. Given the contract fixed the scenarios, when it sends contract-ok from the workspace, then the item is back at verify with its PR", () => {
  const p = setup("verify");
  assert.equal(sendWrong(p).status, 0);
  const r = p.factory(
    p.worktree,
    "event",
    "i30",
    "contract-ok",
    "--detail",
    "9 scenarios",
    "--no-launch",
  );
  assert.equal(r.status, 0, r.stderr);
  const i = p.state();
  assert.equal(i.station, "verify");
  assert.equal(i.pr, 31);
  assert.equal(i.bounces, 0);
});
