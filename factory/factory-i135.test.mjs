// Item i135 (issue #135): a log of factory changes with verdicts, and retro fixes an owner can
// apply from kim, through the real `factory` command.
//
// The engine records each change to the factory with when it took effect (an engine install at a
// new commit of its folder, `parallel`, `sessions`, a pool's slots, the config's `models` table),
// numbered; the coordinator writes a one-line verdict with `factory change verdict <n> "<text>"`.
// A retro's fix may carry a structured action (`--action`), and the owner's "apply" in kim reaches
// the engine as a `fix.requested` event, which sets the slots and logs the change.
//
// Each test is a project of its own: a git repository with an origin, its state, the machine's
// engine home, and stand-ins for gh, orca and kim, as factory-i32-cli.test.mjs builds them.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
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

const tmp = (name) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)));
const git = (cwd, ...a) =>
  execFileSync("git", ["-c", "user.email=f@x", "-c", "user.name=f", ...a], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();

const FAKE_GH = `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[1] === "list") process.stdout.write("[]");
else process.stdout.write("{}");
`;
const FAKE_ORCA = `#!/usr/bin/env node
process.stdout.write("{}");
`;
const FAKE_KIM = `#!/usr/bin/env node
process.stdout.write("{}");
`;

const MODELS_A = `models: { roles: { builder: "opus" } },`;
const MODELS_B = `models: { roles: { builder: "fable" } },`;

// A project: its repository (a clone of a bare origin), its config, its state with `items` and
// `parallel`, an engine home of its own (the machine's settings and change log), and stand-ins.
function project(name, { items = [], parallel = 3, models = MODELS_A } = {}) {
  const base = tmp(`i135-${name}`);
  const fake = join(base, "fake");
  const engine = join(base, "engine");
  for (const d of [fake, join(engine, "bin")])
    mkdirSync(d, { recursive: true });
  writeFileSync(join(engine, "bin", "guard.mjs"), "");
  for (const [file, body] of [
    ["gh", FAKE_GH],
    ["orca", FAKE_ORCA],
    ["kim", FAKE_KIM],
  ])
    writeFileSync(join(fake, file), body, { mode: 0o755 });

  const origin = join(base, "origin.git");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  const root = join(base, "repo");
  execFileSync("git", ["clone", "-q", origin, root], { stdio: "ignore" });
  git(root, "symbolic-ref", "HEAD", "refs/heads/main");
  writeFileSync(join(root, "README.md"), "the project\n");
  git(root, "add", "README.md");
  git(root, "commit", "-q", "-m", "start");
  git(root, "push", "-q", "origin", "main");

  const writeConfig = (m) => {
    mkdirSync(join(root, ".factory"), { recursive: true });
    writeFileSync(
      join(root, ".factory", "config.mjs"),
      `export default {
  name: ${JSON.stringify(`changes-${name}`)},
  repo: "me/changes-${name}",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, ".home"))} },
  ${m}
};
`,
    );
  };
  writeConfig(models);

  const seeded = {};
  for (const i of items) {
    const worktree = join(base, "workspaces", i.id);
    mkdirSync(worktree, { recursive: true });
    seeded[i.id] = {
      ...newItem({
        id: i.id,
        kind: "change",
        title: i.title,
        source: { issue: Number(i.id.slice(1)) },
      }),
      branch: `factory/${i.id}`,
      worktree,
      ...i.extra,
    };
  }
  mkdirSync(join(base, "state"), { recursive: true });
  writeFileSync(
    join(base, "state", "state.json"),
    JSON.stringify(
      {
        version: 1,
        items: seeded,
        ranking: [],
        line: "running",
        parallel,
        kim: { id: `fac-${name}`, cursor: 0 },
      },
      null,
      2,
    ),
  );

  const env = {
    ...process.env,
    PATH: `${fake}:${process.env.PATH}`,
    FACTORY_ENGINE_HOME: engine,
    // Never the owner's own command or launch agents.
    FACTORY_COMMAND: join(base, "bin", "factory"),
    FACTORY_LAUNCH_AGENTS: join(base, "LaunchAgents"),
    FACTORY_NO_RETRO: "1",
  };
  for (const k of [
    "FACTORY_HOME",
    "FACTORY_SHARED",
    "FACTORY_PROJECT",
    "FACTORY_REPO",
  ])
    delete env[k];

  const run = (script, args) =>
    spawnSync(process.execPath, [script, ...args, "--project", root], {
      cwd: root,
      env,
      encoding: "utf8",
    });
  const factory = (args) => run(FACTORY, args);
  const ok = (args) => {
    const r = factory(args);
    assert.equal(r.status, 0, `factory ${args.join(" ")}: ${r.stderr}`);
    return r;
  };
  const changes = () => {
    const r = ok(["changes", "--json"]);
    return JSON.parse(r.stdout);
  };
  const state = () =>
    JSON.parse(readFileSync(join(base, "state", "state.json"), "utf8"));
  const settings = () => {
    const f = join(engine, "settings.json");
    return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : {};
  };
  const snapshot = () => {
    const r = ok(["kim", "push", "--dry-run"]);
    return JSON.parse(r.stdout);
  };
  let cursor = 0;
  const batchFile = join(base, "batch.json");
  // The owner's "apply" on a retro's fix, as `kim factory wait` hands it to the engine.
  const applyFix = (item) => {
    cursor++;
    writeFileSync(
      batchFile,
      JSON.stringify({
        cursor,
        events: [
          {
            id: cursor,
            type: "fix.requested",
            payload: { item },
            at: new Date().toISOString(),
          },
        ],
      }),
    );
    return ok(["kim", "events", "--file", batchFile]);
  };

  // An engine of its own to install from: a git repository holding a copy of this engine in its
  // `factory/` folder, so a test can commit to it.
  const engineRepo = join(base, "engine-src");
  const makeEngineRepo = () => {
    mkdirSync(engineRepo, { recursive: true });
    git(engineRepo, "init", "-q", "-b", "main");
    cpSync(import.meta.dirname, join(engineRepo, "factory"), {
      recursive: true,
    });
    writeFileSync(join(engineRepo, "README.md"), "the engine's repo\n");
    git(engineRepo, "add", ".");
    git(engineRepo, "commit", "-q", "-m", "engine");
  };
  const install = () => {
    const r = run(join(engineRepo, "factory", "factory.mjs"), [
      "install",
      "--no-agent",
    ]);
    assert.equal(r.status, 0, `install: ${r.stderr}`);
    return r;
  };
  const commitEngine = (file, text) => {
    writeFileSync(join(engineRepo, file), text);
    git(engineRepo, "add", ".");
    git(engineRepo, "commit", "-q", "-m", `change ${file}`);
  };

  return {
    base,
    root,
    engine,
    factory,
    ok,
    changes,
    state,
    settings,
    snapshot,
    applyFix,
    makeEngineRepo,
    install,
    commitEngine,
    writeConfig,
  };
}

const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const within = (at, from, to) => {
  const t = Date.parse(at);
  return t >= from - 1000 && t <= to + 1000;
};

test("1. Given parallel at 3, when the owner runs factory parallel 5, then a numbered change is logged with its time, 'parallel 3 → 5', and no verdict", () => {
  const p = project("parallel");
  const before = p.changes();
  const from = Date.now();
  p.ok(["parallel", "5"]);
  const to = Date.now();
  const after = p.changes();
  assert.equal(after.length, before.length + 1, "one change is logged");
  const c = after.at(-1);
  assert.ok(Number.isInteger(c.n) && c.n > 0, `a number: ${c.n}`);
  for (const old of before) assert.ok(c.n > old.n, "numbered after the rest");
  assert.match(c.at, iso);
  assert.ok(within(c.at, from, to), `when it took effect: ${c.at}`);
  assert.equal(c.kind, "parallel");
  assert.equal(c.text, "parallel 3 → 5");
  assert.equal(c.verdict, null, "nothing invents a verdict");
  assert.equal(p.state().parallel, 5, "the setting itself still changes");
});

test("2. Given that change, when the coordinator runs factory change verdict n \"<text>\", then it is that change's verdict and no other's; factory changes prints it", () => {
  const p = project("verdict");
  p.ok(["parallel", "4"]);
  p.ok(["parallel", "5"]);
  const [first, second] = p.changes().slice(-2);
  const verdict = "more merged per day, cost per item unchanged";
  p.ok(["change", "verdict", String(second.n), verdict]);
  const after = p.changes();
  const byN = (n) => after.find((c) => c.n === n);
  assert.equal(byN(second.n).verdict, verdict);
  assert.equal(byN(first.n).verdict, null, "the other change has none");
  assert.equal(byN(second.n).text, "parallel 4 → 5", "its text stays");

  const listed = p.ok(["changes"]).stdout;
  const line = listed.split("\n").find((l) => l.includes("parallel 4 → 5"));
  assert.ok(line, `factory changes lists it:\n${listed}`);
  assert.ok(line.includes(String(second.n)), `with its number: ${line}`);
  assert.ok(line.includes(verdict), `and its verdict: ${line}`);
});

test("3. Given no change 999, when a verdict is written for it, or one with no text, then it is refused and nothing changes", () => {
  const p = project("no-change");
  p.ok(["parallel", "5"]);
  const before = p.changes();
  const missing = p.factory(["change", "verdict", "999", "it worked"]);
  assert.notEqual(missing.status, 0, "a change that doesn't exist");
  assert.match(missing.stderr, /999/, "the refusal names the number");
  const n = String(before.at(-1).n);
  const empty = p.factory(["change", "verdict", n]);
  assert.notEqual(empty.status, 0, "a verdict with no text");
  const blank = p.factory(["change", "verdict", n, "  "]);
  assert.notEqual(blank.status, 0, "a verdict of blanks");
  assert.deepEqual(p.changes(), before, "nothing changed");
});

test("4. Given parallel at 5, when the owner sets it to 5 again, or to 0 (refused), then no change is logged", () => {
  const p = project("same", { parallel: 5 });
  const before = p.changes();
  p.ok(["parallel", "5"]);
  assert.notEqual(p.factory(["parallel", "0"]).status, 0);
  assert.deepEqual(p.changes(), before);
});

test("5. Given the browser pool at its default 2, when the owner sets its slots, then each change is logged as 'slots <pool> <from> → <to>', and a refused one logs nothing", () => {
  const p = project("slots");
  const before = p.changes().length;
  p.ok(["slots", "browser", "3"]);
  assert.equal(p.settings().slots.browser, 3);
  let all = p.changes();
  assert.equal(all.length, before + 1);
  assert.equal(all.at(-1).kind, "slots");
  assert.equal(all.at(-1).text, "slots browser 2 → 3");
  assert.equal(all.at(-1).verdict, null);

  assert.notEqual(p.factory(["slots", "browser", "0"]).status, 0);
  p.ok(["slots"]); // showing the pools changes nothing
  p.ok(["slots", "browser", "3"]); // the same size again
  assert.equal(p.changes().length, before + 1, "none of these is a change");

  p.ok(["browsers", "4"]); // the old name of slots browser
  all = p.changes();
  assert.equal(all.length, before + 2);
  assert.equal(all.at(-1).text, "slots browser 3 → 4");

  p.ok(["slots", "heavy", "5"]);
  assert.equal(p.changes().at(-1).text, "slots heavy 3 → 5");
});

test("6. Given the machine's sessions at the default 20, when the owner sets 24, then 'sessions 20 → 24' is logged; showing them logs nothing", () => {
  const p = project("sessions");
  const before = p.changes().length;
  p.ok(["sessions"]);
  assert.equal(p.changes().length, before, "showing is not a change");
  p.ok(["sessions", "24"]);
  const all = p.changes();
  assert.equal(all.length, before + 1);
  assert.equal(all.at(-1).kind, "sessions");
  assert.equal(all.at(-1).text, "sessions 20 → 24");
});

test("7. Given an installed engine, when it is installed again at the same commit, or at a commit that leaves its folder alone, then nothing is logged; at a new commit of its folder, one change", () => {
  const p = project("install");
  p.makeEngineRepo();
  p.install();
  const first = p.changes().length;

  p.install();
  assert.equal(p.changes().length, first, "reinstalling the same commit");

  p.commitEngine("README.md", "the engine's repo, reworded\n");
  p.install();
  assert.equal(
    p.changes().length,
    first,
    "a commit outside the engine's folder is the same engine",
  );

  p.commitEngine("factory/NOTE.md", "a change to the engine\n");
  const from = Date.now();
  p.install();
  const to = Date.now();
  const all = p.changes();
  assert.equal(all.length, first + 1, "a new commit of the engine's folder");
  const c = all.at(-1);
  assert.equal(c.kind, "engine");
  assert.ok(within(c.at, from, to), `when it took effect: ${c.at}`);
  assert.equal(c.verdict, null);

  p.install();
  assert.equal(p.changes().length, first + 1, "and once only");
});

test("8. Given an installed project, when its config's models table changes and the engine is installed again, then one models change is logged; unchanged, none", () => {
  const p = project("models");
  p.makeEngineRepo();
  p.install();
  const first = p.changes().length;
  p.install();
  assert.equal(p.changes().length, first, "the same table");

  p.writeConfig(MODELS_B);
  p.install();
  const all = p.changes();
  assert.equal(all.length, first + 1);
  assert.equal(all.at(-1).kind, "models");
  assert.equal(all.at(-1).verdict, null);

  p.install();
  assert.equal(p.changes().length, first + 1, "seen once");
});

const RETRO_ITEMS = [
  { id: "i51", title: "Waited on browser slots", extra: { station: "done" } },
  { id: "i52", title: "Its spec was thin", extra: { station: "done" } },
  { id: "i53", title: "A plain retro", extra: { station: "done" } },
  { id: "i54", title: "Refused actions", extra: { station: "done" } },
];
const SLOTS_FIX = { kind: "slots", pool: "browser", to: 3 };
const ISSUE_FIX = { kind: "issue", number: 142 };

// Three retros: one with a slots fix, one with an issue fix, one with no structured fix.
function withRetros(name) {
  const p = project(name, { items: RETRO_ITEMS });
  p.ok([
    "retro",
    "i51",
    "--cause",
    "capacity",
    "--fix",
    "Raise the browser slots to 3",
    "--action",
    JSON.stringify(SLOTS_FIX),
  ]);
  p.ok([
    "retro",
    "i52",
    "--cause",
    "spec",
    "--issue",
    "142",
    "--fix",
    "Open a factory fix",
    "--action",
    JSON.stringify(ISSUE_FIX),
  ]);
  p.ok(["retro", "i53", "--cause", "spec"]);
  return p;
}

const snapItem = (snap, id) => snap.items.find((i) => i.id === id);

test("9. Given retros with a slots fix, an issue fix and none, when the floor is pushed, then each item's retro carries its fix's action, or none", () => {
  const p = withRetros("retro-actions");
  const snap = p.snapshot();
  const slots = snapItem(snap, "i51").retro;
  assert.equal(slots.cause, "capacity");
  assert.equal(slots.fix, "Raise the browser slots to 3");
  assert.deepEqual(slots.action, SLOTS_FIX);
  assert.equal(slots.applied, null, "not applied yet");

  const issue = snapItem(snap, "i52").retro;
  assert.equal(issue.issue, 142);
  assert.deepEqual(issue.action, ISSUE_FIX);

  const plain = snapItem(snap, "i53").retro;
  assert.equal(plain.cause, "spec");
  assert.equal(
    plain.action,
    null,
    "a retro without a structured fix offers no action",
  );

  assert.equal(snapItem(snap, "i54").retro, null, "no retro, none");
});

test("10. Given a retro, when its --action is malformed, then it is refused and the retro isn't recorded", () => {
  const p = project("bad-actions", { items: RETRO_ITEMS });
  for (const action of [
    "not json",
    JSON.stringify({ kind: "slots", pool: "browser", to: 0 }),
    JSON.stringify({ kind: "slots", pool: "Browser Pool", to: 3 }),
    JSON.stringify({ kind: "slots", pool: "browser" }),
    JSON.stringify({ kind: "issue" }),
    JSON.stringify({ kind: "issue", number: -4 }),
    JSON.stringify({ kind: "restart-everything" }),
  ]) {
    const r = p.factory([
      "retro",
      "i54",
      "--cause",
      "capacity",
      "--action",
      action,
    ]);
    assert.notEqual(r.status, 0, `refused: ${action}`);
    assert.equal(
      p.state().items.i54.retro ?? null,
      null,
      `not recorded: ${action}`,
    );
  }
});

test("11. Given a retro's slots fix { browser, 3 }, when the owner applies it from kim, then the browser slots are 3, the change is logged, and the retro says it was applied", () => {
  const p = withRetros("apply");
  const before = p.changes().length;
  const from = Date.now();
  p.applyFix("i51");
  const to = Date.now();
  assert.equal(p.settings().slots.browser, 3, "the slots are set");
  const all = p.changes();
  assert.equal(all.length, before + 1, "one change");
  const c = all.at(-1);
  assert.equal(c.kind, "slots");
  assert.equal(c.text, "slots browser 2 → 3");
  assert.equal(c.verdict, null);
  assert.equal(p.state().kim.cursor, 1, "the event is acknowledged");

  const applied = snapItem(p.snapshot(), "i51").retro.applied;
  assert.ok(applied, "the retro's fix shows as applied");
  assert.equal(applied.change, c.n, "with the change it made");
  assert.ok(within(applied.at, from, to), `and when: ${applied.at}`);
  assert.ok(
    p.snapshot().changes.some((x) => x.n === c.n),
    "the floor's change log has it",
  );
});

test("12. Given a slots fix already applied, when the owner applies it a second time, then nothing more is logged", () => {
  const p = withRetros("twice");
  p.applyFix("i51");
  const once = p.changes();
  const applied = snapItem(p.snapshot(), "i51").retro.applied;
  p.applyFix("i51");
  assert.deepEqual(p.changes(), once);
  assert.equal(p.settings().slots.browser, 3);
  assert.deepEqual(snapItem(p.snapshot(), "i51").retro.applied, applied);
  assert.equal(p.state().kim.cursor, 2, "the event is still acknowledged");
});

test("13. Given an issue fix, a retro with no structured fix, an item with no retro and an unknown item, when kim asks to apply their fix, then the slots and the log are unchanged", () => {
  const p = withRetros("no-action");
  const before = p.changes();
  const slots = p.settings().slots;
  for (const id of ["i52", "i53", "i54", "i999"]) p.applyFix(id);
  assert.deepEqual(p.changes(), before);
  assert.deepEqual(p.settings().slots, slots);
  assert.equal(p.state().kim.cursor, 4, "every event is acknowledged");
  const snap = p.snapshot();
  assert.equal(snapItem(snap, "i52").retro.applied, null);
  assert.equal(snapItem(snap, "i53").retro.applied, null);
});

test("14. Given changes with and without verdicts, when the floor is pushed to kim, then the snapshot carries the change log, oldest first", () => {
  const p = project("snapshot");
  p.ok(["parallel", "5"]);
  p.ok(["slots", "browser", "3"]);
  const [par, slot] = p.changes().slice(-2);
  p.ok(["change", "verdict", String(par.n), "more merged per day"]);
  const snap = p.snapshot();
  assert.ok(Array.isArray(snap.changes), "the snapshot has changes");
  const shown = snap.changes.filter((c) => c.n === par.n || c.n === slot.n);
  assert.deepEqual(
    shown.map((c) => [c.n, c.kind, c.text, c.verdict]),
    [
      [par.n, "parallel", "parallel 3 → 5", "more merged per day"],
      [slot.n, "slots", "slots browser 2 → 3", null],
    ],
  );
  for (const c of shown) assert.match(c.at, iso);
  const ns = snap.changes.map((c) => c.n);
  assert.deepEqual(
    ns,
    [...ns].sort((a, b) => a - b),
    "oldest first",
  );
});
