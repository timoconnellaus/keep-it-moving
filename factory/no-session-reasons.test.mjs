// The by-design reasons for an item having no session (issue #251): every entry of
// NO_SESSION_BY_DESIGN has a fixture here, and each fixture is checked both ways through the
// heartbeat (factory reconcile): with its reason on, two beats note and hold nothing; with it
// off, the item is noted, then held as a factory problem, "no session at <station>". And every
// path in launch.mjs that starts no session on purpose names its entry.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import {
  NO_SESSION_BY_DESIGN,
  noSessionByDesign,
  unpairedNoSessionPaths,
} from "./no-session-reasons.mjs";
import { itemAt } from "./test-helpers.mjs";

// A fake gh and orca, first on the PATH of every factory command the tests run: gh files issue
// #77; anything else reads as nothing.
const bin = mkdtempSync(join(tmpdir(), "no-session-reasons-bin-"));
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

// A process that stays alive, for a scenario run's mark.
const children = [];
function alive() {
  const dir = mkdtempSync(join(tmpdir(), "no-session-reasons-run-"));
  const script = join(dir, "run.mjs");
  writeFileSync(script, "setInterval(() => {}, 1000);\n");
  const child = spawn(process.execPath, [script], { stdio: "ignore" });
  children.push(child);
  return child.pid;
}
after(() => {
  for (const c of children) c.kill();
  process.env.PATH = PATH;
});

const at = (station, item = {}) =>
  itemAt(station, { item: { pr: null, ...item } });
const beat = (p) => p.factory(p.root, "reconcile");
const holds = (p) =>
  p.state().history.filter((h) => h.event === "blocked").length;

// The item's three relaunches (issue #127) tried, the last over 40 minutes ago, so the next beat
// holds it rather than relaunching (a relaunch that happened to succeed would hide the hold).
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

// origin/main gets an engine (a factory/ folder) whose tests fail (no test:factory script): the
// installed engine is then behind main's and no session starts.
function engineOnMain(p) {
  const clone = mkdtempSync(join(tmpdir(), "no-session-reasons-main-"));
  const git = (...a) =>
    spawnSync("git", a, { cwd: clone, encoding: "utf8", stdio: "pipe" });
  git("clone", "-q", p.origin, ".");
  git("checkout", "-q", "main");
  mkdirSync(join(clone, "factory"), { recursive: true });
  writeFileSync(join(clone, "factory", "engine.mjs"), "export {};\n");
  git("add", ".");
  git(
    "-c",
    "user.email=f@example.com",
    "-c",
    "user.name=f",
    "commit",
    "-q",
    "-m",
    "engine",
  );
  const push = git("push", "-q", "origin", "main");
  assert.equal(push.status, 0, push.stderr);
}

// One fixture per entry of NO_SESSION_BY_DESIGN, by its name: the station, and an item there
// with the reason on and one with it off. A new entry needs its fixture here.
const FIXTURES = {
  "engine-behind": {
    station: "build",
    on: () => {
      const p = at("build");
      engineOnMain(p);
      return p;
    },
    off: () => at("build"),
  },
  "verify-run": {
    station: "verify",
    on: () => {
      const p = at("verify");
      const mark = join(p.dir, "hidden", "runs", `${p.id}.verify-run.json`);
      mkdirSync(dirname(mark), { recursive: true });
      writeFileSync(mark, JSON.stringify({ pid: alive() }));
      return p;
    },
    off: () => at("verify"),
  },
  "main-red": {
    station: "ci-fix",
    on: () =>
      at("ci-fix", {
        mainRed: {
          at: new Date().toISOString(),
          detail: "main's CI is red",
        },
      }),
    off: () => at("ci-fix"),
  },
};

test("every by-design reason for no session has its fixture, on and off", () => {
  const missing = NO_SESSION_BY_DESIGN.map((e) => e.name).filter(
    (name) => !Object.hasOwn(FIXTURES, name),
  );
  assert.deepEqual(
    missing,
    [],
    `NO_SESSION_BY_DESIGN has no fixture in no-session-reasons.test.mjs for: ${missing.join(", ")}`,
  );
});

for (const [name, fixture] of Object.entries(FIXTURES)) {
  test(`${name}: with the reason on, two beats note and hold nothing`, () => {
    const p = fixture.on();
    beat(p);
    beat(p);
    const item = p.state();
    assert.equal(item.station, fixture.station);
    assert.ok(item.waiting == null, `${name}: held while its reason is on`);
    assert.equal(item.noSession, undefined, `${name}: noted`);
    assert.equal(holds(p), 0);
  });

  test(`${name}: with the reason off, the item is noted, then held as no session at ${fixture.station}`, () => {
    const p = fixture.off();
    beat(p);
    assert.ok(p.state().waiting == null);
    assert.equal(p.state().noSession?.station, fixture.station);
    spendRelaunches(p);
    beat(p);
    const item = p.state();
    assert.equal(item.waiting?.class, "factory", `${name}: not held`);
    assert.match(
      item.waiting.reason,
      new RegExp(`no session at ${fixture.station}`),
    );
    assert.equal(holds(p), 1);
  });
}

test("each fixture names an entry of the table", () => {
  for (const name of Object.keys(FIXTURES))
    assert.equal(noSessionByDesign(name).name, name);
});

test("noSessionByDesign throws on a name not in the table, naming it", () => {
  assert.throws(() => noSessionByDesign("no-such-reason"), /no-such-reason/);
});

test("an entry added to the table is found by name", () => {
  const entry = { name: "added-later", applies: () => false };
  NO_SESSION_BY_DESIGN.push(entry);
  try {
    assert.equal(noSessionByDesign("added-later"), entry);
  } finally {
    NO_SESSION_BY_DESIGN.splice(NO_SESSION_BY_DESIGN.indexOf(entry), 1);
  }
});

test("unpairedNoSessionPaths finds a throw or return that names no reason within three lines", () => {
  const source = [
    'noSessionByDesign("engine-behind");',
    "throw new EngineBehind(x);",
    "a();",
    "b();",
    "c();",
    "d();",
    "return startVerifyRun(item);",
    'noSessionByDesign("verify-run");',
    "x();",
    "y();",
    "  return startVerifyRun(item);",
    "throw new EngineBehind(y);",
  ].join("\n");
  assert.deepEqual(unpairedNoSessionPaths(source), [
    { line: 7, text: "return startVerifyRun(item);" },
    { line: 12, text: "throw new EngineBehind(y);" },
  ]);
});

test("every path in launch.mjs that starts no session on purpose names its reason", () => {
  const source = readFileSync(join(import.meta.dirname, "launch.mjs"), "utf8");
  const unpaired = unpairedNoSessionPaths(source);
  assert.deepEqual(
    unpaired,
    [],
    `launch.mjs starts no session without naming its reason (noSessionByDesign("<name>") on the line or the three before):\n${unpaired.map((u) => `  line ${u.line}: ${u.text.trim()}`).join("\n")}`,
  );
});
