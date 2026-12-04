// Issue #49: machine-wide slot pools for heavy commands, and a machine-wide session cap.
//
// Several projects share one Mac. A project's config names its slotted commands
// (`run: { <name>: { run: [command, ...args], slot?: "<pool>" } }`); `factory run <name>` waits for
// a free slot in that pool, machine-wide, then runs the command under the factory's sandbox, as
// `factory browser` does (which stays as an alias). Pools are set with `factory slots <pool> <n>`
// (browser 2 and heavy 3 to start; `factory browsers <n>` is `slots browser <n>`). The guard
// refuses a slotted command's own command line in an item's workspace and names `factory run`.
// `factory sessions <n>` (20 to start) caps busy items across every installed project; feed counts
// them all, with each project's `parallel` still applying underneath.
//
// The factory's sandbox is macOS's sandbox-exec, which can't nest inside a session's sandbox and
// doesn't exist on Linux CI: these tests put a stand-in `sandbox-exec` first on the PATH that drops
// the profile and runs the command, so they check the slots, not the sandbox.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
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
const GUARD = join(import.meta.dirname, "guard.mjs");

const tmp = (name) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function script(file, body) {
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
}

// One machine: its engine home, the `factory` command's stand-ins for orca, gh, kim and
// sandbox-exec, a slow command that logs when each run starts (+) and ends (-), and its projects.
function machine() {
  const base = tmp("i49");
  const bin = join(base, "bin");
  mkdirSync(bin);
  const ws = join(base, "ws");
  mkdirSync(ws);
  script(join(bin, "sandbox-exec"), 'shift 2\nexec "$@"');
  script(join(bin, "gh"), "exit 1");
  script(join(bin, "kim"), "echo '{}'");
  // `orca worktree create --repo path:<root> --name <n> --branch <b>` makes the workspace as a git
  // worktree of the project, as Orca does, and prints its path; any other call (a session's
  // launch) succeeds.
  script(
    join(bin, "orca"),
    `if [ "$1" = worktree ]; then
  while [ "$#" -gt 0 ]; do
    case "$1" in --name) name="$2";; --branch) branch="$2";; --repo) repo="\${2#path:}";; esac
    shift
  done
  git -C "$repo" worktree add -q -b "$branch" ${JSON.stringify(ws)}/"$name" >&2
  echo "{\\"worktree\\":{\\"path\\":\\"${ws}/$name\\"}}"
else echo '{}'; fi`,
  );
  const log = join(base, "runs.log");
  writeFileSync(log, "");
  const slow = join(base, "slow.sh");
  script(
    slow,
    `echo "+ $1" >> ${JSON.stringify(log)}\nsleep "\${SLOW:-3}"\necho "- $1" >> ${JSON.stringify(log)}`,
  );
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    FACTORY_ENGINE_HOME: join(base, "engine"),
    FACTORY_COMMAND: join(base, "cmd", "factory"),
    FACTORY_LAUNCH_AGENTS: join(base, "agents"),
    FACTORY_NO_RETRO: "1",
  };
  for (const k of [
    "FACTORY_HOME",
    "FACTORY_SHARED",
    "FACTORY_PROJECT",
    "FACTORY_REPO",
  ])
    delete env[k];

  // A project: a git repository with `config` (the lines inside `export default {}`), installed
  // on this machine, and its state with `items` (each a workspace folder of its own when it has
  // a station past queued).
  function project(name, config = "", items = [], extra = {}) {
    const root = join(base, name);
    mkdirSync(join(root, ".factory"), { recursive: true });
    writeFileSync(
      join(root, ".factory", "config.mjs"),
      `export default {
  name: ${JSON.stringify(name)},
  repo: "me/${name}",
  paths: { state: ${JSON.stringify(join(base, `${name}-state`))}, home: ${JSON.stringify(join(base, `${name}-home`))} },
  launchd: { label: "dev.factory.test-${name}" },
  ${config}
};
`,
    );
    const git = (...a) =>
      execFileSync("git", a, { cwd: root, stdio: "ignore" });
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
    const state = {
      version: 1,
      items: {},
      ranking: [],
      line: "running",
      parallel: 10,
      ...extra,
    };
    for (const [id, station] of items) {
      const worktree =
        station === "queued" ? null : join(base, `${name}-ws`, id);
      if (worktree) mkdirSync(worktree, { recursive: true });
      state.items[id] = {
        ...newItem({
          id,
          kind: "change",
          title: `Item ${id}`,
          source: { issue: Number(id.replace(/\D/g, "")) },
        }),
        station,
        ...(worktree ? { branch: `factory/${id}`, worktree } : {}),
      };
    }
    mkdirSync(join(base, `${name}-state`), { recursive: true });
    writeFileSync(
      join(base, `${name}-state`, "state.json"),
      JSON.stringify(state, null, 2),
    );
    const p = {
      name,
      root,
      home: join(base, `${name}-home`),
      ws: (id) => join(base, `${name}-ws`, id),
      // `factory <args>` from `cwd`, to the end.
      factory: (cwd, ...args) =>
        spawnSync(process.execPath, [FACTORY, ...args, "--project", root], {
          cwd,
          env,
          encoding: "utf8",
        }),
      // `factory <args>` from `cwd`, running on.
      start: (cwd, args, more = {}) => {
        const child = spawn(
          process.execPath,
          [FACTORY, ...args, "--project", root],
          { cwd, env: { ...env, ...more }, stdio: "pipe", detached: true },
        );
        let out = "";
        child.stdout.on("data", (d) => (out += d));
        child.stderr.on("data", (d) => (out += d));
        child.done = new Promise((r) =>
          child.on("exit", (code) => r({ code, out })),
        );
        return child;
      },
      state: () =>
        JSON.parse(
          readFileSync(join(base, `${name}-state`, "state.json"), "utf8"),
        ),
    };
    const installed = p.factory(base, "install", "--no-agent");
    assert.equal(installed.status, 0, installed.stderr);
    return p;
  }

  // The most runs whose label starts with `prefix` that were going at once, and how many started.
  function overlap(prefix = "") {
    let now = 0;
    let most = 0;
    let started = 0;
    for (const line of readFileSync(log, "utf8").split("\n")) {
      const [sign, label] = line.split(" ");
      if (!label?.startsWith(prefix)) continue;
      if (sign === "+") {
        started++;
        most = Math.max(most, ++now);
      } else if (sign === "-") now--;
    }
    return { most, started };
  }
  const logged = (text) => readFileSync(log, "utf8").includes(text);
  async function until(what, ok, ms = 20_000) {
    const end = Date.now() + ms;
    while (!ok()) {
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
      await sleep(100);
    }
  }
  return { base, env, log, slow, project, overlap, logged, until };
}

