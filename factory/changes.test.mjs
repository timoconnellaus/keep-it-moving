// Item i135 (issue #135): the machine's log of factory changes, with the coordinator's verdicts,
// and retro fixes the owner can apply from kim. Through the real `factory` command, in a
// throwaway project with its own engine home and a stand-in kim.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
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
import { parseAction } from "./changes.mjs";
import { toRetro } from "./kim.mjs";
import { newItem } from "./machine.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const tmp = (name) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)));
const git = (cwd, ...a) =>
  execFileSync("git", ["-c", "user.email=f@x", "-c", "user.name=f", ...a], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();

const FAKE = `#!/bin/sh
echo '{}'
`;

function project({ models = null, items = [] } = {}) {
  const base = tmp("i135");
  const fake = join(base, "fake");
  mkdirSync(fake, { recursive: true });
  for (const f of ["gh", "orca", "kim"])
    writeFileSync(join(fake, f), FAKE, { mode: 0o755 });
  const root = join(base, "repo");
  mkdirSync(join(root, ".factory"), { recursive: true });
  git(root, "init", "-q", "-b", "main");
  const writeConfig = (m) =>
    writeFileSync(
      join(root, ".factory", "config.mjs"),
      `export default {
  name: "changes-test",
  repo: "me/changes-test",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, "hidden"))} },
  ${m ? `models: ${JSON.stringify(m)},` : ""}
};
`,
    );
  writeConfig(models);
  mkdirSync(join(base, "state"), { recursive: true });
  const seeded = {};
  for (const i of items)
    seeded[i.id] = {
      ...newItem({ id: i.id, kind: "change", title: i.id, source: {} }),
      station: "done",
      ...i.extra,
    };
  writeFileSync(
    join(base, "state", "state.json"),
    JSON.stringify({
      version: 1,
      items: seeded,
      ranking: [],
      line: "running",
      parallel: 3,
      kim: { id: "fac-1", cursor: 0 },
    }),
  );
  const engine = join(base, "engine");
  // An environment of its own, so nothing reaches the machine's real factory.
  const env = {
    PATH: `${fake}:${process.env.PATH}`,
    HOME: base,
    TMPDIR: tmpdir(),
    FACTORY_ENGINE_HOME: engine,
    FACTORY_COMMAND: join(base, "bin", "factory"),
    FACTORY_NO_RETRO: "1",
  };
  const run = (args, script = FACTORY) =>
    spawnSync(process.execPath, [script, ...args, "--project", root], {
      cwd: root,
      env,
      encoding: "utf8",
    });
  const changes = () => {
    const r = run(["changes", "--json"]);
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  const state = () =>
    JSON.parse(readFileSync(join(base, "state", "state.json"), "utf8"));
  const settings = () =>
    JSON.parse(readFileSync(join(engine, "settings.json"), "utf8"));
  let cursor = 0;
  const events = (list) => {
    const file = join(base, "batch.json");
    writeFileSync(
      file,
      JSON.stringify({
        cursor: cursor + list.length,
        events: list.map((e) => ({
          id: ++cursor,
          at: new Date().toISOString(),
          ...e,
        })),
      }),
    );
    return run(["kim", "events", "--file", file]);
  };
  return { base, root, run, changes, state, settings, events, writeConfig };
}

test("an empty log is [], and settings that change log one change each, numbered", () => {
  const p = project();
  assert.deepEqual(p.changes(), []);
  assert.equal(p.run(["parallel", "5"]).status, 0);
  assert.equal(p.run(["parallel", "5"]).status, 0); // the same: nothing
  assert.notEqual(p.run(["parallel", "0"]).status, 0); // refused: nothing
  assert.equal(p.run(["slots", "browser", "3"]).status, 0);
  assert.equal(p.run(["slots"]).status, 0);
  assert.equal(p.run(["browsers", "3"]).status, 0); // the same size
  assert.equal(p.run(["browsers", "4"]).status, 0);
  assert.equal(p.run(["slots", "heavy", "5"]).status, 0);
  assert.notEqual(p.run(["slots", "heavy", "0"]).status, 0);
  assert.equal(p.run(["sessions"]).status, 0);
  assert.equal(p.run(["sessions", "24"]).status, 0);
  assert.equal(p.run(["sessions", "24"]).status, 0);
  const list = p.changes();
  assert.deepEqual(
    list.map((c) => [c.n, c.kind, c.text, c.verdict]),
    [
      [1, "parallel", "parallel 3 → 5", null],
      [2, "slots", "slots browser 2 → 3", null],
      [3, "slots", "slots browser 3 → 4", null],
      [4, "slots", "slots heavy 3 → 5", null],
      [5, "sessions", "sessions 20 → 24", null],
    ],
  );
  for (const c of list) {
    assert.ok(!Number.isNaN(Date.parse(c.at)));
    assert.deepEqual(Object.keys(c).sort(), [
      "at",
      "kind",
      "n",
      "text",
      "verdict",
    ]);
  }
});

test("the coordinator's verdict: set, replaced, refused for no change or no words", () => {
  const p = project();
  p.run(["parallel", "5"]);
  let r = p.run(["change", "verdict", "1", "  more merged per day  "]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /parallel 3 → 5 {2}— more merged per day/);
  assert.equal(p.changes()[0].verdict, "more merged per day");
  p.run(["change", "verdict", "1", "cost per item unchanged"]);
  assert.equal(p.changes()[0].verdict, "cost per item unchanged");
  r = p.run(["change", "verdict", "9", "nope"]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /9/);
  r = p.run(["change", "verdict", "1", "   "]);
  assert.notEqual(r.status, 0);
  r = p.run(["change", "verdict", "1"]);
  assert.notEqual(r.status, 0);
  assert.equal(p.changes()[0].verdict, "cost per item unchanged");
  const text = p.run(["changes"]).stdout;
  assert.match(
    text,
    /^1 {2}\d{4}-\d\d-\d\d \d\d:\d\d {2}parallel 3 → 5 {2}— cost per item unchanged$/m,
  );
});

test("an install logs the engine when its folder's commit is new, not when it is the same", () => {
  const p = project();
  // The engine, from a repository of its own.
  const repo = join(p.base, "engine-src");
  mkdirSync(join(repo, "factory"), { recursive: true });
  for (const x of readdirSync(import.meta.dirname))
    if (x.endsWith(".mjs") || x === "README.md")
      copyFileSync(join(import.meta.dirname, x), join(repo, "factory", x));
  cpSync(
    join(import.meta.dirname, "digests"),
    join(repo, "factory", "digests"),
    {
      recursive: true,
    },
  );
  git(repo, "init", "-q", "-b", "main");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "one");
  const script = join(repo, "factory", "factory.mjs");
  const install = () => {
    const r = p.run(["install", "--no-agent"], script);
    assert.equal(r.status, 0, r.stderr);
  };
  install();
  const engine = () => p.changes().filter((c) => c.kind === "engine");
  assert.equal(engine().length, 1);
  install();
  assert.equal(engine().length, 1);
  writeFileSync(join(repo, "other.txt"), "outside the engine\n");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "outside");
  install();
  assert.equal(engine().length, 1);
  writeFileSync(join(repo, "factory", "note.md"), "inside\n");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "inside");
  install();
  const after = engine();
  assert.equal(after.length, 2);
  const sha = git(repo, "rev-parse", "HEAD");
  assert.match(
    after[1].text,
    new RegExp(`^engine \\w{7} → ${sha.slice(0, 7)}$`),
  );
  // Only engine changes: the models table was seen, not changed.
  assert.deepEqual(
    p.changes().map((c) => c.kind),
    ["engine", "engine"],
  );
});

