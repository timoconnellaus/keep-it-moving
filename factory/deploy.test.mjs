// Issue #32: a merged item waits for the owner's Deploy. The machine's deployable station, the
// config's `deploy`, the measures, kim's snapshot, and the deploy itself through the factory
// command, from a clean checkout of main.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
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
import { toSnapshot } from "./kim.mjs";
import { apply, newItem, TransitionError } from "./machine.mjs";
import { measures } from "./measures.mjs";
import { ConfigError, validate } from "./project.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const tmp = (name) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)));

const run = (i, ...events) =>
  events.reduce((x, e) => apply(x, typeof e === "string" ? { type: e } : e), i);
const atMerge = (id = "i1", pr = 11) =>
  run(
    newItem({ id, kind: "change", title: `Item ${id}`, source: { issue: 1 } }),
    "start",
    "contract-ok",
    { type: "built", pr, sha: "abc1234" },
    { type: "verify-pass", sha: "abc1234" },
    { type: "ci-passed", sha: "abc1234" },
  );

test("with a deploy, a merged item waits at deployable; without one it is done", () => {
  assert.equal(
    apply(atMerge(), { type: "merged", sha: "def5678", deploy: true }).station,
    "deployable",
  );
  assert.equal(apply(atMerge(), { type: "merged" }).station, "done");
  const waiting = apply(atMerge(), { type: "merged", deploy: true });
  assert.equal(waiting.waiting, null, "not held: it waits for the Deploy");
  const done = apply(waiting, { type: "deployed", sha: "def5678" });
  assert.equal(done.station, "done");
  assert.equal(done.history.at(-1).event, "deployed");
  assert.throws(() => apply(atMerge(), { type: "deployed" }), TransitionError);
});

test("the config's deploy is { run }, and nothing else", () => {
  const base = { name: "kim", repo: "me/kim" };
  assert.equal(validate(base).deploy, null);
  assert.deepEqual(
    validate({ ...base, deploy: { run: "npm run deploy" } }).deploy,
    { run: "npm run deploy" },
  );
  for (const deploy of [
    { run: "" },
    {},
    { run: "x", gate: true },
    "npm run deploy",
  ])
    assert.throws(
      () => validate({ ...base, deploy }),
      (e) => e instanceof ConfigError && /deploy/.test(e.message),
    );
});

// A deployed item whose merge and deploy are at the given times, so a test can tell them apart.
const deployedAt = (id, pr, mergedAt, deployedAt) => {
  const item = apply(apply(atMerge(id, pr), { type: "merged", deploy: true }), {
    type: "deployed",
  });
  return {
    ...item,
    history: item.history.map((h) =>
      h.event === "merged"
        ? { ...h, at: mergedAt }
        : h.event === "deployed"
          ? { ...h, at: deployedAt }
          : h,
    ),
  };
};

test("measures count an item as merged at its merge, deployed or not", () => {
  const merged = apply(atMerge("i1", 11), { type: "merged", deploy: true });
  const deployed = apply(
    apply(atMerge("i2", 12), { type: "merged", deploy: true }),
    { type: "deployed" },
  );
  const m = measures({ items: [merged, deployed] });
  assert.equal(m.window, 2);
  assert.equal(m.firstPassYield, "100%");
});

test("an escape's 30 days run from the merge, not the deploy", () => {
  const day = 864e5;
  const mergedOn = Date.parse("2026-10-01T00:00:00.000Z");
  const iso = (t) => new Date(t).toISOString();
  // Merged on the 1st, deployed 20 days later; a rework PR 35 days after the merge (15 after
  // the deploy) is outside the window, one 25 days after it is inside.
  const item = deployedAt("i1", 11, iso(mergedOn), iso(mergedOn + 20 * day));
  const late = measures({
    items: [item],
    reworkPrs: [{ reworks: 11, createdAt: iso(mergedOn + 35 * day) }],
  });
  assert.deepEqual(
    late.escaped,
    [],
    "counted from the deploy, it would escape",
  );
  const inside = measures({
    items: [item],
    reworkPrs: [{ reworks: 11, createdAt: iso(mergedOn + 25 * day) }],
  });
  assert.deepEqual(inside.escaped, ["i1"]);
});

