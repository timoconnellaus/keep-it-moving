// Issue #49: machine-wide slot pools for heavy commands (`factory slots`, `factory run`), and a
// machine-wide cap on sessions (`factory sessions`), shared by every project on the machine.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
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
import { after, before, describe, test } from "node:test";
import { slottedIn } from "./browser.mjs";
import { decide, slottedCall } from "./guard.mjs";
import { toSnapshot } from "./kim.mjs";
import { newItem } from "./machine.mjs";
import { machineBusy, validate } from "./project.mjs";
import { poolStatus, trySlot, waiters } from "./slots.mjs";
import { poolDir, poolSize, sessionsCap, setPoolSize } from "./store.mjs";
import { stepPool } from "./scenarios.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const tmp = (name) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)));
// Beyond macOS's and Linux's default pid range: a process that has gone.
const DEAD = 4194305;
// The variables that would point the command at another project's folders.
const PROJECT_VARS = ["HOME", "SHARED", "PROJECT", "REPO"].map(
  (v) => `FACTORY_${v}`,
);

// Composable OS's config, in the new shape: its tests and integration runs are heavy, its e2e,
// pictures and scenario runs take a browser slot, its docs take none.
const COS = {
  name: "composable-os",
  repo: "me/composable-os",
  run: {
    test: { run: ["pnpm", "test"], slot: "heavy" },
    integration: {
      run: ["pnpm", "--filter", "@composable-os/core", "test:integration"],
      slot: "heavy",
    },
    e2e: {
      run: [
        "pnpm",
        "--filter",
        "@composable-os/app",
        "exec",
        "playwright",
        "test",
      ],
      slot: "browser",
    },
    docs: { run: ["pnpm", "--filter", "@composable-os/docs", "generate"] },
  },
};

describe("pools on the machine", () => {
  const engine = process.env.FACTORY_ENGINE_HOME;
  before(() => {
    process.env.FACTORY_ENGINE_HOME = tmp("pools-engine");
  });
  after(() => {
    if (engine === undefined) delete process.env.FACTORY_ENGINE_HOME;
    else process.env.FACTORY_ENGINE_HOME = engine;
  });

  test("browser 2 and heavy 3 to start; a set size wins, and the old browsers setting still counts", () => {
    assert.equal(poolSize("browser"), 2);
    assert.equal(poolSize("heavy"), 3);
    assert.equal(poolSize("gpu"), 1);
    assert.equal(sessionsCap(), 20);
    const file = join(process.env.FACTORY_ENGINE_HOME, "settings.json");
    writeFileSync(file, JSON.stringify({ browsers: 4 }));
    assert.equal(poolSize("browser"), 4);
    setPoolSize("browser", 1);
    setPoolSize("heavy", 5);
    assert.equal(poolSize("browser"), 1);
    assert.equal(poolSize("heavy"), 5);
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), {
      slots: { browser: 1, heavy: 5 },
    });
    setPoolSize("browser", 2);
    setPoolSize("heavy", 3);
  });

  test("each pool shows who runs and who waits; a dead holder or waiter counts for nothing", () => {
    const dir = poolDir("heavy");
    const a = trySlot(dir, 3, { label: "a" });
    trySlot(dir, 3, { label: "b" });
    writeFileSync(
      join(dir, "slot-2"),
      JSON.stringify({ pid: DEAD, label: "gone" }),
    );
    writeFileSync(
      join(dir, `waiting-${process.pid}`),
      JSON.stringify({ pid: process.pid, label: "me" }),
    );
    writeFileSync(
      join(dir, `waiting-${DEAD}`),
      JSON.stringify({ pid: DEAD, label: "gone" }),
    );
    assert.deepEqual(waiters(dir), ["me"]);
    assert.deepEqual(
      poolStatus().find((p) => p.name === "heavy"),
      { name: "heavy", size: 3, running: 2, waiting: 1 },
    );
    // The dead holder's slot is free again.
    assert.equal(trySlot(dir, 3, { label: "c" }).index, 2);
    a.release();
  });
});

