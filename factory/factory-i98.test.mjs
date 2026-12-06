// Issue #98: `factory install` records the commit and the `factory/` tree it installed; the
// heartbeat's reconcile compares that tree with origin/main's, and when main's is newer runs
// `npm run test:factory` in the engine's checkout of main and, if they pass, installs from it. If
// they fail it stops the line ("the engine on main fails its tests"). Until the installed engine
// matches main, no session starts. `factory status` shows the installed commit and whether it is
// behind main.
//
// Each test makes a throwaway engine project: a git repo whose `factory/` is a copy of this
// checkout's engine, pushed to a bare origin, installed into a temporary engine home. Its
// `npm run test:factory` is a small script that notes where it ran and passes or fails.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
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

const ENGINE_SRC = import.meta.dirname;

const git = (cwd, ...a) =>
  execFileSync("git", a, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
const who = ["-c", "user.email=f@example.com", "-c", "user.name=f"];
const short = (sha) => sha.slice(0, 7);
const out = (r) => `${r.stdout}\n${r.stderr}`;
const ok = (r) => assert.equal(r.status, 0, out(r));

const queued = (n) => ({
  ...newItem({
    id: `i${n}`,
    kind: "bug",
    title: `Issue ${n}`,
    source: { issue: n },
  }),
  needs: [],
});

// The machine: one engine home, a factory command, stub gh (every issue open) and orca (logs its
// calls). Projects are added to it with `project()`.
function machine() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "i98-")));
  const bin = join(base, "stubs");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "gh"),
    `#!${process.execPath}
const a = process.argv.slice(2);
if (a[0] === "api" && a[1] === "graphql") {
  console.log(JSON.stringify({ data: { repository: { issues: { nodes: [] }, issue: { number: 1, title: "", blockedBy: { nodes: [] } } } } }));
} else if (a[0] === "issue" && a[1] === "view") {
  const n = a.slice(2).find((x) => String(Number(x)) === x);
  const body = [1, 2, 3, 4, 5].map((k) => "- Given case " + k + ", when it runs, then it works.").join(String.fromCharCode(10));
  console.log(JSON.stringify({ number: Number(n), state: "OPEN", title: "Issue " + n, body, labels: [{ name: "factory" }] }));
} else console.log("[]");
`,
  );
  chmodSync(join(bin, "gh"), 0o755);
  const orcaLog = join(base, "orca.log");
  const workspace = join(base, "workspace");
  mkdirSync(workspace);
  git(workspace, "init", "-q", "-b", "factory/work");
  writeFileSync(
    join(bin, "orca"),
    `#!/bin/sh\necho "$@" >> ${JSON.stringify(orcaLog)}\necho '{"path": ${JSON.stringify(workspace)}}'\n`,
  );
  chmodSync(join(bin, "orca"), 0o755);
  const engine = join(base, "engine");
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("FACTORY_")),
  );
  Object.assign(env, {
    PATH: `${bin}:${process.env.PATH}`,
    FACTORY_ENGINE_HOME: engine,
    FACTORY_COMMAND: join(base, "cmd", "factory"),
    FACTORY_LAUNCH_AGENTS: join(base, "agents"),
    FACTORY_NO_RETRO: "1",
  });
  const node = (script, args, cwd) =>
    spawnSync(process.execPath, [script, ...args], {
      cwd,
      env,
      encoding: "utf8",
      timeout: 300_000,
    });
  const record = () => {
    const f = join(engine, "engine.json");
    return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null;
  };
  const orcaCalls = () =>
    existsSync(orcaLog) ? readFileSync(orcaLog, "utf8") : "";

  let count = 0;
  // A project on the machine. With `engine`, its repo carries the engine in `factory/` and a
  // `test:factory` script; without, it is an ordinary project with no `factory/` folder.
  // `install` is the project's `commands.install`, which the engine check runs before the tests.
  function project({ engine: withEngine = true, items = {}, install } = {}) {
    const name = `p${++count}`;
    const dir = join(base, name);
    const origin = join(dir, "origin.git");
    const root = join(dir, "repo");
    const dev = join(dir, "dev");
    const stateDir = join(dir, "state");
    const testsLog = join(dir, "tests-ran.log");
    mkdirSync(dir);
    git(dir, "init", "-q", "--bare", "-b", "main", origin);
    git(dir, "clone", "-q", origin, root);
    git(root, "checkout", "-q", "-b", "main");
    mkdirSync(join(root, ".factory"));
    writeFileSync(
      join(root, ".factory", "config.mjs"),
      `export default {
  name: ${JSON.stringify(name)},
  repo: ${JSON.stringify(`me/${name}`)},
  paths: { state: ${JSON.stringify(stateDir)}, home: ${JSON.stringify(join(dir, "hidden"))} },${install ? `\n  commands: { install: ${JSON.stringify(install(testsLog))} },` : ""}
};
`,
    );
    writeFileSync(join(root, "README.md"), `# ${name}\n`);
    if (withEngine) {
      cpSync(ENGINE_SRC, join(root, "factory"), { recursive: true });
      writeFileSync(
        join(root, "package.json"),
        `${JSON.stringify(
          {
            name,
            private: true,
            scripts: { "test:factory": "node engine-tests.cjs" },
          },
          null,
          2,
        )}\n`,
      );
      writeFileSync(join(root, "engine-tests.cjs"), testsScript(testsLog, 0));
    }
    git(root, "add", ".");
    git(root, ...who, "commit", "-q", "-m", "start");
    git(root, "push", "-q", "-u", "origin", "main");
    git(dir, "clone", "-q", origin, dev);

    mkdirSync(stateDir, { recursive: true });
    const stateFile = join(stateDir, "state.json");
    writeFileSync(
      stateFile,
      JSON.stringify({
        version: 1,
        items,
        ranking: [],
        line: "running",
        parallel: 3,
      }),
    );

    // A commit to origin/main from another clone (the installed checkout stays where it is).
    // `files` maps paths to text; `testsPass` sets what main's `npm run test:factory` does.
    const push = (message, files, { testsPass } = {}) => {
      git(dev, "pull", "-q", "origin", "main");
      for (const [path, text] of Object.entries(files)) {
        mkdirSync(join(dev, path, ".."), { recursive: true });
        writeFileSync(join(dev, path), text);
      }
      if (testsPass !== undefined)
        writeFileSync(
          join(dev, "engine-tests.cjs"),
          testsScript(testsLog, testsPass ? 0 : 1),
        );
      git(dev, "add", ".");
      git(dev, ...who, "commit", "-q", "-m", message);
      git(dev, "push", "-q", "origin", "main");
      return git(dev, "rev-parse", "HEAD");
    };

    return {
      root,
      head: () => git(root, "rev-parse", "HEAD"),
      treeAt: (commit) => git(root, "rev-parse", `${commit}:factory`),
      push,
      testsRan: () =>
        existsSync(testsLog)
          ? readFileSync(testsLog, "utf8").split("\n").filter(Boolean)
          : [],
      state: () => JSON.parse(readFileSync(stateFile, "utf8")),
      // `factory install` from this project's checkout (as the owner runs it by hand).
      install: () =>
        node(
          join(root, "factory", "factory.mjs"),
          ["install", "--project", root, "--no-agent"],
          root,
        ),
      // The installed `factory` command, for this project (as the heartbeat runs it).
      factory: (...args) =>
        node(
          join(engine, "bin", "factory.mjs"),
          [...args, "--project", root],
          dir,
        ),
    };
  }

  return { engine, project, record, orcaCalls };
}

