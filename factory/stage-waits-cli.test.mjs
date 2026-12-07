// Issue #43, through the `factory` command: a stage step whose spec gains a need on a step not
// yet built waits (reconcile sends it back to queued with no hold, and the plan says what it
// waits on), and comes back on its own once that step is built. A dropped step is added afresh,
// by `add` when it is ready, by `feed` when its spec has changed since, its old record kept.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { apply, newItem } from "./machine.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const tmp = (name) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)));
const GIT_ENV = {
  GIT_AUTHOR_NAME: "f",
  GIT_AUTHOR_EMAIL: "f@x",
  GIT_COMMITTER_NAME: "f",
  GIT_COMMITTER_EMAIL: "f@x",
};

// Stage 39: steps 1-3 built, 4 as given, 5 not built, 6 not built needing `needs6` (step ids).
// `next` is what the config's reader says is ready: a not-built step whose needs are all built.
function STAGES({ built4 = false, needs6 = [], text6 = "Step 6." } = {}) {
  const steps = [1, 2, 3, 4, 5, 6].map((id) => ({
    id: String(id),
    text: id === 6 ? text6 : `Step ${id}.`,
    state: id <= 3 || (id === 4 && built4) ? "built" : "not built",
    needs:
      id === 6
        ? needs6.map((n) => ({ stage: 39, step: String(n), raw: `39.${n}` }))
        : [],
  }));
  const built = new Set(
    steps.filter((x) => x.state === "built").map((x) => x.id),
  );
  return [
    {
      stage: 39,
      name: "Ledger",
      file: "docs/stages/39-ledger.md",
      built: built.size,
      total: 6,
      inProgress: 0,
      next: steps.filter(
        (x) =>
          x.state === "not built" && x.needs.every((n) => built.has(n.step)),
      ),
      steps,
    },
  ];
}

function setup({ items = {}, gates = {}, stages = STAGES(), parallel = 3 }) {
  const base = tmp("stage-waits");
  const origin = join(base, "origin.git");
  const upstream = join(base, "upstream");
  const root = join(base, "repo");
  const git = (cwd, ...a) =>
    execFileSync("git", a, {
      cwd,
      env: { ...process.env, ...GIT_ENV },
      stdio: "ignore",
    });
  git(base, "init", "-q", "--bare", "-b", "main", origin);
  git(base, "clone", "-q", origin, upstream);
  git(upstream, "checkout", "-q", "-B", "main");
  mkdirSync(join(upstream, ".factory"), { recursive: true });
  writeFileSync(
    join(upstream, ".factory", "config.mjs"),
    `import { readFileSync } from "node:fs";
import { join } from "node:path";
export default {
  name: "fortythree",
  repo: "me/fortythree",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, "hidden"))} },
  stages: { read: (root) => JSON.parse(readFileSync(join(root, "stages.json"), "utf8")) },
};
`,
  );
  const push = (x) => {
    writeFileSync(join(upstream, "stages.json"), JSON.stringify(x));
    git(upstream, "add", "-A");
    git(upstream, "commit", "-q", "-m", "the stages");
    git(upstream, "push", "-q", "origin", "main");
  };
  push(stages);
  git(base, "clone", "-q", origin, root);

  const bin = join(base, "bin");
  mkdirSync(bin);
  // No issues; a PR is open with nothing to report.
  writeFileSync(
    join(bin, "gh"),
    `#!${process.execPath}
const a = process.argv.slice(2);
if (a[0] === "pr" && a[1] === "view") console.log(JSON.stringify({ state: "OPEN", headRefOid: "a1b2c3d", statusCheckRollup: [] }));
else console.log("[]");
`,
  );
  const worktree = join(base, "workspace");
  mkdirSync(worktree, { recursive: true });
  git(worktree, "init", "-q", "-b", "factory/work");
  writeFileSync(
    join(bin, "orca"),
    `#!/bin/sh\necho '{"path": ${JSON.stringify(worktree)}}'\n`,
  );
  chmodSync(join(bin, "gh"), 0o755);
  chmodSync(join(bin, "orca"), 0o755);
  // An installed guard, so `factory start` can make an item's workspace.
  mkdirSync(join(base, "engine", "bin"), { recursive: true });
  writeFileSync(join(base, "engine", "bin", "guard.mjs"), "");

  mkdirSync(join(base, "state"), { recursive: true });
  const stateFile = join(base, "state", "state.json");
  writeFileSync(
    stateFile,
    JSON.stringify({
      version: 1,
      items,
      gates,
      ranking: [39],
      line: "running",
      parallel,
    }),
  );
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("FACTORY_")),
  );
  Object.assign(env, {
    PATH: `${bin}:${process.env.PATH}`,
    FACTORY_ENGINE_HOME: join(base, "engine"),
    FACTORY_NO_RETRO: "1",
  });
  const factory = (...args) =>
    spawnSync(process.execPath, [FACTORY, ...args, "--project", root], {
      cwd: base,
      env,
      encoding: "utf8",
    });
  const state = () => JSON.parse(readFileSync(stateFile, "utf8"));
  const offline = () =>
    git(root, "remote", "set-url", "origin", join(base, "gone.git"));
  return { factory, state, push, offline };
}

