// Issue #17 through the `factory` command: a block names its class and what would have prevented
// it, a factory fault links the fix issues it waits on, a bare retry of a hold that repeats the one
// before it is refused, and `factory status` shows the hold's class and what waits behind it.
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

// A project (a git repository with a config), its state with items at verify (the first in a
// workspace folder of its own), and a way to run `factory` in it.
function setup(ids = ["i1"]) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "holds-cli-")));
  const root = join(base, "repo");
  mkdirSync(join(root, ".factory"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "holds",
  repo: "me/holds",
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
  const items = Object.fromEntries(
    ids.map((id, k) => [
      id,
      {
        ...newItem({ id, kind: "change", title: `Item ${id}` }),
        station: "verify",
        branch: `factory/${id}`,
        worktree: k === 0 ? worktree : join(base, `ws-${id}`),
        pr: 10 + k,
      },
    ]),
  );
  mkdirSync(join(base, "state"), { recursive: true });
  writeFileSync(
    join(base, "state", "state.json"),
    JSON.stringify({
      version: 1,
      items,
      ranking: [],
      line: "running",
      parallel: 1,
    }),
  );
  // Only this project: none of the factory's settings from the shell running the tests.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("FACTORY_")),
  );
  env.FACTORY_ENGINE_HOME = join(base, "engine");
  env.FACTORY_NO_RETRO = "1";
  const factory = (cwd, ...args) =>
    spawnSync(process.execPath, [FACTORY, ...args, "--project", root], {
      cwd,
      env,
      encoding: "utf8",
    });
  const state = (id = ids[0]) =>
    JSON.parse(readFileSync(join(base, "state", "state.json"), "utf8")).items[
      id
    ];
  return { base, worktree, factory, state };
}

const block = (p, cwd, id, ...extra) =>
  p.factory(
    cwd,
    "event",
    id,
    "blocked",
    "--summary",
    "The walkthrough's caption trips its own test.",
    "--detail",
    "the caption check fails on the factory's own text",
    ...extra,
    "--no-launch",
  );

test("a block needs its class and what would have prevented it", () => {
  const p = setup();
  const noClass = block(p, p.worktree, "i1", "--prevent", "a caption test");
  assert.notEqual(noClass.status, 0);
  assert.match(noClass.stderr, /--class factory\|spec\|product/);
  const noPrevent = block(p, p.worktree, "i1", "--class", "spec");
  assert.notEqual(noPrevent.status, 0);
  assert.match(noPrevent.stderr, /--prevent/);
  assert.equal(p.state().waiting, null);
  const ok = block(
    p,
    p.worktree,
    "i1",
    "--class",
    "spec",
    "--prevent",
    "a caption test",
  );
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(p.state().waiting.class, "spec");
  assert.equal(p.state().waiting.prevent, "a caption test");
});

test("a factory fault links the fix issues it waits on, and status shows who else waits on them", () => {
  const p = setup(["i1", "i2"]);
  const r = block(
    p,
    p.worktree,
    "i1",
    "--factory",
    "--issue",
    "714",
    "--issue",
    "#715",
    "--prevent",
    "a caption test",
  );
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(p.state().waiting.issues, [714, 715]);
  assert.equal(p.state().waiting.class, "factory");
  const other = block(
    p,
    p.base,
    "i2",
    "--class",
    "factory",
    "--issue",
    "715",
    "--prevent",
    "a caption test",
  );
  assert.equal(other.status, 0, other.stderr);
  const status = p.factory(p.base, "status", "i1");
  assert.equal(status.status, 0, status.stderr);
  assert.match(status.stdout, /class factory/);
  assert.match(status.stdout, /waits on #714, #715/);
  assert.match(status.stdout, /waiting behind it: i2: Item i2/);
});

test("a bare retry of a hold that repeats the one before it is refused; one with a detail goes", () => {
  const p = setup();
  const args = ["--class", "product", "--prevent", "a clearer spec"];
  assert.equal(block(p, p.worktree, "i1", ...args).status, 0);
  const first = p.factory(p.base, "event", "i1", "resolve", "--no-launch");
  assert.equal(first.status, 0, first.stderr);
  assert.equal(block(p, p.worktree, "i1", ...args).status, 0);
  assert.equal(p.state().waiting.repeat, true);
  const bare = p.factory(p.base, "event", "i1", "resolve", "--no-launch");
  assert.notEqual(bare.status, 0);
  assert.match(bare.stderr, /the same way/);
  assert.ok(p.state().waiting);
  const reclass = p.factory(
    p.base,
    "event",
    "i1",
    "reclass",
    "--class",
    "spec",
    "--no-launch",
  );
  assert.equal(reclass.status, 0, reclass.stderr);
  assert.equal(p.state().waiting.class, "spec");
  const answered = p.factory(
    p.base,
    "event",
    "i1",
    "resolve",
    "--detail",
    "The spec now says the caption is the item's title.",
    "--no-launch",
  );
  assert.equal(answered.status, 0, answered.stderr);
  assert.equal(p.state().waiting, null);
});