test("the window orders items by their merge, not their deploy", () => {
  const items = [];
  // 20 items merged on days 2 to 21 and deployed at once; i0 merged on day 1, deployed on day 30.
  const iso = (d) => new Date(Date.UTC(2026, 9, d)).toISOString();
  items.push(deployedAt("i0", 100, iso(1), iso(30)));
  for (let n = 1; n <= 20; n++)
    items.push(deployedAt(`i${n}`, 100 + n, iso(n + 1), iso(n + 1)));
  const m = measures({
    items,
    rework: [{ item: "i0", pr: 100, cause: "x", at: iso(31) }],
  });
  assert.equal(m.window, 20);
  assert.deepEqual(
    m.escaped,
    [],
    "i0 merged first, so it is out of the window",
  );
});

test("a deployed item's finishedAt in kim's snapshot is its merge, not its deploy", () => {
  const item = deployedAt(
    "i1",
    11,
    "2026-12-01T00:00:00.000Z",
    "2026-12-03T00:00:00.000Z",
  );
  const snap = toSnapshot(
    { items: { i1: item } },
    { plan: { stages: [], ranking: [] } },
  );
  const shown = snap.items.find((i) => i.id === "i1");
  assert.equal(item.station, "done");
  assert.equal(shown.finishedAt, "2026-12-01T00:00:00.000Z");
});

test("kim's snapshot has the Deployable station and the deploy, without its log", () => {
  const merged = apply(atMerge("i1"), { type: "merged", deploy: true });
  const state = {
    items: { i1: merged, i2: atMerge("i2") },
    line: "running",
    deploy: {
      running: false,
      last: {
        at: "2026-12-04T01:00:00.000Z",
        ok: false,
        sha: "0123456789abcdef0123456789abcdef01234567",
        startedAt: "2026-12-04T00:59:00.000Z",
        log: "/somewhere/private/x.log",
      },
    },
  };
  const snap = toSnapshot(state, { plan: { stages: [], ranking: [] } });
  const ids = snap.stations.map((s) => s.id);
  // Retro sits between the merge and the deploy (README.md, "Retros").
  assert.ok(ids.indexOf("retro") === ids.indexOf("merge") + 1);
  assert.ok(ids.indexOf("deployable") === ids.indexOf("retro") + 1);
  assert.deepEqual(snap.deploy, {
    waiting: ["i1"],
    running: false,
    last: {
      at: "2026-12-04T01:00:00.000Z",
      ok: false,
      sha: "0123456789abcdef0123456789abcdef01234567",
    },
  });
  assert.ok(!JSON.stringify(snap).includes("/somewhere/private/"));
  const item = snap.items.find((i) => i.id === "i1");
  assert.equal(item.pr.state, "merged");
  assert.equal(item.finishedAt, merged.history.at(-1).at);
  assert.equal(
    toSnapshot({ items: {} }, { plan: { stages: [], ranking: [] } }).deploy
      .last,
    null,
  );
});