const out = (r) => `${r.stdout ?? ""}\n${r.stderr ?? ""}`;
const busy = (state) =>
  Object.values(state.items).filter(
    (i) => !["queued", "done", "dropped"].includes(i.station),
  ).length;

test("1. Given a machine with no slot settings, when four sessions call `factory run test` (heavy) and three call `factory run e2e` (browser), then three heavy and two browser runs go at once, and the rest wait and then run", async () => {
  const m = machine();
  const ids = ["i1", "i2", "i3", "i4", "i5", "i6", "i7"];
  const kim = m.project(
    "kimx",
    `run: {
    test: { run: ["sh", ${JSON.stringify(m.slow)}], slot: "heavy" },
    e2e: { run: ["sh", ${JSON.stringify(m.slow)}], slot: "browser" },
  },`,
    ids.map((id, n) => [id, n === 3 ? "ci-fix" : "build"]),
  );
  const runs = [
    ...["i1", "i2", "i3", "i4"].map((id) =>
      kim.start(kim.ws(id), ["run", "test", `heavy-${id}`]),
    ),
    ...["i5", "i6", "i7"].map((id) =>
      kim.start(kim.ws(id), ["run", "e2e", `browser-${id}`]),
    ),
  ];
  const done = await Promise.all(runs.map((r) => r.done));
  for (const r of done) assert.equal(r.code, 0, r.out);
  assert.deepEqual(m.overlap("heavy"), { most: 3, started: 4 });
  assert.deepEqual(m.overlap("browser"), { most: 2, started: 3 });
});

