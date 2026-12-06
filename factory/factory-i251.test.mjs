// Factory item i251 (issue #251): every by-design reason for an item having no session is one
// listed table (NO_SESSION_BY_DESIGN), the heartbeat's no-session hold takes its exemptions only
// from it, launch() names its entry on every path that starts no session on purpose, and the
// table's own test fails a reason with no held and not-held case.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import {
  NO_SESSION_BY_DESIGN,
  noSessionByDesign,
  unpairedNoSessionPaths,
} from "./no-session-reasons.mjs";
import { itemAt } from "./test-helpers.mjs";

const HERE = import.meta.dirname;

// A fake gh and orca, first on the PATH of every factory command the tests run: gh files issue
// #77; anything else reads as nothing.
const bin = mkdtempSync(join(tmpdir(), "i251-bin-"));
writeFileSync(
  join(bin, "gh"),
  `#!/usr/bin/env node
const a = process.argv.slice(2);
if (a[0] === "issue" && a[1] === "create") process.stdout.write("https://github.com/me/p/issues/77\\n");
else if (a[0] === "issue" && a[1] === "view") process.stdout.write(JSON.stringify({ state: "OPEN" }));
else process.stdout.write("[]");
`,
  { mode: 0o755 },
);
writeFileSync(join(bin, "orca"), "#!/bin/sh\necho '{}'\n", { mode: 0o755 });
const PATH = process.env.PATH;
process.env.PATH = `${bin}:${PATH}`;

// A process that reads as alive (a scenario run's).
const children = [];
function aliveProcess() {
  const dir = mkdtempSync(join(tmpdir(), "i251-proc-"));
  const file = join(dir, "relay.mjs");
  writeFileSync(file, "setInterval(() => {}, 1000);\n");
  const child = spawn(process.execPath, [file], { stdio: "ignore" });
  children.push(child);
  return child.pid;
}
const deadPid = () => spawnSync(process.execPath, ["-e", ""]).pid;
after(() => {
  for (const c of children) c.kill();
  process.env.PATH = PATH;
});

const beat = (p) => p.factory(p.root, "reconcile");
const holds = (p) =>
  p.state().history.filter((h) => h.event === "blocked").length;
const names = () => NO_SESSION_BY_DESIGN.map((e) => e.name);

function assertNotHeld(p, why) {
  const item = p.state();
  assert.ok(item.waiting == null, `${why}: the item is not held`);
  assert.equal(item.noSession, undefined, `${why}: nothing is noted`);
  assert.equal(holds(p), 0, `${why}: no hold in its history`);
}
function assertHeld(p, station) {
  const item = p.state();
  assert.equal(item.station, station);
  assert.ok(item.waiting, "the item is held");
  assert.equal(item.waiting.class, "factory");
  assert.match(item.waiting.reason, new RegExp(`no session at ${station}`));
}

// origin/main gets an engine whose tests fail (a factory/ folder with no test:factory script), or
// loses it again: with it, the installed engine is behind main's.
function mainEngine(p, present) {
  const clone = mkdtempSync(join(tmpdir(), "i251-main-"));
  const git = (...a) =>
    spawnSync("git", a, { cwd: clone, encoding: "utf8", stdio: "pipe" });
  git("clone", "-q", p.origin, ".");
  git("checkout", "-q", "main");
  if (present) {
    mkdirSync(join(clone, "factory"), { recursive: true });
    writeFileSync(join(clone, "factory", "engine.mjs"), "export {};\n");
  } else git("rm", "-q", "-r", "factory");
  git("add", ".");
  git(
    "-c",
    "user.email=f@example.com",
    "-c",
    "user.name=f",
    "commit",
    "-q",
    "-m",
    present ? "engine" : "no engine",
  );
  const push = git("push", "-q", "origin", "main");
  assert.equal(push.status, 0, push.stderr);
}

// The engine's scenario run for the item, marked with a process alive or gone.
function verifyRun(p, pid) {
  const mark = join(p.dir, "hidden", "runs", `${p.id}.verify-run.json`);
  mkdirSync(dirname(mark), { recursive: true });
  writeFileSync(mark, JSON.stringify({ pid }));
}