// A project whose origin is a bare repository, with two items merged and waiting, and a deploy
// command that records where it ran and what it saw (into $OUT).
function project(command) {
  const base = tmp("deploy");
  const origin = join(base, "origin.git");
  const dir = join(base, "repo");
  const git = (cwd, ...a) =>
    execFileSync("git", ["-c", "user.email=f@x", "-c", "user.name=f", ...a], {
      cwd,
      encoding: "utf8",
    }).trim();
  mkdirSync(dir);
  git(base, "init", "-q", "--bare", "-b", "main", origin);
  git(dir, "init", "-q", "-b", "main");
  mkdirSync(join(dir, ".factory"));
  const hidden = join(base, "hidden");
  writeFileSync(
    join(dir, ".factory", "config.mjs"),
    `export default {
  name: "shop",
  repo: "me/shop",
  kim: { factory: "fac-shop" },
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(hidden)} },
  deploy: { run: ${JSON.stringify(command)} },
};
`,
  );
  writeFileSync(join(dir, "app.txt"), "one\n");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "one");
  git(dir, "remote", "add", "origin", origin);
  git(dir, "push", "-q", "origin", "main");
  // main moves on at origin (a commit that isn't an item), and the checkout doesn't have it yet.
  const other = join(base, "other");
  git(base, "clone", "-q", origin, other);
  writeFileSync(join(other, "app.txt"), "two\n");
  git(other, "commit", "-q", "-am", "two");
  git(other, "push", "-q", "origin", "main");
  const head = git(other, "rev-parse", "HEAD");
  // Something left in the project's checkout that no deploy should see.
  writeFileSync(join(dir, "app.txt"), "uncommitted\n");
  mkdirSync(join(base, "state"));
  const item = (id) => ({
    ...apply(atMerge(id), { type: "merged", deploy: true }),
    worktree: null,
  });
  const stateFile = join(base, "state", "state.json");
  writeFileSync(
    stateFile,
    JSON.stringify({
      items: { i1: item("i1"), i2: item("i2") },
      line: "running",
      parallel: 1,
      ranking: [],
    }),
  );
  // A stand-in kim that keeps each push, so nothing leaves the machine.
  const bin = join(base, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "kim"),
    `#!/bin/sh\n[ "$2" = push ] && cp "$5" "${join(base, "pushed-")}$$.json"\nexit 0\n`,
    { mode: 0o755 },
  );
  // Only what the command needs: no factory settings from the machine running the tests.
  const env = {
    PATH: `${bin}:${process.env.PATH}`,
    HOME: process.env.HOME,
    FACTORY_ENGINE_HOME: join(base, "engine"),
    FACTORY_NO_RETRO: "1",
    OUT: base,
  };
  const factory = (...args) =>
    spawnSync(process.execPath, [FACTORY, ...args, "--project", dir], {
      cwd: base,
      env,
      encoding: "utf8",
    });
  const state = () => JSON.parse(readFileSync(stateFile, "utf8"));
  const logDir = join(hidden, "deploy", "logs");
  const logs = () => (existsSync(logDir) ? readdirSync(logDir) : []);
  const events = (...list) => {
    const file = join(base, "batch.json");
    writeFileSync(
      file,
      JSON.stringify({
        cursor: 9,
        events: list.map((at, n) => ({
          id: n + 1,
          type: "deploy.requested",
          at,
          payload: {},
        })),
      }),
    );
    return factory("kim", "events", "--file", file);
  };
  return { base, hidden, stateFile, factory, state, logs, events, head };
}

test("one Deploy ships main from a clean checkout and every waiting item goes to done", () => {
  const p = project(
    'git rev-parse HEAD > "$OUT/sha"; cat app.txt > "$OUT/app"; git status --porcelain > "$OUT/status"; echo "$FACTORY_DEPLOY_SHA" > "$OUT/env"; echo deployed-ok',
  );
  const now = new Date().toISOString();
  const r = p.events(now, now);
  assert.equal(r.status, 0, r.stderr);
  const read = (f) => readFileSync(join(p.base, f), "utf8").trim();
  assert.equal(read("sha"), p.head, "origin's head, fetched");
  assert.equal(read("app"), "two");
  assert.equal(read("status"), "", "a clean checkout");
  assert.equal(read("env"), p.head);
  const s = p.state();
  assert.equal(s.items.i1.station, "done");
  assert.equal(s.items.i2.station, "done");
  assert.equal(s.deploy.running, false);
  assert.equal(s.deploy.last.ok, true);
  assert.equal(s.deploy.last.sha, p.head);
  assert.equal(p.logs().length, 1, "two presses in one batch: one deploy");
  assert.match(readFileSync(s.deploy.last.log, "utf8"), /deployed-ok/);
  // kim heard it running (the button says Deploying), then finished.
  const pushed = readdirSync(p.base)
    .filter((f) => f.startsWith("pushed-"))
    .map((f) => JSON.parse(readFileSync(join(p.base, f), "utf8")).deploy);
  assert.ok(pushed.some((d) => d.running && d.waiting.length === 2));
  assert.ok(pushed.some((d) => !d.running && d.last?.ok && !d.waiting.length));
  // Asked again with nothing waiting: nothing runs.
  const again = p.factory("deploy");
  assert.equal(again.status, 0);
  assert.match(again.stdout, /nothing waits to deploy/);
  assert.equal(p.logs().length, 1);
});