test("a changed models table logs one change, at install or any later read of the config", () => {
  const p = project({ models: { roles: { retro: "sonnet" } } });
  assert.equal(p.run(["install", "--no-agent"]).status, 0);
  const models = () => p.changes().filter((c) => c.kind === "models");
  assert.equal(models().length, 0);
  p.writeConfig({ roles: { retro: "opus" } });
  assert.equal(p.run(["status"]).status, 0);
  assert.equal(models().length, 1);
  assert.match(models()[0].text, /^models .*sonnet → opus/);
  assert.equal(p.run(["install", "--no-agent"]).status, 0);
  assert.equal(models().length, 1);
});

test("retro --fix and --action are kept; a bad action is refused and nothing saved", () => {
  const p = project({ items: [{ id: "i51" }, { id: "i52" }] });
  let r = p.run([
    "retro",
    "i51",
    "--cause",
    "slots",
    "--fix",
    "Raise the browser slots to 3",
    "--action",
    '{"kind":"slots","pool":"browser","to":3}',
  ]);
  assert.equal(r.status, 0, r.stderr);
  const retro = p.state().items.i51.retro;
  assert.equal(retro.fix, "Raise the browser slots to 3");
  assert.deepEqual(retro.action, { kind: "slots", pool: "browser", to: 3 });
  assert.equal(retro.applied, null);
  for (const bad of [
    "not json",
    '{"kind":"slots","pool":"browser","to":0}',
    '{"kind":"slots","pool":"Browser","to":2}',
    '{"kind":"issue","number":-4}',
    '{"kind":"label","name":"x"}',
  ]) {
    r = p.run(["retro", "i52", "--cause", "x", "--action", bad]);
    assert.notEqual(r.status, 0, bad);
    assert.equal(p.state().items.i52.retro, undefined, bad);
  }
  r = p.run(["retro", "i52", "--cause", "spec", "--issue", "140"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(p.state().items.i52.retro.action, null);
});

test("the owner's apply from kim sets the pool once and logs it; others change nothing", () => {
  const p = project({
    items: [
      {
        id: "i51",
        extra: {
          retro: {
            cause: "slots",
            fix: "Raise the browser slots to 3",
            action: { kind: "slots", pool: "browser", to: 3 },
            applied: null,
          },
        },
      },
      {
        id: "i52",
        extra: {
          retro: {
            cause: "factory",
            issue: 140,
            action: { kind: "issue", number: 140 },
            applied: null,
          },
        },
      },
      { id: "i53", extra: { retro: { cause: "none", action: null } } },
      { id: "i54" },
    ],
  });
  let r = p.events([{ type: "fix.requested", payload: { item: "i51" } }]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(p.settings().slots.browser, 3);
  const list = p.changes();
  assert.deepEqual(
    list.map((c) => [c.kind, c.text]),
    [["slots", "slots browser 2 → 3"]],
  );
  const applied = p.state().items.i51.retro.applied;
  assert.equal(applied.change, list[0].n);
  assert.ok(applied.at);
  r = p.events([
    { type: "fix.requested", payload: { item: "i51" } },
    { type: "fix.requested", payload: { item: "i52" } },
    { type: "fix.requested", payload: { item: "i53" } },
    { type: "fix.requested", payload: { item: "i54" } },
    { type: "fix.requested", payload: { item: "nope" } },
  ]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(p.changes().length, 1);
  assert.deepEqual(p.state().items.i51.retro.applied, applied);
  assert.equal(p.state().kim.cursor, 6);
  // The snapshot: the changes, and each item's retro.
  r = p.run(["kim", "push", "--dry-run"]);
  assert.equal(r.status, 0, r.stderr);
  const snap = JSON.parse(r.stdout);
  assert.deepEqual(
    snap.changes.map((c) => [c.n, c.kind, c.text, c.verdict]),
    [[1, "slots", "slots browser 2 → 3", null]],
  );
  const item = (id) => snap.items.find((i) => i.id === id);
  assert.deepEqual(item("i51").retro, {
    cause: "slots",
    issue: null,
    fix: "Raise the browser slots to 3",
    action: { kind: "slots", pool: "browser", to: 3 },
    applied,
    troubles: [],
    url: null,
    followed: null,
  });
  assert.deepEqual(item("i52").retro.action, { kind: "issue", number: 140 });
  assert.equal(item("i53").retro.action, null);
  assert.equal(item("i54").retro, null);
});

test("the owner's number at a time from kim: the batch's latest is set, logged by the owner and pushed", () => {
  const p = project();
  // Several in one batch, one not a whole number: only the latest whole one is applied.
  const r = p.events([
    { type: "parallel.changed", payload: { to: 4 } },
    { type: "parallel.changed", payload: { to: 2.5 } },
    { type: "parallel.changed", payload: { to: 6 } },
  ]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /parallel 2\.5 from kim ignored/);
  const s = p.state();
  assert.equal(s.parallel, 6);
  assert.ok(Date.parse(s.parallelSince) > 0);
  assert.deepEqual(
    p
      .changes()
      .filter((c) => c.kind === "parallel")
      .map((c) => [c.text, c.by ?? null]),
    [["parallel 3 → 6", "owner"]],
  );
  // The snapshot carries the number and when it was set.
  const dry = p.run(["kim", "push", "--dry-run"]);
  assert.equal(dry.status, 0, dry.stderr);
  const line = JSON.parse(dry.stdout).line;
  assert.equal(line.parallel, 6);
  assert.equal(line.parallelSince, s.parallelSince);
  // A refused one alone changes nothing.
  assert.equal(
    p.events([{ type: "parallel.changed", payload: { to: 0 } }]).status,
    0,
  );
  assert.equal(p.state().parallel, 6);
  // The machine's own `factory parallel` sets the time too, with no `by`.
  assert.equal(p.run(["parallel", "2"]).status, 0);
  const after = p.state();
  assert.equal(after.parallel, 2);
  assert.ok(after.parallelSince >= s.parallelSince);
  assert.deepEqual(
    p
      .changes()
      .filter((c) => c.kind === "parallel")
      .map((c) => [c.text, c.by ?? null]),
    [
      ["parallel 3 → 6", "owner"],
      ["parallel 6 → 2", null],
    ],
  );
});

test("parseAction and toRetro", () => {
  assert.deepEqual(parseAction('{"kind":"issue","number":3}'), {
    kind: "issue",
    number: 3,
  });
  assert.throws(() => parseAction('{"kind":"issue","number":1.5}'));
  assert.throws(() => parseAction('{"kind":"slots","pool":"browser"}'));
  assert.equal(toRetro(undefined), null);
  assert.equal(toRetro({ launchedAt: "x" }), null); // launched, no verdict yet
});