// The item's relaunches (issue #127) spent, the last over 40 minutes ago: the next beat that
// still finds no session holds it.
function spendRelaunches(p) {
  const file = join(p.dir, "state", "state.json");
  const s = JSON.parse(readFileSync(file, "utf8"));
  s.items[p.id].noSession = {
    ...s.items[p.id].noSession,
    tries: 3,
    lastTry: new Date(Date.now() - 41 * 60_000).toISOString(),
  };
  writeFileSync(file, JSON.stringify(s, null, 2));
}

const mainRed = { since: new Date().toISOString(), detail: "main's CI: lint" };

test("the table lists engine-behind, verify-run and main-red, each with its predicate", () => {
  assert.ok(Array.isArray(NO_SESSION_BY_DESIGN));
  for (const name of ["engine-behind", "verify-run", "main-red"])
    assert.ok(names().includes(name), `${name} is in ${names().join(", ")}`);
  for (const e of NO_SESSION_BY_DESIGN)
    assert.equal(typeof e.applies, "function", `${e.name} has applies()`);
});

test(
  "1. An item at build with no session while the installed engine is behind main: two beats hold nothing and note nothing",
  { timeout: 300_000 },
  () => {
    assert.ok(names().includes("engine-behind"));
    const p = itemAt("build", { item: { pr: null } });
    mainEngine(p, true);
    beat(p);
    beat(p);
    assertNotHeld(p, "the stale engine starts no session by design");
  },
);

test(
  "2. The same item with the engine up to date: two beats hold it as factory, no session at build",
  { timeout: 300_000 },
  () => {
    const p = itemAt("build", { item: { pr: null } });
    mainEngine(p, true);
    beat(p);
    mainEngine(p, false);
    beat(p);
    assert.equal(p.state().waiting ?? null, null, "one beat holds nothing");
    spendRelaunches(p);
    beat(p);
    assertHeld(p, "build");
  },
);

test(
  "3. An item at verify whose scenario run is alive: two beats hold nothing",
  { timeout: 300_000 },
  () => {
    assert.ok(names().includes("verify-run"));
    const p = itemAt("verify", { item: { pr: null } });
    verifyRun(p, aliveProcess());
    beat(p);
    beat(p);
    assertNotHeld(p, "the scenario run is the station's work");
  },
);

test(
  "4. The same item with its scenario run's process dead: two beats hold it, no session at verify",
  { timeout: 300_000 },
  () => {
    const p = itemAt("verify", { item: { pr: null } });
    verifyRun(p, deadPid());
    beat(p);
    spendRelaunches(p);
    beat(p);
    assertHeld(p, "verify");
  },
);

test(
  "5. An item at ci-fix with mainRed set: two beats hold nothing",
  { timeout: 300_000 },
  () => {
    assert.ok(names().includes("main-red"));
    const p = itemAt("ci-fix", { item: { pr: null, mainRed } });
    beat(p);
    beat(p);
    assertNotHeld(p, "a CI fixer waiting on a red main stopped by design");
    assert.ok(p.state().mainRed, "it still waits on main");
  },
);

test(
  "6. The same item without mainRed: two beats hold it, no session at ci-fix",
  { timeout: 300_000 },
  () => {
    const p = itemAt("ci-fix", { item: { pr: null } });
    beat(p);
    spendRelaunches(p);
    beat(p);
    assertHeld(p, "ci-fix");
  },
);

// A copy of this engine, in its own folder, so a test may change it.
function engineCopy() {
  const dir = mkdtempSync(join(tmpdir(), "i251-engine-"));
  cpSync(HERE, join(dir, "factory"), { recursive: true });
  return join(dir, "factory");
}
const runTableTest = (engine) => {
  // A child node --test inherits NODE_TEST_CONTEXT from this runner and would skip its files.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(
    process.execPath,
    ["--test", join(engine, "no-session-reasons.test.mjs")],
    { cwd: dirname(engine), encoding: "utf8", timeout: 900_000, env },
  );
  return { status: r.status, out: `${r.stdout}\n${r.stderr}` };
};