test("2. Given `factory slots heavy 2`, when three sessions call `factory run test`, then two run at once and the third waits, then runs", async () => {
  const m = machine();
  const kim = m.project(
    "kimx",
    `run: { test: { run: ["sh", ${JSON.stringify(m.slow)}], slot: "heavy" } },`,
    [
      ["i1", "build"],
      ["i2", "build"],
      ["i3", "build"],
    ],
  );
  const set = kim.factory(m.base, "slots", "heavy", "2");
  assert.equal(set.status, 0, out(set));
  const done = await Promise.all(
    ["i1", "i2", "i3"].map(
      (id) => kim.start(kim.ws(id), ["run", "test", `heavy-${id}`]).done,
    ),
  );
  for (const r of done) assert.equal(r.code, 0, r.out);
  assert.deepEqual(m.overlap("heavy"), { most: 2, started: 3 });
});

test("3. Given browser slots at 2, when a Composable OS e2e and a kim e2e hold both, then a third e2e from either project waits until one finishes", async () => {
  const m = machine();
  // Composable OS's config as it is today (`browser`, Chromium by default); kim's in the new form.
  const cos = m.project(
    "cosx",
    `browser: { e2e: { run: ["sh", ${JSON.stringify(m.slow)}] } },`,
    [["c1", "build"]],
  );
  const kim = m.project(
    "kimx",
    `run: { e2e: { run: ["sh", ${JSON.stringify(m.slow)}], slot: "browser" } },`,
    [
      ["k1", "build"],
      ["k2", "build"],
    ],
  );
  const set = kim.factory(m.base, "slots", "browser", "2");
  assert.equal(set.status, 0, out(set));
  const done = await Promise.all([
    cos.start(cos.ws("c1"), ["browser", "e2e", "e2e-cos"]).done,
    kim.start(kim.ws("k1"), ["run", "e2e", "e2e-kim1"]).done,
    kim.start(kim.ws("k2"), ["browser", "e2e", "e2e-kim2"]).done,
  ]);
  for (const r of done) assert.equal(r.code, 0, r.out);
  assert.deepEqual(m.overlap("e2e"), { most: 2, started: 3 });
});

test("4. Given `factory browsers 1` (the old command), when two sessions call `factory browser e2e`, then one runs at a time", async () => {
  const m = machine();
  const kim = m.project(
    "kimx",
    `run: { e2e: { run: ["sh", ${JSON.stringify(m.slow)}], slot: "browser" } },`,
    [
      ["i1", "build"],
      ["i2", "build"],
    ],
  );
  const set = kim.factory(m.base, "browsers", "1");
  assert.equal(set.status, 0, out(set));
  const done = await Promise.all(
    ["i1", "i2"].map(
      (id) => kim.start(kim.ws(id), ["browser", "e2e", `e2e-${id}`]).done,
    ),
  );
  for (const r of done) assert.equal(r.code, 0, r.out);
  assert.deepEqual(m.overlap("e2e"), { most: 1, started: 2 });
});

test("5. Given heavy at 1, held by a `factory run` whose process died, when another session calls `factory run test`, then the dead holder's slot is freed and it runs", async () => {
  const m = machine();
  const kim = m.project(
    "kimx",
    `run: { test: { run: ["sh", ${JSON.stringify(m.slow)}], slot: "heavy" } },`,
    [
      ["i1", "build"],
      ["i2", "build"],
    ],
  );
  const set = kim.factory(m.base, "slots", "heavy", "1");
  assert.equal(set.status, 0, out(set));
  const first = kim.start(kim.ws("i1"), ["run", "test", "dies"], {
    SLOW: "60",
  });
  try {
    await m.until("the first run to start", () => m.logged("+ dies"));
    process.kill(first.pid, "SIGKILL"); // the factory process that holds the slot
    await first.done;
    const second = kim.start(kim.ws("i2"), ["run", "test", "next"], {
      SLOW: "0",
    });
    const r = await Promise.race([
      second.done,
      sleep(20_000).then(() => ({ code: "still waiting", out: "" })),
    ]);
    if (r.code === "still waiting") process.kill(-second.pid, "SIGKILL");
    assert.equal(r.code, 0, r.out);
    assert.ok(m.logged("- next"));
  } finally {
    try {
      process.kill(-first.pid, "SIGKILL"); // what it ran, left behind
    } catch {
      // Gone already.
    }
  }
});

