import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  ConfigError,
  launchAgent,
  loadProject,
  projectRoot,
  readRegistry,
  register,
  takeProject,
  validate,
} from "./project.mjs";
import { standIn } from "./session.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const RELAY = join(import.meta.dirname, "relay.mjs");

const tmp = (name) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)));

// A git repository with a config, and a commit so it can have worktrees.
function repo(dir, config) {
  mkdirSync(join(dir, ".factory"), { recursive: true });
  writeFileSync(join(dir, ".factory", "config.mjs"), config);
  const git = (...a) => execFileSync("git", a, { cwd: dir, stdio: "ignore" });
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
  return dir;
}

const config = (name, base, extra = "") => `export default {
  name: ${JSON.stringify(name)},
  repo: "me/${name}",
  paths: { state: ${JSON.stringify(join(base, "state"))}, home: ${JSON.stringify(join(base, ".home"))} },
  ${extra}
};
`;

test("a small config gets the engine's defaults, named after the project", () => {
  const c = validate({ name: "kim", repo: "me/kim" }, { root: "/r/kim" });
  assert.equal(c.mainBranch, "main");
  assert.equal(c.state, join(homedir(), ".local/share/kim-factory"));
  assert.equal(c.home, join(homedir(), ".kim-factory"));
  assert.equal(c.launchd.label, "dev.factory.kim");
  assert.equal(
    c.launchd.log,
    join(homedir(), "Library/Logs/kim-factory/watch.log"),
  );
  assert.equal(c.docs.roles, "/r/kim/.factory/roles");
  assert.equal(c.docs.readme, null);
  assert.equal(c.models.roles.builder, "opus");
  assert.equal(c.models.ids.sonnet, "claude-sonnet-5-5");
  assert.deepEqual(c.browser, {});
  assert.equal(c.stages, null);
  assert.equal(c.ports, null);
  assert.equal(c.kim.factory, null);
  assert.deepEqual(c.screens.widths, { desktop: 1280, phone: 390 });
});

test("a config's commands, browser commands, stages and checks come through as given", () => {
  const read = () => [];
  const c = validate(
    {
      name: "shop",
      repo: "me/shop",
      mainBranch: "trunk",
      commands: { install: "npm ci", lint: "npm run lint" },
      browser: {
        e2e: { run: ["npx", "playwright", "test"] },
        docs: { run: ["x"], chromium: false },
      },
      ports: { env: "PORT", browser: 5200, scenarios: 5300 },
      stages: { read, where: "docs/stages/" },
      screens: {
        widths: { wide: 1440 },
        checks: { files: /checks\.ts/, note: "checks.ts" },
      },
      models: { roles: { builder: "fable" } },
      kim: { factory: "f1" },
    },
    { root: "/r/shop" },
  );
  assert.equal(c.mainBranch, "trunk");
  assert.equal(c.scenarios.setup, "npm ci");
  assert.deepEqual(c.browser.e2e, {
    run: ["npx", "playwright", "test"],
    chromium: true,
  });
  assert.equal(c.browser.docs.chromium, false);
  assert.equal(c.stages.read, read);
  assert.equal(c.stages.next, null);
  assert.equal(c.models.roles.builder, "fable");
  assert.equal(c.models.roles.contract, "opus");
  assert.equal(c.kim.factory, "f1");
});

test("a bad config is refused with every problem named, by its setting", () => {
  let err;
  try {
    validate(
      {
        name: "Bad Name",
        repo: "nope",
        paths: { state: "relative/state" },
        comands: {},
        models: { roles: { builder: "gpt", tester: "opus" } },
        browser: { e2e: { run: "pnpm e2e" } },
        stages: { read: "scripts/stage-status.mjs" },
        screens: { widths: { Desktop: 12 } },
        ports: { env: "PORT", browser: 80, scenarios: 5300 },
      },
      { root: "/r/x", file: "/r/x/.factory/config.mjs" },
    );
  } catch (e) {
    err = e;
  }
  assert.ok(err instanceof ConfigError);
  for (const bit of [
    "/r/x/.factory/config.mjs has 10 problem(s)",
    "comands is not a setting",
    "name must be a short id",
    "repo must be the GitHub repository as owner/name",
    "paths.state must be absolute",
    "models.roles.builder names gpt",
    "models.roles.tester is not a role",
    "browser.e2e must be",
    "stages.read must be a function",
    "screens.widths.Desktop must be",
    "ports.browser must be a port number",
  ])
    assert.ok(
      err.message.includes(bit),
      `missing "${bit}" in:\n${err.message}`,
    );
  assert.throws(() => validate([]), /export default an object/);
  assert.throws(
    () =>
      validate(
        { name: "a", repo: "me/a", paths: { state: "/r/a/state" } },
        { root: "/r/a" },
      ),
    /paths.state must be outside the repository/,
  );
  assert.throws(
    () =>
      validate({ name: "a", repo: "me/a", paths: { state: "/s", home: "/s" } }),
    /paths.home must not be the same folder/,
  );
});