test("a failed deploy leaves the items waiting, keeps its log hidden, and Retry runs it again", () => {
  const p = project('echo "secret-token-123"; test -f "$OUT/fixed"');
  const first = p.events(new Date().toISOString());
  assert.equal(first.status, 0, first.stderr);
  let s = p.state();
  assert.equal(s.items.i1.station, "deployable");
  assert.equal(s.items.i1.waiting, null, "not held for the owner");
  assert.equal(s.line, "running");
  assert.equal(s.deploy.last.ok, false);
  assert.equal(s.deploy.last.sha, p.head);
  assert.ok(s.deploy.last.log.startsWith(p.hidden));
  assert.match(readFileSync(s.deploy.last.log, "utf8"), /secret-token-123/);
  assert.ok(!readFileSync(p.stateFile, "utf8").includes("secret-token-123"));
  // A press made before that deploy began is no retry.
  const stale = p.events("2000-01-01T00:00:00.000Z");
  assert.equal(stale.status, 0);
  assert.equal(p.logs().length, 1);
  // Retry, after the fix.
  writeFileSync(join(p.base, "fixed"), "");
  const retry = p.events(new Date(Date.now() + 1000).toISOString());
  assert.equal(retry.status, 0, retry.stderr);
  s = p.state();
  assert.equal(s.items.i1.station, "done");
  assert.equal(s.deploy.last.ok, true);
  assert.equal(p.logs().length, 2);
});

test("a Deploy while one runs is left alone", () => {
  const p = project('touch "$OUT/ran"');
  const s = p.state();
  // This test's own process stands in for the running deploy.
  s.deploy = {
    running: true,
    pid: process.pid,
    startedAt: new Date().toISOString(),
  };
  writeFileSync(p.stateFile, JSON.stringify(s));
  const r = p.factory("deploy");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /running already/);
  assert.ok(!existsSync(join(p.base, "ran")));
  assert.equal(p.state().items.i1.station, "deployable");
});

test("a press made while a deploy ran is left when it fails; one after it finishes retries", () => {
  const p = project('test -f "$OUT/fixed"');
  const first = p.events(new Date().toISOString());
  assert.equal(first.status, 0, first.stderr);
  let s = p.state();
  assert.equal(s.deploy.last.ok, false);
  assert.equal(p.logs().length, 1);
  // Pressed between that deploy's start and its end: it reaches kim in the next batch, with
  // nothing running and the items still waiting, and is left.
  const { startedAt, at } = s.deploy.last;
  const during = new Date(
    (Date.parse(startedAt) + Date.parse(at)) / 2,
  ).toISOString();
  assert.ok(startedAt <= during && during <= at);
  const pressedDuring = p.events(startedAt === at ? startedAt : during);
  assert.equal(pressedDuring.status, 0, pressedDuring.stderr);
  assert.match(pressedDuring.stdout, /before the last deploy finished/);
  assert.equal(p.logs().length, 1, "no second deploy without a Retry");
  assert.equal(p.state().items.i1.station, "deployable");
  // Retry, pressed after it finished.
  writeFileSync(join(p.base, "fixed"), "");
  const retry = p.events(new Date(Date.parse(at) + 1).toISOString());
  assert.equal(retry.status, 0, retry.stderr);
  s = p.state();
  assert.equal(p.logs().length, 2);
  assert.equal(s.deploy.last.ok, true);
  assert.equal(s.items.i1.station, "done");
});