test("6. Given browser slots at 1, held by a session's `factory run e2e`, when the factory runs an item's scenarios, then the scenario run waits for the slot", async () => {
  const m = machine();
  const kim = m.project(
    "kimx",
    `run: { e2e: { run: ["sh", ${JSON.stringify(m.slow)}], slot: "browser" } },`,
    [
      ["i1", "build"],
      ["i9", "verify"],
    ],
  );
  execFileSync("git", ["remote", "add", "origin", kim.root], {
    cwd: kim.root,
  });
  const sha = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: kim.root,
    encoding: "utf8",
  }).trim();
  const scenarios = join(kim.home, "scenarios", "i9");
  mkdirSync(scenarios, { recursive: true });
  writeFileSync(join(scenarios, "note.txt"), "a scenario\n");
  writeFileSync(
    join(scenarios, "manifest.json"),
    JSON.stringify({
      files: [{ from: "note.txt", to: "note.txt" }],
      commands: [`SLOW=0 sh ${JSON.stringify(m.slow)} e2e-scenarios`],
    }),
  );
  const set = kim.factory(m.base, "slots", "browser", "1");
  assert.equal(set.status, 0, out(set));
  const holder = kim.start(kim.ws("i1"), ["run", "e2e", "e2e-session"], {
    SLOW: "4",
  });
  await m.until("the session's e2e to start", () => m.logged("+ e2e-session"));
  const run = kim.factory(m.base, "scenarios", "i9", "--sha", sha);
  assert.equal(run.status, 0, out(run));
  const held = await holder.done;
  assert.equal(held.code, 0, held.out);
  assert.deepEqual(m.overlap("e2e"), { most: 1, started: 2 });
});

test("7. Given Composable OS names `test` (pnpm test) as heavy, when a session runs `pnpm test` directly in an item's workspace, then the guard refuses it and names `factory run test`; elsewhere, and for unslotted commands, it allows", () => {
  const m = machine();
  const cos = m.project(
    "cosx",
    `run: {
    test: { run: ["pnpm", "test"], slot: "heavy" },
    e2e: { run: ["pnpm", "--filter", "@composable-os/app", "exec", "playwright", "test"], slot: "browser" },
  },`,
    [["c1", "build"]],
  );
  const guard = (command, cwd) =>
    spawnSync(process.execPath, [GUARD, "--project", cos.root], {
      input: JSON.stringify({
        tool_name: "Bash",
        tool_input: { command },
        cwd,
      }),
      env: m.env,
      encoding: "utf8",
    });
  const refused = guard("pnpm test", cos.ws("c1"));
  assert.equal(refused.status, 2, out(refused));
  assert.match(refused.stderr, /factory run test/);
  // The form it names is let through.
  assert.equal(guard("factory run test", cos.ws("c1")).status, 0);
  // An unslotted command, and the same command outside any item's workspace, are allowed.
  assert.equal(guard("pnpm lint", cos.ws("c1")).status, 0);
  assert.equal(guard("pnpm test", m.base).status, 0);
});

test("8. Given kim's own config, then its e2e is slotted (the guard names `factory run e2e`) and its unit tests are not", () => {
  const m = machine();
  const root = join(import.meta.dirname, "..");
  const state = join(m.base, "kim-state");
  const worktree = join(m.base, "kim-ws");
  mkdirSync(state, { recursive: true });
  mkdirSync(worktree, { recursive: true });
  writeFileSync(
    join(state, "state.json"),
    JSON.stringify({
      version: 1,
      items: {
        i1: {
          ...newItem({ id: "i1", kind: "change", title: "x", source: null }),
          station: "build",
          branch: "factory/i1",
          worktree,
        },
      },
      ranking: [],
      line: "running",
      parallel: 1,
    }),
  );
  const env = {
    ...m.env,
    FACTORY_SHARED: state,
    FACTORY_HOME: join(m.base, "kim-home"),
  };
  const guard = (command) =>
    spawnSync(process.execPath, [GUARD, "--project", root], {
      input: JSON.stringify({
        tool_name: "Bash",
        tool_input: { command },
        cwd: worktree,
      }),
      env,
      encoding: "utf8",
    });
  const e2e = guard(
    "npx playwright test e2e/home.spec.ts --project=desktop --project=phone",
  );
  assert.equal(e2e.status, 2, out(e2e));
  assert.match(e2e.stderr, /factory run e2e/);
  const unit = guard("npm test");
  assert.equal(unit.status, 0, out(unit));
});