test("checks.built: a list of { run, fix }, none by default, each problem named by its setting", () => {
  const base = { name: "a", repo: "me/a", paths: { state: "/s", home: "/h" } };
  assert.deepEqual(validate(base).checks, { built: [] });
  assert.deepEqual(
    validate({
      ...base,
      checks: {
        built: [
          { run: "vitest run api.test.ts", fix: "npm run api" },
          { run: "npm run lint" },
        ],
      },
    }).checks.built,
    [
      {
        run: "vitest run api.test.ts",
        fix: "npm run api",
        slot: null,
        paths: null,
      },
      { run: "npm run lint", fix: null, slot: null, paths: null },
    ],
  );
  const err = (checks) => {
    try {
      validate({ ...base, checks });
    } catch (e) {
      assert.ok(e instanceof ConfigError);
      return e.message;
    }
    assert.fail("expected a ConfigError");
  };
  assert.match(err("npm test"), /checks must be an object/);
  assert.match(err({ after: [] }), /checks\.after is not a setting/);
  assert.match(err({ built: "npm test" }), /checks\.built must be a list/);
  assert.match(err({ built: ["npm test"] }), /checks\.built\[0\] must be/);
  const many = err({
    built: [{ run: "" }, { run: "ok", fix: 3, when: "x" }],
  });
  assert.match(many, /checks\.built\[0\]\.run must be a shell command/);
  assert.match(many, /checks\.built\[1\]\.fix must be a shell command/);
  assert.match(many, /checks\.built\[1\]\.when is not a setting/);
});