test(
  "7. An entry added to the table with no fixture: the table's test fails and names it (and passes without it)",
  { timeout: 1_900_000 },
  () => {
    const clean = runTableTest(engineCopy());
    assert.equal(
      clean.status,
      0,
      `the table's test passes as built:\n${clean.out}`,
    );
    const engine = engineCopy();
    appendFileSync(
      join(engine, "no-session-reasons.mjs"),
      '\nNO_SESSION_BY_DESIGN.push({ name: "made-up-reason-q7", applies: () => false });\n',
    );
    const r = runTableTest(engine);
    assert.notEqual(r.status, 0, `the table's test fails:\n${r.out}`);
    assert.match(r.out, /made-up-reason-q7/, "the failure names the entry");
  },
);

test("8. noSessionByDesign with a name not in the table throws and names it; a listed name returns its entry", () => {
  assert.throws(
    () => noSessionByDesign("made-up-reason-q8"),
    /made-up-reason-q8/,
  );
  for (const name of names()) assert.equal(noSessionByDesign(name)?.name, name);
});

const STRAY = [
  "",
  "export function strayNoSession(item) {",
  "  // one",
  "  // two",
  "  // three",
  '  if (item.x) throw new EngineBehind("STRAY-ENGINE-q9");',
  "  // four",
  "  // five",
  "  // six",
  "  return startVerifyRun(item);",
  "}",
  "",
].join("\n");

test(
  "9. A copy of launch.mjs that throws EngineBehind, or returns startVerifyRun, without noSessionByDesign: the check names each line",
  { timeout: 1_000_000 },
  () => {
    const launch = readFileSync(join(HERE, "launch.mjs"), "utf8");
    assert.deepEqual(
      unpairedNoSessionPaths(launch),
      [],
      "launch.mjs as built names an entry on every such path",
    );
    const copy = launch.endsWith("\n") ? launch + STRAY : `${launch}\n${STRAY}`;
    const lines = copy.split("\n");
    const thrown = lines.findIndex((l) => l.includes("STRAY-ENGINE-q9")) + 1;
    const returned =
      lines.findLastIndex((l) => l.includes("return startVerifyRun(item)")) + 1;
    const found = unpairedNoSessionPaths(copy);
    assert.deepEqual(
      found.map((f) => f.line),
      [thrown, returned],
      `both unpaired lines, by number: ${JSON.stringify(found)}`,
    );
    assert.match(found[0].text, /STRAY-ENGINE-q9/);
    assert.match(found[1].text, /return startVerifyRun\(item\)/);

    // The table's own test reads launch.mjs: in a copy with the stray throw, it fails naming it.
    const engine = engineCopy();
    appendFileSync(join(engine, "launch.mjs"), STRAY);
    const r = runTableTest(engine);
    assert.notEqual(r.status, 0, `the table's test fails:\n${r.out}`);
    assert.match(r.out, /STRAY-ENGINE-q9/, "the failure names the line");
  },
);

test(
  "10. An item already held, with no session: two beats leave its hold as it was",
  { timeout: 300_000 },
  () => {
    const p = itemAt("build", {
      item: {
        pr: null,
        waiting: { reason: "blocked: HELD-ALREADY-q10", class: "product" },
      },
    });
    const was = p.state();
    beat(p);
    beat(p);
    const item = p.state();
    assert.deepEqual(item.waiting, was.waiting, "its hold is unchanged");
    assert.equal(item.history.length, was.history.length, "nothing added");
    assert.equal(item.noSession, undefined);
  },
);

test(
  "11. The heartbeat's exemptions come only from the table: with main-red taken out, an item at ci-fix with mainRed is held",
  { timeout: 300_000 },
  async () => {
    const engine = engineCopy();
    appendFileSync(
      join(engine, "no-session-reasons.mjs"),
      '\nNO_SESSION_BY_DESIGN.splice(NO_SESSION_BY_DESIGN.findIndex((e) => e.name === "main-red"), 1);\n',
    );
    const helpers = await import(join(engine, "test-helpers.mjs"));
    const p = helpers.itemAt("ci-fix", { item: { pr: null, mainRed } });
    beat(p);
    spendRelaunches(p);
    beat(p);
    assertHeld(p, "ci-fix");
  },
);