test("9. Given sessions at 20 and Composable OS with 12 items busy, when kim's feed runs with its parallel at 10 and 10 items queued, then it starts 8 and the rest stay queued", () => {
  const m = machine();
  m.project(
    "cosx",
    "",
    Array.from({ length: 12 }, (_, n) => [`c${n + 1}`, "build"]),
  );
  const kim = m.project(
    "kimx",
    "",
    Array.from({ length: 10 }, (_, n) => [`i${n + 1}`, "queued"]),
    { parallel: 10 },
  );
  const set = kim.factory(m.base, "sessions", "20");
  assert.equal(set.status, 0, out(set));
  for (let n = 0; n < 10; n++) kim.factory(m.base, "feed", "--no-gh");
  const s = kim.state();
  assert.equal(busy(s), 8);
  assert.equal(
    Object.values(s.items).filter((i) => i.station === "queued").length,
    2,
  );
});

test("10. Given no sessions setting (20 to start) and Composable OS with 15 items busy, when kim's feed runs with 10 queued, then it starts 5", () => {
  const m = machine();
  m.project(
    "cosx",
    "",
    Array.from({ length: 15 }, (_, n) => [`c${n + 1}`, "verify"]),
  );
  const kim = m.project(
    "kimx",
    "",
    Array.from({ length: 10 }, (_, n) => [`i${n + 1}`, "queued"]),
    { parallel: 10 },
  );
  for (let n = 0; n < 10; n++) kim.factory(m.base, "feed", "--no-gh");
  assert.equal(busy(kim.state()), 5);
});

test("11. Given sessions at 20 and a quiet machine, when kim's feed runs with its parallel at 3, then the project's own limit still holds: it starts 3", () => {
  const m = machine();
  m.project("cosx", "", [["c1", "done"]]);
  const kim = m.project(
    "kimx",
    "",
    Array.from({ length: 6 }, (_, n) => [`i${n + 1}`, "queued"]),
    { parallel: 3 },
  );
  const set = kim.factory(m.base, "sessions", "20");
  assert.equal(set.status, 0, out(set));
  for (let n = 0; n < 6; n++) kim.factory(m.base, "feed", "--no-gh");
  assert.equal(busy(kim.state()), 3);
});

test("12. Given sessions at 20 and Composable OS with 20 items busy, when kim's feed runs, then it starts none", () => {
  const m = machine();
  m.project(
    "cosx",
    "",
    Array.from({ length: 20 }, (_, n) => [`c${n + 1}`, "build"]),
  );
  const kim = m.project("kimx", "", [["i1", "queued"]], { parallel: 10 });
  const set = kim.factory(m.base, "sessions", "20");
  assert.equal(set.status, 0, out(set));
  kim.factory(m.base, "feed", "--no-gh");
  assert.equal(busy(kim.state()), 0);
});

test("13. Given a wrong number or an unknown command, then `factory slots`, `factory sessions` and `factory run` refuse it and change nothing", () => {
  const m = machine();
  const kim = m.project(
    "kimx",
    `run: { test: { run: ["sh", ${JSON.stringify(m.slow)}], slot: "heavy" } },`,
    [["i1", "build"]],
  );
  const set = kim.factory(m.base, "slots", "heavy", "4");
  assert.equal(set.status, 0, out(set));
  const settings = join(m.base, "engine", "settings.json");
  const before = existsSync(settings) ? readFileSync(settings, "utf8") : null;
  for (const args of [
    ["slots", "heavy", "0"],
    ["slots", "heavy", "lots"],
    ["slots", "heavy"],
    ["sessions", "0"],
    ["sessions", "-3"],
  ]) {
    const r = kim.factory(m.base, ...args);
    assert.notEqual(r.status, 0, `factory ${args.join(" ")} was accepted`);
  }
  assert.equal(
    existsSync(settings) ? readFileSync(settings, "utf8") : null,
    before,
  );
  const unknown = kim.factory(kim.ws("i1"), "run", "deploy", "x");
  assert.notEqual(unknown.status, 0);
  assert.match(out(unknown), /test/); // it names what it can run
  assert.equal(readFileSync(m.log, "utf8"), "");
});
