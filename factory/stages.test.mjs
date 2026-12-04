// Issue #73: the stages are read from origin/main, fetched, in a worktree the engine owns, never
// from the installed checkout's working tree. A fetch that fails reads nothing.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readMainStages } from "./stages.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const tmp = (name) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)));
const git = (cwd, ...a) =>
  execFileSync("git", ["-c", "user.email=f@x", "-c", "user.name=f", ...a], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

// Stage 35 as the fixture's `stages.read` sees it: steps 1 and 2 built, 6 and 7 not; step 7
// needs the steps in `needs`.
function spec(needs) {
  const steps = [1, 2, 6, 7].map((n) => ({
    id: String(n),
    text: `Step ${n}.`,
    state: n <= 2 ? "built" : "not built",
    needs: n === 7 ? needs.map((x) => ({ stage: 35, step: String(x) })) : [],
  }));
  return { stage: 35, name: "Invoices", steps };
}

// The config's reader: every not-built step whose needs are all built is next.
const CONFIG = (state, hidden) => `import { readFileSync } from "node:fs";
import { join } from "node:path";
export default {
  name: "seventy-three",
  repo: "me/seventy-three",
  paths: { state: ${JSON.stringify(state)}, home: ${JSON.stringify(hidden)} },
  stages: {
    read: (root) => {
      const s = JSON.parse(readFileSync(join(root, "stages.json"), "utf8"));
      const built = new Set(s.steps.filter((x) => x.state === "built").map((x) => x.id));
      const next = s.steps.filter(
        (x) => x.state === "not built" && x.needs.every((n) => built.has(n.step)),
      );
      return [{
        stage: s.stage, name: s.name, file: "stages.json",
        built: built.size, total: s.steps.length, inProgress: 0,
        next: next.map((x) => ({ id: x.id, text: x.text })), steps: s.steps,
      }];
    },
  },
};
`;

// An origin (bare), the owner's checkout cut from it with step 7 needing steps 1 and 2, and then
// a push to origin's main (from another clone) that adds step 6 to step 7's needs.
function setup() {
  const base = tmp("i73");
  const origin = join(base, "origin.git");
  const root = join(base, "checkout");
  const other = join(base, "other");
  const state = join(base, "state");
  git(base, "init", "-q", "--bare", "-b", "main", origin);
  git(base, "clone", "-q", origin, root);
  mkdirSync(join(root, ".factory"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    CONFIG(state, join(base, "hidden")),
  );
  writeFileSync(join(root, "stages.json"), JSON.stringify(spec([1, 2])));
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "stage 35");
  git(root, "push", "-q", "origin", "HEAD:main");
  git(base, "clone", "-q", origin, other);
  writeFileSync(join(other, "stages.json"), JSON.stringify(spec([1, 2, 6])));
  git(other, "commit", "-q", "-am", "step 7 needs step 6");
  git(other, "push", "-q", "origin", "HEAD:main");
  mkdirSync(state, { recursive: true });
  writeFileSync(
    join(state, "state.json"),
    JSON.stringify({
      version: 1,
      items: {},
      ranking: [35],
      line: "running",
      parallel: 1,
    }),
  );
  // Only what the command needs, so no setting of the session running the tests leaks in.
  const env = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    TMPDIR: process.env.TMPDIR ?? tmpdir(),
    FACTORY_NO_RETRO: "1",
    // The machine's own engine home (its projects and sessions cap) stays out of it.
    FACTORY_ENGINE_HOME: join(base, "engine"),
  };
  const factory = (...args) =>
    execFileSync(process.execPath, [FACTORY, ...args, "--project", root], {
      cwd: root,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  return { base, origin, root, other, state, factory };
}

const read = (root) => [
  JSON.parse(readFileSync(join(root, "stages.json"), "utf8")),
];
const needsOf7 = (stages) =>
  stages[0].steps.find((x) => x.id === "7").needs.map((n) => n.step);

test("the stages come from origin/main, fetched, not the checkout's working tree", () => {
  const { base, root, other } = setup();
  const dir = join(base, "state", "main");
  const r = readMainStages({ root, mainBranch: "main", dir, read });
  assert.equal(r.error, null);
  assert.equal(r.sha, git(other, "rev-parse", "HEAD"));
  assert.deepEqual(needsOf7(r.stages), ["1", "2", "6"]);
  // The owner's checkout is left as it was: its commit and its files.
  assert.deepEqual(needsOf7(read(root)), ["1", "2"]);
  assert.notEqual(git(root, "rev-parse", "HEAD"), r.sha);
  assert.equal(git(root, "status", "--porcelain"), "");
});

test("the engine's worktree is kept, and moved to origin/main on the next read", () => {
  const { base, root, other } = setup();
  const dir = join(base, "state", "main");
  readMainStages({ root, dir, read });
  // A stray file and an edit in the engine's worktree don't survive the next read.
  writeFileSync(join(dir, "stray.txt"), "x");
  writeFileSync(join(dir, "stages.json"), "{}");
  writeFileSync(join(other, "stages.json"), JSON.stringify(spec([6])));
  git(other, "commit", "-q", "-am", "step 7 needs only step 6");
  git(other, "push", "-q", "origin", "HEAD:main");
  const r = readMainStages({ root, dir, read });
  assert.equal(r.error, null);
  assert.equal(r.sha, git(other, "rev-parse", "HEAD"));
  assert.deepEqual(needsOf7(r.stages), ["6"]);
  assert.equal(existsSync(join(dir, "stray.txt")), false);
  assert.equal(git(dir, "rev-parse", "HEAD"), r.sha);
});

test("a fetch that fails reads no stages, and says why", () => {
  const { base, root, origin } = setup();
  const dir = join(base, "state", "main");
  readMainStages({ root, dir, read });
  renameSync(origin, `${origin}.gone`);
  const r = readMainStages({ root, dir, read });
  assert.deepEqual(r.stages, []);
  assert.match(r.error, /git fetch origin main failed/);
});

test("factory queue doesn't list a step whose need origin/main added after the checkout was cut", () => {
  const { root, state, factory } = setup();
  // The owner's checkout is behind and on another branch, with an edit of its own.
  git(root, "checkout", "-q", "-b", "elsewhere");
  writeFileSync(join(root, "stages.json"), JSON.stringify(spec([])));
  const queued = JSON.parse(factory("queue", "--no-gh", "--json"));
  assert.deepEqual(
    queued.map((i) => i.id),
    ["s35-6"],
    "step 7 needs step 6 on origin/main, which isn't built",
  );
  assert.match(factory("feed", "--dry-run"), /s35-6/);
  assert.throws(
    () => factory("add", "35.7"),
    (e) => /stage 35 step 7 is not ready/.test(String(e.stderr)),
  );
  // The engine's worktree is in the state folder, at origin/main; the owner's checkout is as
  // it was.
  assert.equal(
    git(join(state, "main"), "rev-parse", "HEAD"),
    git(root, "rev-parse", "origin/main"),
  );
  assert.equal(git(root, "rev-parse", "--abbrev-ref", "HEAD"), "elsewhere");
  assert.equal(git(root, "status", "--porcelain"), "M stages.json");
});

test("factory queue lists the step once origin/main says it is ready", () => {
  const { other, factory } = setup();
  const s = JSON.parse(readFileSync(join(other, "stages.json"), "utf8"));
  s.steps.find((x) => x.id === "6").state = "built";
  writeFileSync(join(other, "stages.json"), JSON.stringify(s));
  git(other, "commit", "-q", "-am", "step 6 built");
  git(other, "push", "-q", "origin", "HEAD:main");
  const queued = JSON.parse(factory("queue", "--no-gh", "--json"));
  assert.deepEqual(
    queued.map((i) => i.id),
    ["s35-7"],
  );
});

test("when the fetch fails, factory starts no stage step and says so", () => {
  const { origin, root, factory } = setup();
  // The checkout's own copy says step 7 is ready; origin can't be reached.
  assert.deepEqual(needsOf7(read(root)), ["1", "2"]);
  renameSync(origin, `${origin}.gone`);
  assert.deepEqual(JSON.parse(factory("queue", "--no-gh", "--json")), []);
  assert.doesNotMatch(factory("feed", "--dry-run"), /s35-/);
  assert.throws(
    () => factory("add", "35.7"),
    (e) =>
      /can't be added: the stages weren't read from origin\/main/.test(
        String(e.stderr),
      ),
  );
});