// What `npm run test:factory` runs: notes the folder it ran in, then passes (0) or fails (1).
const testsScript = (log, code) =>
  `require("node:fs").appendFileSync(${JSON.stringify(log)}, process.cwd() + "\\n");
${code ? `console.error("1 engine test failed");\n` : ""}process.exit(${code});
`;

const MARKER = (n) => `// i98 marker ${n}\nexport const marker = ${n};\n`;

test("install records the commit and the factory/ tree it installed, and status shows the commit", () => {
  const m = machine();
  const p = m.project();
  ok(p.install());
  const rec = m.record();
  assert.ok(rec, "no engine.json in the engine home after install");
  assert.equal(rec.commit, p.head());
  assert.equal(rec.tree, p.treeAt(p.head()));
  const r = p.factory("status");
  ok(r);
  assert.match(out(r), new RegExp(`engine: installed from ${short(p.head())}`));
});

test("main's factory/ is newer and its tests pass: reconcile runs them in its checkout of main and reinstalls from it", () => {
  const m = machine();
  const p = m.project();
  ok(p.install());
  const b = p.push("engine: a change", {
    "factory/i98-marker.mjs": MARKER(1),
  });
  const r = p.factory("reconcile");
  ok(r);
  // The tests ran once, in a checkout of main, not in the installed checkout.
  const ran = p.testsRan();
  assert.equal(ran.length, 1, out(r));
  assert.notEqual(realpathSync(ran[0]), p.root);
  // The engine now is main's.
  const rec = m.record();
  assert.equal(rec.commit, b);
  assert.equal(rec.tree, p.treeAt(b));
  assert.ok(
    existsSync(join(m.engine, "bin", "i98-marker.mjs")),
    "main's engine files weren't installed",
  );
  assert.match(out(r), /reinstalled the engine/);
  // The line runs on, and status says the engine is main's.
  assert.equal(p.state().line, "running");
  const st = p.factory("status");
  ok(st);
  assert.match(out(st), new RegExp(`engine: installed from ${short(b)}`));
  assert.match(out(st), /up to date with origin\/main/);
});