const step = (n, ...events) =>
  events.reduce(
    (i, e) => apply(i, e),
    newItem({
      id: `s39-${n}`,
      kind: "step",
      title: `Ledger: Step ${n}`,
      source: { stage: 39, step: n },
    }),
  );
const HOLD = {
  type: "blocked",
  class: "product",
  detail: "which ledger?",
  summary: "Which ledger?",
};
const out = (r) => `${r.stdout}\n${r.stderr}`;

test("reconcile sends a held contract step whose spec now needs an unbuilt step back to queued, closes its gate, and feed starts it once the step is built", () => {
  const held = { ...step(6, { type: "start" }, HOLD), gate: "g-s39-6" };
  const p = setup({
    items: { "s39-6": held },
    gates: {
      "g-s39-6": { id: "g-s39-6", type: "decision", status: "open" },
    },
    stages: STAGES({ needs6: [4] }),
  });
  const r = p.factory("reconcile");
  assert.equal(r.status, 0, out(r));
  const item = p.state().items["s39-6"];
  assert.equal(item.station, "queued");
  assert.equal(item.waiting, null);
  assert.equal(item.history.at(-1).detail, "waits on 39.4");
  assert.equal(p.state().gates["g-s39-6"].status, "closed");
  // Reconciling again adds nothing.
  p.factory("reconcile");
  assert.equal(p.state().items["s39-6"].history.length, item.history.length);

  assert.match(p.factory("status", "s39-6").stdout, /s39-6 +waits on 39\.4/);
  assert.match(
    p.factory("next").stdout,
    /Nothing queued that can start \(s39-6 waits on 39\.4\)/,
  );
  const start = p.factory("start", "s39-6");
  assert.notEqual(start.status, 0);
  assert.match(start.stderr, /s39-6 waits on 39\.4: /);
  const feed = p.factory("feed");
  assert.equal(feed.status, 0, out(feed));
  assert.match(feed.stdout, /s39-6 waits on 39\.4 \(not fed until then\)/);
  assert.equal(p.state().items["s39-6"].station, "queued");

  p.push(STAGES({ needs6: [4], built4: true }));
  const fed = p.factory("feed");
  assert.equal(fed.status, 0, out(fed));
  assert.equal(p.state().items["s39-6"].station, "contract");
  assert.equal(p.state().items["s39-6"].history.at(-1).event, "start");
});

test("a step sent back to wait frees its place on the line for another queued item", () => {
  const p = setup({
    items: { "s39-6": step(6, { type: "start" }), "s39-5": step(5) },
    stages: STAGES({ needs6: [4] }),
    parallel: 1,
  });
  assert.match(p.factory("feed").stdout, /At capacity/);
  p.factory("reconcile");
  const r = p.factory("feed");
  assert.equal(r.status, 0, out(r));
  assert.equal(p.state().items["s39-5"].station, "contract");
  assert.equal(p.state().items["s39-6"].station, "queued");
});