describe("a shell line's slotted commands", () => {
  const cos = validate(COS).run;
  const kim = validate({
    name: "keep-it-moving",
    repo: "me/kim",
    run: { e2e: { run: ["npx", "playwright", "test"], slot: "browser" } },
  }).run;

  test("Composable OS: pnpm test is heavy, however it is written", () => {
    for (const line of [
      "pnpm test",
      "pnpm run test",
      "CI=1 pnpm test --reporter=dot",
      "cd packages/core && pnpm test",
      "pnpm build; pnpm test 2>&1 | tail -20",
      "time pnpm test",
      "env -u NODE_OPTIONS pnpm test",
    ])
      assert.equal(slottedIn(line, cos)[0]?.name, "test", line);
    assert.deepEqual(
      slottedIn("pnpm --filter @composable-os/core test:integration -t x", cos),
      [{ name: "integration", slot: "heavy", args: ["-t", "x"] }],
    );
    assert.deepEqual(
      slottedIn(
        "pnpm --filter @composable-os/app exec playwright test e2e/door.spec.ts",
        cos,
      ),
      [{ name: "e2e", slot: "browser", args: ["e2e/door.spec.ts"] }],
    );
    for (const line of [
      "pnpm lint",
      "pnpm typecheck",
      "pnpm --filter @composable-os/docs generate",
      "echo 'pnpm test'",
      "git commit -m 'pnpm test passes'",
      "cat > notes.md <<'EOF'\nRun pnpm test\npnpm test\nEOF",
    ])
      assert.deepEqual(slottedIn(line, cos), [], line);
    // After a here-document ends, the next line is a command again.
    assert.equal(
      slottedIn("cat > a <<EOF\npnpm test\nEOF\npnpm test", cos).length,
      1,
    );
  });

  test("the guard refuses a slotted command run directly and names the factory run form", () => {
    assert.equal(
      slottedCall("CI=1 pnpm test --reporter dot", cos),
      "`test` takes one of the machine's heavy slots, shared by every session and project: run it as `factory run test --reporter dot` (plainly, on its own), which waits for a free slot and runs it in this workspace.",
    );
    const state = {
      items: {
        i49: { id: "i49", station: "build", worktree: "/w/factory-i49" },
      },
    };
    const call = (command, cwd = "/w/factory-i49") => ({
      tool_name: "Bash",
      tool_input: { command },
      cwd,
    });
    assert.match(
      decide(call("pnpm test"), state, "/h/.cos-factory", { run: cos }),
      /`factory run test`/,
    );
    // kim's own config: e2e is a browser command; its unit tests stay unslotted.
    assert.match(
      decide(
        call("npx playwright test e2e/floor.spec.ts --project=desktop"),
        state,
        "/h/.kim-factory",
        { run: kim },
      ),
      /browser slots.*`factory run e2e e2e\/floor\.spec\.ts --project=desktop`/,
    );
    for (const ok of [
      "npm test",
      "npm run lint",
      "factory run e2e e2e/floor.spec.ts",
    ])
      assert.equal(
        decide(call(ok), state, "/h/.kim-factory", { run: kim }),
        null,
        ok,
      );
    // Outside an item's workspace, anything runs.
    assert.equal(
      decide(call("pnpm test", "/elsewhere"), state, "/h/.cos-factory", {
        run: cos,
      }),
      null,
    );
  });

  test("a scenario step takes the slot of the command it runs", () => {
    assert.equal(stepPool("pnpm test", cos), "heavy");
    assert.equal(
      stepPool(
        "FACTORY_VIDEO=1 pnpm --filter @composable-os/app exec playwright test x",
        cos,
      ),
      "browser",
    );
    assert.equal(stepPool("pnpm install --frozen-lockfile", cos), null);
    assert.equal(stepPool("npx playwright test e2e/x.spec.ts", kim), "browser");
    assert.equal(stepPool("npx vitest run tests/x.test.ts", kim), null);
  });
});

describe("a config's run commands", () => {
  test("slot names the pool; the old browser section and chromium mean the browser pool", () => {
    const c = validate({
      name: "shop",
      repo: "me/shop",
      browser: {
        e2e: { run: ["npx", "playwright", "test"] },
        docs: { run: ["x"], chromium: false },
      },
      run: {
        test: { run: ["pnpm", "test"], slot: "heavy" },
        shoot: { run: ["pnpm", "shoot"], chromium: true },
        lint: { run: ["pnpm", "lint"] },
      },
    });
    assert.deepEqual(c.run, {
      e2e: { run: ["npx", "playwright", "test"], slot: "browser" },
      docs: { run: ["x"], slot: null },
      test: { run: ["pnpm", "test"], slot: "heavy" },
      shoot: { run: ["pnpm", "shoot"], slot: "browser" },
      lint: { run: ["pnpm", "lint"], slot: null },
    });
  });

  test("a bad run command is refused, by its setting", () => {
    assert.throws(
      () =>
        validate({
          name: "shop",
          repo: "me/shop",
          browser: { e2e: { run: ["a"] } },
          run: {
            test: { run: "pnpm test", slot: "heavy" },
            e2e: { run: ["b"] },
            big: { run: ["c"], slot: "Heavy Pool" },
            odd: { run: ["d"], pool: "heavy" },
          },
        }),
      (e) =>
        [
          "run.test must be",
          "run.e2e is named in browser too",
          "run.big.slot must name a pool",
          "run.odd.pool is not a setting",
        ].every((bit) => e.message.includes(bit)),
    );
  });
});