test("main moved but its factory/ tree didn't: no tests run and nothing is reinstalled", () => {
  const m = machine();
  const p = m.project();
  ok(p.install());
  const a = p.head();
  const before = m.record();
  p.push("docs only", { "README.md": "# words\n" });
  const r = p.factory("reconcile");
  ok(r);
  assert.deepEqual(p.testsRan(), []);
  assert.equal(m.record().commit, before.commit);
  assert.equal(m.record().tree, before.tree);
  assert.equal(p.state().line, "running");
  const st = p.factory("status");
  ok(st);
  assert.match(out(st), new RegExp(`engine: installed from ${short(a)}`));
  assert.match(out(st), /up to date with origin\/main/);
});

test("main's newer factory/ fails its tests: nothing is installed, the line stops with the reason, status says behind", () => {
  const m = machine();
  const p = m.project();
  ok(p.install());
  const a = p.head();
  p.push(
    "engine: a broken change",
    { "factory/i98-marker.mjs": MARKER(2) },
    { testsPass: false },
  );
  const r = p.factory("reconcile");
  ok(r);
  assert.equal(p.testsRan().length, 1, out(r));
  // Not installed: the record and the engine's files are as they were.
  assert.equal(m.record().commit, a);
  assert.equal(m.record().tree, p.treeAt(a));
  assert.ok(!existsSync(join(m.engine, "bin", "i98-marker.mjs")));
  // The line is stopped, and its reason (the banner on kim's floor) says why.
  assert.match(
    String(p.state().line),
    /^stopped: the engine on main fails its tests/,
  );
  const st = p.factory("status");
  ok(st);
  assert.match(out(st), new RegExp(`engine: installed from ${short(a)}`));
  assert.match(out(st), /behind origin\/main/);
});