test("reconcile leaves a step that is still ready, one past the contract with a PR, and everything when the stages weren't read", () => {
  const held = step(6, { type: "start" }, HOLD);
  const atBuild = {
    ...step(5, { type: "start" }, { type: "contract-ok" }),
    pr: 7,
  };
  const ready = setup({ items: { "s39-6": held } });
  ready.factory("reconcile");
  assert.equal(ready.state().items["s39-6"].station, "contract");
  assert.ok(ready.state().items["s39-6"].waiting);

  const stages = STAGES({ needs6: [4] });
  stages[0].steps[4].needs = [{ stage: 39, step: "4", raw: "39.4" }];
  const pr = setup({ items: { "s39-5": atBuild }, stages });
  pr.factory("reconcile");
  assert.equal(pr.state().items["s39-5"].station, "build");

  const off = setup({
    items: { "s39-6": held },
    stages: STAGES({ needs6: [4] }),
  });
  off.offline();
  const r = off.factory("reconcile");
  assert.equal(r.status, 0, out(r));
  assert.equal(off.state().items["s39-6"].station, "contract");
  assert.ok(off.state().items["s39-6"].waiting);
});

test("add re-adds a dropped step that is ready, keeping its old record; refuses one not ready or not dropped", () => {
  const dropped = step(6, { type: "drop", detail: "not now" });
  const p = setup({ items: { "s39-6": dropped } });
  const r = p.factory("add", "39.6");
  assert.equal(r.status, 0, out(r));
  const item = p.state().items["s39-6"];
  assert.equal(item.station, "queued");
  assert.equal(item.history.length, 1);
  assert.equal(item.previous.station, "dropped");
  assert.equal(item.previous.history.at(-1).event, "drop");
  assert.deepEqual(item.spec, { text: "Step 6.", needs: [] });
  const again = p.factory("add", "39.6");
  assert.notEqual(again.status, 0);
  assert.match(again.stderr, /s39-6 is already an item/);

  const notReady = setup({
    items: { "s39-6": dropped },
    stages: STAGES({ needs6: [4] }),
  });
  const refused = notReady.factory("add", "39.6");
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /stage 39 step 6 is not ready/);
  assert.equal(notReady.state().items["s39-6"].previous, undefined);
});

test("feed re-adds and starts a dropped step whose spec changed once it is ready, and passes over one whose spec is the same", () => {
  const p = setup({ items: {}, stages: STAGES({ needs6: [4] }) });
  // Only step 4 and 5 are ready; add 6 once it is, then drop it.
  p.push(STAGES({ needs6: [4], built4: true }));
  assert.equal(p.factory("add", "39.6").status, 0);
  assert.equal(
    p.factory("event", "s39-6", "drop", "--detail", "not now").status,
    0,
  );
  assert.equal(p.state().items["s39-6"].station, "dropped");
  // Unchanged: step 5 is fed, not 6.
  assert.match(
    p.factory("feed", "--dry-run").stdout,
    /would add and start s39-5/,
  );

  const same = setup({ items: {}, stages: STAGES() });
  same.factory("add", "39.6");
  same.factory("event", "s39-6", "drop", "--detail", "not now");
  same.factory("add", "39.5");
  same.factory("event", "s39-5", "drop", "--detail", "not now");
  same.factory("add", "39.4");
  same.factory("event", "s39-4", "drop", "--detail", "not now");
  const none = same.factory("feed");
  assert.equal(none.status, 0, out(none));
  assert.match(none.stdout, /Nothing to feed/);
  assert.equal(same.state().items["s39-6"].station, "dropped");

  // The spec changes (6 now needs 5 too, and its words): not ready, then ready once 5 is built.
  const changed = STAGES({
    needs6: [4, 5],
    built4: true,
    text6: "Step 6, again.",
  });
  same.push(changed);
  changed[0].steps[4].state = "built";
  changed[0].next = changed[0].steps.filter((x) => x.id === "6");
  same.push(changed);
  const fed = same.factory("feed");
  assert.equal(fed.status, 0, out(fed));
  const item = same.state().items["s39-6"];
  assert.equal(item.station, "contract");
  assert.equal(item.previous.station, "dropped");
  assert.deepEqual(item.spec, {
    text: "Step 6, again.",
    needs: ["39.4", "39.5"],
  });
});