// A project (a git repository with a config) in `base`, its state in `<name>-state`.
function project(base, name, extra = "") {
  const root = join(base, name);
  mkdirSync(join(root, ".factory"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: ${JSON.stringify(name)},
  repo: "me/${name}",
  paths: { state: ${JSON.stringify(join(base, `${name}-state`))}, home: ${JSON.stringify(join(base, `.${name}-home`))} },
${extra}};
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
  return root;
}

function writeState(base, name, items, parallel = 10) {
  const dir = join(base, `${name}-state`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "state.json"),
    JSON.stringify({
      version: 1,
      items: Object.fromEntries(items.map((i) => [i.id, i])),
      ranking: [],
      line: "running",
      parallel,
    }),
  );
}

const item = (id, extra = {}) => ({
  ...newItem({ id, kind: "change", title: `Item ${id}`, source: { issue: 1 } }),
  ...extra,
});
const busyItems = (n, prefix) =>
  Array.from({ length: n }, (_, k) =>
    item(`${prefix}${k}`, {
      station: "build",
      worktree: `/nowhere/${prefix}${k}`,
    }),
  );

describe("the factory command", () => {
  let base;
  let env;
  let kim;
  const factory = (cwd, ...args) =>
    spawnSync(process.execPath, [FACTORY, ...args, "--project", kim], {
      cwd,
      env,
      encoding: "utf8",
    });
  const out = (r) => `${r.stdout}\n${r.stderr}`;

  before(() => {
    base = tmp("i49");
    const bin = join(base, "bin");
    mkdirSync(bin);
    // The factory runs commands under macOS's sandbox-exec; this one runs what follows the profile.
    writeFileSync(join(bin, "sandbox-exec"), '#!/bin/sh\nshift 2\nexec "$@"\n');
    chmodSync(join(bin, "sandbox-exec"), 0o755);
    env = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      FACTORY_ENGINE_HOME: join(base, "engine"),
      FACTORY_NO_RETRO: "1",
    };
    for (const k of PROJECT_VARS) delete env[k];
    kim = project(
      base,
      "kim",
      `  run: {
    test: { run: ["sh", "-c", "echo started; sleep 1.5; echo finished"], slot: "heavy" },
    lint: { run: ["sh", "-c", "echo linted"] },
  },
`,
    );
  });

  test("slots, sessions and browsers: shown, set, and wrong input refused", () => {
    assert.match(
      out(factory(kim, "slots")),
      /browser: 0 running, 0 waiting \(2 at a time\)[\s\S]*heavy: 0 running, 0 waiting \(3 at a time\)/,
    );
    assert.match(
      out(factory(kim, "slots", "heavy", "4")),
      /heavy: 0 running, 0 waiting \(4 at a time\)/,
    );
    assert.match(
      out(factory(kim, "browsers", "3")),
      /browser runs 3 at a time/,
    );
    assert.match(out(factory(kim, "slots")), /browser: .*\(3 at a time\)/);
    assert.match(
      out(factory(kim, "sessions", "25")),
      /sessions: 0 of 25 on this machine/,
    );
    for (const bad of [
      ["slots", "heavy"],
      ["slots", "browser"],
      ["slots", "heavy", "0"],
      ["slots", "heavy", "two"],
      ["slots", "Heavy", "3"],
      ["sessions", "0"],
      ["sessions", "many"],
      ["browsers", "0"],
    ]) {
      const r = factory(kim, ...bad);
      assert.notEqual(r.status, 0, bad.join(" "));
      assert.match(out(r), /factory (slots|sessions|browsers)/, bad.join(" "));
      if (bad.length === 2 && bad[0] === "slots")
        assert.match(out(r), /factory slots <pool> <n>/, bad.join(" "));
    }
    assert.deepEqual(
      JSON.parse(readFileSync(join(base, "engine", "settings.json"), "utf8")),
      { slots: { heavy: 4, browser: 3 }, sessions: 25 },
    );
    factory(kim, "slots", "heavy", "3");
    factory(kim, "slots", "browser", "2");
    factory(kim, "sessions", "20");
  });

  test("with heavy at 3, four factory run test: three run and the fourth waits, then runs", async () => {
    const workspaces = [0, 1, 2, 3].map((k) => {
      const w = join(base, `w${k}`);
      mkdirSync(w, { recursive: true });
      return w;
    });
    writeState(
      base,
      "kim",
      workspaces.map((w, k) =>
        item(`i${k}`, { station: "build", worktree: w }),
      ),
    );
    const results = await Promise.all(
      workspaces.map(
        (w) =>
          new Promise((done) => {
            const child = spawn(
              process.execPath,
              [FACTORY, "run", "test", "--project", kim],
              { cwd: w, env },
            );
            let text = "";
            child.stdout.on("data", (d) => (text += d));
            child.stderr.on("data", (d) => (text += d));
            child.on("close", (code) => done({ code, text }));
          }),
      ),
    );
    for (const r of results) {
      assert.equal(r.code, 0, r.text);
      assert.match(r.text, /started[\s\S]*finished/);
    }
    const waited = results.filter((r) =>
      /waiting for a heavy slot \(3 at a time on this machine/.test(r.text),
    );
    assert.equal(waited.length, 1, results.map((r) => r.text).join("\n---\n"));
    assert.deepEqual(waiters(join(base, "engine", "heavy-slots")), []);
    // An unslotted command runs at once; an unknown one is refused, naming those it may run.
    assert.match(out(factory(workspaces[0], "run", "lint")), /linted/);
    const nope = factory(workspaces[0], "run", "deploy");
    assert.notEqual(nope.status, 0);
    assert.match(out(nope), /factory run runs only: test, lint \(got deploy\)/);
    // The old name still works.
    assert.match(out(factory(workspaces[0], "browser", "lint")), /linted/);
    // Not from outside an item's workspace.
    assert.match(
      out(factory(kim, "run", "lint")),
      /runs in an item's workspace/,
    );
  });

  test("sessions are machine-wide: with Composable OS at 12 busy, kim starts at most 8, its parallel 10 under that", () => {
    const cos = project(base, "cos");
    // Merged items waiting for the owner's Deploy, and done ones, are off the line: they hold no
    // session, so they don't take from what kim may start.
    writeState(base, "cos", [
      ...busyItems(12, "c"),
      ...Array.from({ length: 6 }, (_, k) =>
        item(`d${k}`, { station: "deployable", pr: 100 + k }),
      ),
      item("done1", { station: "done" }),
      item("dropped1", { station: "dropped" }),
    ]);
    writeFileSync(
      join(base, "engine", "projects.json"),
      JSON.stringify({
        projects: {
          cos: { name: "cos", root: cos, state: join(base, "cos-state") },
          kim: { name: "kim", root: kim, state: join(base, "kim-state") },
        },
      }),
    );
    const queued = item("q1");
    writeState(base, "kim", [...busyItems(7, "k"), queued]);
    assert.match(
      out(factory(kim, "feed", "--dry-run", "--no-gh")),
      /would start q1/,
    );
    assert.match(
      out(factory(kim, "sessions")),
      /sessions: 19 of 20 on this machine \(cos 12, kim 7\)/,
    );
    writeState(base, "kim", [...busyItems(8, "k"), queued]);
    const full = out(factory(kim, "feed", "--dry-run", "--no-gh"));
    assert.match(
      full,
      /The machine is at capacity \(20 of 20 sessions, every project: cos 12, kim 8\)/,
    );
    assert.doesNotMatch(full, /would start/);
    assert.match(out(factory(kim, "next")), /machine is at capacity/);
    // With room on the machine, the project's own parallel still applies.
    factory(kim, "sessions", "40");
    writeState(base, "kim", [...busyItems(10, "k"), queued]);
    assert.match(
      out(factory(kim, "feed", "--dry-run", "--no-gh")),
      /At capacity \(10\/10\)/,
    );
    factory(kim, "sessions", "20");
    assert.match(
      out(factory(kim, "status")),
      /machine: sessions 22 of 20 · browser: 0 running, 0 waiting \(2 at a time\) · heavy/,
    );
  });

  test("the snapshot for kim carries the machine: its pools and every project's sessions", () => {
    const state = JSON.parse(
      readFileSync(join(base, "kim-state", "state.json"), "utf8"),
    );
    const prior = process.env.FACTORY_ENGINE_HOME;
    process.env.FACTORY_ENGINE_HOME = join(base, "engine");
    const plan = { stages: [], ranking: [], pulls: {} };
    try {
      assert.deepEqual(machineBusy({ name: "kim", state }).byProject, {
        cos: 12,
        kim: 10,
      });
      const given = {
        pools: [{ name: "heavy", size: 3, running: 3, waiting: 1 }],
        sessions: { busy: 18, max: 20 },
      };
      assert.deepEqual(
        toSnapshot(state, { plan, machine: given }).machine,
        given,
      );
      // Read from the engine's home when not given: kim is the project whose state has these items.
      const read = toSnapshot(state, { plan }).machine;
      assert.deepEqual(
        read.pools.map((p) => p.name),
        ["browser", "heavy"],
      );
      assert.equal(read.sessions.max, 20);
      assert.equal(read.sessions.busy, 22);
    } finally {
      if (prior === undefined) delete process.env.FACTORY_ENGINE_HOME;
      else process.env.FACTORY_ENGINE_HOME = prior;
    }
  });
});