test("checks.built: a check may name its pool (one the machine or the config's run knows) and the paths it covers", () => {
  const engine = process.env.FACTORY_ENGINE_HOME;
  process.env.FACTORY_ENGINE_HOME = tmp("checks-pools");
  try {
    const base = {
      name: "a",
      repo: "me/a",
      paths: { state: "/s", home: "/h" },
    };
    const [unit, gpu] = validate({
      ...base,
      run: { train: { run: ["npm", "run", "train"], slot: "gpu" } },
      checks: {
        built: [
          { run: "npm test", slot: "heavy", paths: /^src\//g },
          { run: "npm run train", slot: "gpu" },
        ],
      },
    }).checks.built;
    assert.equal(unit.slot, "heavy");
    // A global flag would make test() remember where it stopped: it is dropped.
    assert.equal(unit.paths.flags, "");
    assert.ok(unit.paths.test("src/a.ts") && unit.paths.test("src/a.ts"));
    assert.equal(gpu.slot, "gpu");
    assert.equal(gpu.paths, null);
    const err = (built) => {
      try {
        validate({ ...base, checks: { built } });
      } catch (e) {
        assert.ok(e instanceof ConfigError);
        return e.message;
      }
      assert.fail("expected a ConfigError");
    };
    assert.match(
      err([{ run: "npm test", slot: "hevy" }]),
      /checks\.built\[0\]\.slot must name a pool \(pools: browser, heavy; got "hevy"\)/,
    );
    assert.match(
      err([{ run: "npm test", slot: 3 }]),
      /checks\.built\[0\]\.slot must name a pool/,
    );
    assert.match(
      err([{ run: "npm test", paths: ["src/"] }]),
      /checks\.built\[0\]\.paths must be a regular expression/,
    );
  } finally {
    if (engine === undefined) delete process.env.FACTORY_ENGINE_HOME;
    else process.env.FACTORY_ENGINE_HOME = engine;
  }
});

test("loading: no config, a config that fails, and one with no default export each say so", async () => {
  const dir = tmp("no-config");
  await assert.rejects(
    loadProject(dir),
    /no \.factory\/config\.mjs in .*a project needs one/,
  );
  mkdirSync(join(dir, ".factory"));
  writeFileSync(join(dir, ".factory", "config.mjs"), "export default {;\n");
  await assert.rejects(loadProject(dir), /config\.mjs doesn't load/);
  const other = tmp("no-default");
  mkdirSync(join(other, ".factory"));
  writeFileSync(join(other, ".factory", "config.mjs"), "export const x = 1;\n");
  await assert.rejects(loadProject(other), /export default the config object/);
});

test("--project is taken out of the arguments wherever it is", () => {
  assert.deepEqual(takeProject(["status", "--project", "/r", "--json"]), {
    project: "/r",
    argv: ["status", "--json"],
  });
  assert.deepEqual(takeProject(["status"]), {
    project: null,
    argv: ["status"],
  });
  assert.throws(
    () => takeProject(["status", "--project"]),
    /needs the project's folder/,
  );
});

test("the launchd agent runs the project's heartbeat from its checkout, under its label", () => {
  const p = validate(
    {
      name: "kim",
      repo: "me/kim",
      launchd: { label: "dev.kim.factory", log: "/logs/w.log" },
    },
    { root: "/r/kim & co" },
  );
  const xml = launchAgent(p, { command: "/bin/factory", path: "/usr/bin" });
  assert.match(xml, /<key>Label<\/key><string>dev\.kim\.factory<\/string>/);
  assert.match(
    xml,
    /<string>\/bin\/factory<\/string>\s*<string>watch<\/string>\s*<string>--merge<\/string>\s*<string>--feed<\/string>\s*<string>--project<\/string>\s*<string>\/r\/kim &amp; co<\/string>/,
  );
  assert.match(
    xml,
    /<key>WorkingDirectory<\/key><string>\/r\/kim &amp; co<\/string>/,
  );
  assert.match(
    xml,
    /<key>StandardOutPath<\/key><string>\/logs\/w\.log<\/string>/,
  );
});

test("two projects side by side: each found from its own checkouts, each with its own state", async () => {
  const base = tmp("two-projects");
  const engine = join(base, "engine");
  process.env.FACTORY_ENGINE_HOME = engine;
  try {
    const a = repo(join(base, "a"), config("alpha", join(base, "alpha")));
    const b = repo(join(base, "b"), config("beta", join(base, "beta")));
    // A worktree of alpha (as an item's workspace is): found as alpha, read from alpha's checkout.
    execFileSync(
      "git",
      ["worktree", "add", "-q", join(base, "a-item"), "-b", "item"],
      {
        cwd: a,
        stdio: "ignore",
      },
    );
    const pa = await loadProject(a);
    const pb = await loadProject(b);
    register(pa);
    register(pb);
    assert.deepEqual(Object.keys(readRegistry().projects).sort(), [
      "alpha",
      "beta",
    ]);
    const env = {};
    assert.equal(projectRoot({ cwd: join(base, "a-item"), env }), a);
    assert.equal(projectRoot({ cwd: b, env }), b);
    assert.equal(projectRoot({ cwd: a, env: { FACTORY_PROJECT: b } }), b);
    assert.throws(
      () => projectRoot({ cwd: base, env }),
      /which project\?.*alpha.*beta/,
    );
    // A third project can't share a state, a home or a launchd label.
    const c = validate(
      {
        name: "gamma",
        repo: "me/gamma",
        paths: { state: pa.state, home: join(base, ".g") },
      },
      { root: join(base, "c") },
    );
    assert.throws(() => register(c), /gamma's state or home is alpha's too/);
    const d = validate(
      {
        name: "delta",
        repo: "me/delta",
        paths: { state: join(base, "d"), home: join(base, ".d") },
        launchd: { label: pb.launchd.label },
      },
      { root: join(base, "d-repo") },
    );
    assert.throws(() => register(d), /launchd label is beta's too/);
  } finally {
    delete process.env.FACTORY_ENGINE_HOME;
  }
});

// The CLI for two projects, as installed: each command reads and writes only its project's state.
test("the factory command keeps two projects apart, and install writes each one's agent", () => {
  const base = tmp("two-clis");
  const a = repo(join(base, "a"), config("alpha", join(base, "alpha")));
  const b = repo(join(base, "b"), config("beta", join(base, "beta")));
  const env = {
    ...process.env,
    FACTORY_ENGINE_HOME: join(base, "engine"),
    FACTORY_COMMAND: join(base, "bin", "factory"),
    FACTORY_LAUNCH_AGENTS: join(base, "agents"),
    FACTORY_NO_RETRO: "1",
  };
  delete env.FACTORY_HOME;
  delete env.FACTORY_SHARED;
  delete env.FACTORY_PROJECT;
  delete env.FACTORY_REPO;
  const factory = (cwd, ...args) =>
    execFileSync(process.execPath, [FACTORY, ...args], {
      cwd,
      env,
      encoding: "utf8",
    });
  // A project's old shim folder (from before the engine served several) is kept up to date.
  mkdirSync(join(base, "alpha", "state", "shim"), { recursive: true });
  factory(a, "install");
  factory(base, "install", "--project", b);
  const registry = JSON.parse(
    readFileSync(join(base, "engine", "projects.json"), "utf8"),
  );
  assert.deepEqual(Object.keys(registry.projects).sort(), ["alpha", "beta"]);
  assert.ok(existsSync(join(base, "engine", "bin", "guard.mjs")));
  assert.ok(existsSync(join(base, "engine", "bin", "README.md")));
  assert.match(
    readFileSync(join(base, "bin", "factory"), "utf8"),
    /engine\/bin\/factory\.mjs/,
  );
  for (const [name, root] of [
    ["alpha", a],
    ["beta", b],
  ])
    assert.match(
      readFileSync(join(base, "agents", `dev.factory.${name}.plist`), "utf8"),
      new RegExp(`<string>--project</string>\\s*<string>${root}</string>`),
    );
  const script = readFileSync(join(base, "engine", "shim", "claude"), "utf8");
  assert.ok(script.includes(join(base, "alpha", "state", "state.json")));
  assert.ok(script.includes(join(base, "beta", "state", "state.json")));
  assert.equal(
    readFileSync(join(base, "alpha", "state", "shim", "claude"), "utf8"),
    script,
  );

  // Each project's line, from its own checkout, in its own state.
  factory(a, "parallel", "3");
  factory(b, "line", "stop", "--detail", "beta is paused");
  assert.match(factory(a, "status"), /^line running · 3 at a time/);
  assert.match(
    factory(b, "status"),
    /^line stopped: beta is paused · 1 at a time/,
  );
  assert.equal(
    JSON.parse(readFileSync(join(base, "alpha", "state", "state.json"), "utf8"))
      .parallel,
    3,
  );
  assert.equal(
    JSON.parse(readFileSync(join(base, "beta", "state", "state.json"), "utf8"))
      .line,
    "stopped: beta is paused",
  );
  // Browser runs are the machine's: set from one project, seen from the other.
  factory(a, "browsers", "4");
  assert.match(factory(b, "status"), /browsers 4 at a time/);
  // A project with no stages says so rather than reading another's.
  assert.throws(
    () =>
      execFileSync(process.execPath, [FACTORY, "add", "12.1"], {
        cwd: b,
        env,
        stdio: "pipe",
      }),
    (e) => /beta has no stages/.test(String(e.stderr)),
  );
});

test("the stand-in sends a factory chat of any installed project to the relay, which finds its project", () => {
  const dir = tmp("stand-in-two");
  const shim = join(dir, "shim");
  const fake = join(dir, "fake");
  for (const d of [
    shim,
    fake,
    join(dir, "w-a"),
    join(dir, "w-b"),
    join(dir, "elsewhere"),
  ])
    mkdirSync(d, { recursive: true });
  const exe = (file, body) => {
    writeFileSync(file, `#!/bin/sh\n${body}\n`);
    chmodSync(file, 0o755);
  };
  exe(join(fake, "claude"), 'echo "real $*"');
  exe(join(fake, "kim"), 'echo "kim $*"');
  const item = (id, worktree) => ({
    id,
    kind: "bug",
    title: `Item ${id}`,
    station: "build",
    worktree,
    history: [],
  });
  const states = [];
  for (const [name, kimId, id] of [
    ["alpha", "fac-a", "i1"],
    ["beta", null, "i2"],
  ]) {
    const state = join(dir, name);
    mkdirSync(state);
    const worktree = join(dir, name === "alpha" ? "w-a" : "w-b");
    writeFileSync(
      join(state, "state.json"),
      JSON.stringify(
        {
          kim: name === "beta" ? { id: "fac-b" } : undefined,
          items: { [id]: item(id, worktree) },
        },
        null,
        2,
      ),
    );
    states.push({ name, state, kim: kimId });
  }
  const engine = join(dir, "engine");
  mkdirSync(engine);
  writeFileSync(
    join(engine, "projects.json"),
    JSON.stringify({
      projects: Object.fromEntries(states.map((s) => [s.name, s])),
    }),
  );
  exe(
    join(shim, "claude"),
    standIn({
      relay: RELAY,
      states: states.map((s) => join(s.state, "state.json")),
    }).replace(/^#!.*\n/, ""),
  );
  const run = (cwd) =>
    execFileSync(join(shim, "claude"), ["--input-format", "stream-json"], {
      cwd,
      encoding: "utf8",
      env: {
        PATH: `${shim}:${fake}:${join(process.execPath, "..")}:/usr/bin:/bin`,
        HOME: dir,
        FACTORY_ENGINE_HOME: engine,
      },
    }).trim();
  assert.match(
    run(join(dir, "w-a")),
    /^kim factory relay fac-a --item i1 --role builder/,
  );
  assert.match(
    run(join(dir, "w-b")),
    /^kim factory relay fac-b --item i2 --role builder/,
  );
  assert.equal(run(join(dir, "elsewhere")), "real --input-format stream-json");
});

test("the verifier's model is the other model from the builder unless the config names one", () => {
  const plain = validate({ name: "kim", repo: "me/kim" }, { root: "/r/kim" });
  assert.equal(plain.models.roles.verifier, undefined);
  const set = validate(
    { name: "kim", repo: "me/kim", models: { roles: { verifier: "opus" } } },
    { root: "/r/kim" },
  );
  assert.equal(set.models.roles.verifier, "opus");
  assert.throws(
    () =>
      validate(
        { name: "kim", repo: "me/kim", models: { roles: { verifier: "gpt" } } },
        { root: "/r/kim" },
      ),
    /models\.roles\.verifier/,
  );
});

test("each role's effort and the sessions' skills and code mode come from the config, with the engine's defaults", () => {
  const c = validate({ name: "kim", repo: "me/kim" }, { root: "/r/kim" });
  assert.deepEqual(c.models.effort, {
    "ci-fixer": "low",
    retro: "low",
    reverify: "low",
  });
  assert.deepEqual(c.sessions, {
    skills: null,
    codeMode: false,
    tools: {},
    resumeTrial: true,
  });
  const own = validate(
    {
      name: "kim",
      repo: "me/kim",
      models: { effort: { verifier: "low", retro: null } },
      sessions: { skills: ["write-extension"], codeMode: true },
    },
    { root: "/r/kim" },
  );
  assert.deepEqual(own.models.effort, {
    "ci-fixer": "low",
    reverify: "low",
    verifier: "low",
  });
  assert.deepEqual(own.sessions, {
    skills: ["write-extension"],
    codeMode: true,
    tools: {},
    resumeTrial: true,
  });
  assert.throws(
    () =>
      validate(
        {
          name: "kim",
          repo: "me/kim",
          models: { effort: { builder: "huge" } },
          sessions: { skills: "all", codeMode: "yes" },
        },
        { root: "/r/kim" },
      ),
    /models\.effort\.builder[\s\S]*sessions\.skills[\s\S]*sessions\.codeMode/,
  );
});

test("plan.factor defaults to the engine's, takes a number above 0, and refuses anything else", async () => {
  const { PLAN_FACTOR, validate: v } = await import("./project.mjs");
  const base = { name: "b", repo: "me/b" };
  assert.equal(PLAN_FACTOR, 0.045);
  assert.equal(v(base, { root: "/r" }).plan.factor, 0.045);
  assert.equal(v({ ...base, plan: {} }, { root: "/r" }).plan.factor, 0.045);
  assert.equal(
    v({ ...base, plan: { factor: 0.1 } }, { root: "/r" }).plan.factor,
    0.1,
  );
  for (const factor of [-1, 0, "0.1", NaN, Infinity])
    assert.throws(
      () => v({ ...base, plan: { factor } }, { root: "/r" }),
      /plan\.factor must be a number above 0/,
    );
  assert.throws(
    () => v({ ...base, plan: { rate: 1 } }, { root: "/r" }),
    /plan\.rate is not a setting/,
  );
});

test("sessions.tools: each role's tool list as given, {} when unset, anything else refused by name", async () => {
  const tools = { verifier: ["Bash", "Read", "Grep", "Glob"], retro: ["Read"] };
  const c = validate(
    { name: "kim", repo: "me/kim", sessions: { tools } },
    { root: "/r/kim" },
  );
  assert.deepEqual(c.sessions.tools, tools);
  for (const bad of ["Bash", [1], [], { a: 1 }, ["Bash,Read"]])
    assert.throws(
      () =>
        validate(
          {
            name: "kim",
            repo: "me/kim",
            sessions: { tools: { verifier: bad } },
          },
          { root: "/r/kim" },
        ),
      (e) =>
        e instanceof ConfigError &&
        /sessions\.tools\.verifier must be a list of tool names/.test(
          e.message,
        ),
    );
  assert.throws(
    () =>
      validate(
        { name: "kim", repo: "me/kim", sessions: { tools: ["Bash"] } },
        { root: "/r/kim" },
      ),
    /sessions\.tools/,
  );
  // This repository's own config narrows only the verifier.
  const own = await loadProject(join(import.meta.dirname, ".."));
  assert.deepEqual(own.sessions.tools, {
    verifier: ["Bash", "Read", "Grep", "Glob"],
  });
  assert.equal(own.sessions.codeMode, true);
});