test("while the installed engine is behind main, no session starts, even with the line running again", () => {
  const m = machine();
  const p = m.project({ items: { i94: queued(94) } });
  ok(p.install());
  p.push(
    "engine: a broken change",
    { "factory/i98-marker.mjs": MARKER(3) },
    { testsPass: false },
  );
  ok(p.factory("reconcile"));
  // The owner runs the line again; feed still starts nothing, and says why.
  ok(p.factory("line", "run"));
  const r = p.factory("feed");
  assert.equal(p.state().items.i94.station, "queued", out(r));
  assert.doesNotMatch(m.orcaCalls(), /worktree create|agent launch/);
  assert.match(out(r), /installed engine/);
  assert.match(out(r), /behind/);
});

test("the second time: main's engine is fixed, so the next reconcile installs it and sessions start again", () => {
  const m = machine();
  const p = m.project({ items: { i94: queued(94) } });
  ok(p.install());
  p.push(
    "engine: a broken change",
    { "factory/i98-marker.mjs": MARKER(4) },
    { testsPass: false },
  );
  ok(p.factory("reconcile"));
  const d = p.push(
    "engine: fixed",
    { "factory/i98-marker.mjs": MARKER(5) },
    { testsPass: true },
  );
  const r = p.factory("reconcile");
  ok(r);
  assert.equal(m.record().commit, d);
  assert.equal(m.record().tree, p.treeAt(d));
  assert.match(
    readFileSync(join(m.engine, "bin", "i98-marker.mjs"), "utf8"),
    /marker 5/,
  );
  ok(p.factory("line", "run"));
  const f = p.factory("feed");
  ok(f);
  assert.equal(p.state().items.i94.station, "contract", out(f));
  assert.match(m.orcaCalls(), /factory-i94/);
});

test("a project whose main has no factory/ folder reconciles and starts sessions as before", () => {
  const m = machine();
  const engineProject = m.project();
  ok(engineProject.install());
  const before = m.record();
  const other = m.project({ engine: false, items: { i94: queued(94) } });
  const r = other.factory("reconcile");
  ok(r);
  assert.equal(m.record().commit, before.commit);
  assert.equal(m.record().tree, before.tree);
  assert.equal(other.state().line, "running");
  const f = other.factory("feed");
  ok(f);
  assert.equal(other.state().items.i94.station, "contract", out(f));
  assert.match(m.orcaCalls(), /factory-i94/);
});

test("the engine check installs main's dependencies with the project's install command before its tests (#240)", () => {
  const m = machine();
  const p = m.project({
    install: (log) => `echo installed >> ${JSON.stringify(log)}`,
  });
  ok(p.install());
  p.push(
    "engine: a change",
    { "factory/i98-marker.mjs": MARKER(6) },
    { testsPass: true },
  );
  const r = p.factory("reconcile");
  ok(r);
  const ran = p.testsRan();
  assert.equal(ran.length, 2, out(r));
  assert.equal(ran[0], "installed");
  assert.notEqual(ran[1], "installed");
  assert.equal(p.state().line, "running");
});

test("an install command that fails stops the line like failing tests, and the tests don't run (#240)", () => {
  const m = machine();
  const p = m.project({ install: () => "exit 3" });
  ok(p.install());
  p.push(
    "engine: a change",
    { "factory/i98-marker.mjs": MARKER(7) },
    { testsPass: true },
  );
  ok(p.factory("reconcile"));
  assert.equal(p.testsRan().length, 0);
  assert.match(
    String(p.state().line),
    /^stopped: the engine on main fails its tests/,
  );
});

test("a line the engine's failure stopped runs again once main's engine is installed by hand (#240)", () => {
  const m = machine();
  const p = m.project();
  ok(p.install());
  p.push(
    "engine: a broken change",
    { "factory/i98-marker.mjs": MARKER(8) },
    { testsPass: false },
  );
  ok(p.factory("reconcile"));
  assert.match(String(p.state().line), /^stopped: the engine on main/);
  // The owner installs main's engine by hand (its tests failed only in the heartbeat's checkout).
  git(p.root, "pull", "-q", "origin", "main");
  ok(p.install());
  ok(p.factory("reconcile"));
  assert.equal(p.state().line, "running");
});
