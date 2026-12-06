// A project's factory: its config (`.factory/config.mjs` in the project's repo), checked and
// filled in with the engine's defaults; the machine's list of installed projects; and which
// project a command runs for (README.md, "Projects").
//
// The engine knows nothing about any one project. Everything a project decides (its commands,
// its stages, its role briefs, its models, where its state and hidden home are, its launchd
// agent, its factory in kim, the commands `factory browser` may run, its screen checks) is in
// its config. Several projects can run on one machine: each has its own state, hidden home,
// launchd agent and kim factory; the engine, the stand-in `claude` and the browser slots are
// shared.

import { loadFactories, mainFactory } from "./factories.mjs";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { FINISHED, LIMITS } from "./machine.mjs";
import { validateWork } from "./models.mjs";
import { DEFAULT_POOLS, engineHome, POOL_NAME, poolNames } from "./store.mjs";

export const CONFIG = ".factory/config.mjs";

export class ConfigError extends Error {}

// The models a role may name, and what each role runs on unless the config says otherwise. The
// verifier is the other model from the builder (machine.mjs, verifierModel) unless the config's
// `models.roles.verifier` names one. `judge` is the verifier's short session on a failed scenario
// run, and `reverify` its session on a CI fix after a reviewed build (README.md, "Verify").
export const MODEL_IDS = {
  opus: "claude-opus-5-5",
  fable: "claude-fable-5-2",
  sonnet: "claude-sonnet-5-5",
  haiku: "claude-haiku-5-5",
};
export const ROLE_MODELS = {
  contract: "opus",
  designer: "fable",
  builder: "opus",
  design: "fable",
  "ci-fixer": "sonnet",
  retro: "opus",
  coordinator: "opus",
  judge: "opus",
  reverify: "sonnet",
  repair: "sonnet",
};

// The commands a project names for its sessions (they go in every session's prompt). Any other
// name is allowed too; these are the ones the engine itself may run.
//   install  sets up a fresh checkout (the scenario runner runs it, unless scenarios.setup is set)
//   format   formats files, given as arguments (the scenarios' commit is formatted with it)
// What one item may cost, in list dollars of its sessions (tokens.mjs, workspaceCost), before the
// factory holds it for the coordinator: about three times the median merged item (README.md,
// "Budget"; $7.56 for kim and $9.64 for Composable OS on 2026-12-04).
export const ITEM_BUDGET = 30;

// What the account pays per list dollar on its plan (a subscription, not the API): the measures'
// token costs are list dollars × this (README.md, "Measures"), set per project as `plan.factor`.
export const PLAN_FACTOR = 0.045;

// Each role's reasoning effort, passed to `orca agent launch --effort` (unset: Orca's default,
// medium). The short, mechanical stations run low.
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
export const ROLE_EFFORT = { "ci-fixer": "low", retro: "low", reverify: "low" };

export const COMMAND_NAMES = [
  "install",
  "test",
  "lint",
  "typecheck",
  "e2e",
  "shoot",
  "docs",
  "format",
];

const KNOWN = {
  "": [
    "name",
    "repo",
    "mainBranch",
    "paths",
    "launchd",
    "kim",
    "docs",
    "models",
    "commands",
    "scenarios",
    "browser",
    "run",
    "ports",
    "stages",
    "screens",
    "guard",
    "ci",
    "deploy",
    "checks",
    "budget",
    "plan",
    "sessions",
  ],
  paths: ["state", "home"],
  launchd: ["label", "log", "path"],
  kim: ["factory"],
  docs: ["readme", "roles"],
  models: ["ids", "roles", "effort", "byWork", "bySize"],
  scenarios: ["setup", "listTests", "env"],
  "scenarios.listTests": ["script", "pattern"],
  ports: ["env", "browser", "scenarios"],
  stages: ["read", "where", "next"],
  screens: ["words", "widths", "checks"],
  "screens.checks": ["files", "note"],
  guard: ["tests"],
  ci: ["workflow", "fixRounds"],
  deploy: ["run"],
  checks: ["built"],
  budget: ["item"],
  plan: ["factor"],
  sessions: ["skills", "codeMode", "tools", "resumeTrial"],
};

const isObj = (v) =>
  v !== null &&
  typeof v === "object" &&
  !Array.isArray(v) &&
  !(v instanceof RegExp);
const isStr = (v) => typeof v === "string" && v.trim() !== "";
const tilde = (p) =>
  p === "~" ? homedir() : p.startsWith("~/") ? join(homedir(), p.slice(2)) : p;

// The config as the engine uses it: every setting present, paths absolute. Throws a ConfigError
// listing every problem at once, each with the setting's name.
export function validate(raw, { root, file = CONFIG } = {}) {
  if (!isObj(raw))
    throw new ConfigError(
      `${file}: export default an object, e.g. export default { name: "my-app", repo: "me/my-app" }`,
    );
  const problems = [];
  const bad = (path, msg) => problems.push(`${path} ${msg}`);
  const unknown = (obj, at) => {
    for (const k of Object.keys(obj))
      if (!KNOWN[at].includes(k))
        bad(
          at ? `${at}.${k}` : k,
          `is not a setting (known: ${KNOWN[at].join(", ")})`,
        );
  };
  const section = (at, v) => {
    if (v === undefined) return {};
    if (!isObj(v)) {
      bad(at, "must be an object");
      return {};
    }
    if (KNOWN[at]) unknown(v, at);
    return v;
  };
  const str = (at, v, fallback) => {
    if (v === undefined || v === null) return fallback;
    if (!isStr(v)) bad(at, "must be a non-empty string");
    return v;
  };
  const path = (at, v, fallback) => {
    const p = str(at, v, fallback);
    if (typeof p !== "string") return p;
    const abs = tilde(p);
    if (!isAbsolute(abs))
      bad(at, `must be absolute or start with ~/ (got ${p})`);
    return resolve(abs);
  };
  const regex = (at, v, fallback) => {
    if (v === undefined || v === null) return fallback;
    if (!(v instanceof RegExp)) bad(at, "must be a regular expression");
    return v;
  };
  unknown(raw, "");

  const name = raw.name;
  if (!isStr(name) || !/^[a-z][a-z0-9-]{0,39}$/.test(name))
    bad(
      "name",
      "must be a short id: lower case letters, digits and -, e.g. my-app",
    );
  const id = isStr(name) ? name : "project";
  if (!isStr(raw.repo) || !/^[\w.-]+\/[\w.-]+$/.test(raw.repo))
    bad("repo", "must be the GitHub repository as owner/name");
  const mainBranch = str("mainBranch", raw.mainBranch, "main");

  const paths = section("paths", raw.paths);
  const state = path(
    "paths.state",
    paths.state,
    `~/.local/share/${id}-factory`,
  );
  const home = path("paths.home", paths.home, `~/.${id}-factory`);
  if (typeof state === "string" && state === home)
    bad(
      "paths.home",
      "must not be the same folder as paths.state (the home is hidden, the state is not)",
    );
  for (const [at, p] of [
    ["paths.state", state],
    ["paths.home", home],
  ])
    if (
      root &&
      typeof p === "string" &&
      (p === root || p.startsWith(root + sep))
    )
      bad(
        at,
        "must be outside the repository (sessions work in its checkouts)",
      );

  const launchd = section("launchd", raw.launchd);
  const kim = section("kim", raw.kim);
  const docs = section("docs", raw.docs);
  const models = section("models", raw.models);
  const ids = { ...MODEL_IDS, ...section("models.ids", models.ids) };
  for (const [k, v] of Object.entries(ids))
    if (!isStr(v)) bad(`models.ids.${k}`, "must be a model id");
  const roles = { ...ROLE_MODELS };
  for (const [r, m] of Object.entries(
    models.roles === undefined ? {} : models.roles,
  )) {
    if (!(r in ROLE_MODELS) && r !== "verifier")
      bad(
        `models.roles.${r}`,
        `is not a role (roles: ${[...Object.keys(ROLE_MODELS), "verifier"].join(", ")})`,
      );
    else if (!(m in ids))
      bad(`models.roles.${r}`, `names ${m}, which isn't in models.ids`);
    else roles[r] = m;
  }
  if (models.roles !== undefined && !isObj(models.roles))
    bad("models.roles", "must be an object");

  const commands = {};
  if (raw.commands !== undefined) {
    if (!isObj(raw.commands))
      bad("commands", "must be an object of { name: command }");
    else
      for (const [k, v] of Object.entries(raw.commands))
        if (!isStr(v)) bad(`commands.${k}`, "must be a command line");
        else commands[k] = v;
  }

  const scenarios = section("scenarios", raw.scenarios);
  let listTests = null;
  if (scenarios.listTests !== undefined && scenarios.listTests !== null) {
    const l = section("scenarios.listTests", scenarios.listTests);
    listTests = {
      script: str("scenarios.listTests.script", l.script, "lint"),
      pattern: regex("scenarios.listTests.pattern", l.pattern, null),
    };
    if (!listTests.pattern)
      bad(
        "scenarios.listTests.pattern",
        "is needed: which scenario files to list",
      );
  }

  // The environment of every command of a scenario run: a name maps to a value, to null (removed
  // from the run's environment), or to { path } (a path in the run's checkout, made absolute).
  let scenarioEnv = null;
  if (scenarios.env !== undefined && scenarios.env !== null) {
    if (!isObj(scenarios.env))
      bad(
        "scenarios.env",
        "must be an object of { NAME: value | null | { path } }",
      );
    else {
      scenarioEnv = {};
      for (const [k, v] of Object.entries(scenarios.env)) {
        const at = `scenarios.env.${k}`;
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k))
          bad(at, "is not an environment variable's name");
        else if (v === null || typeof v === "string") scenarioEnv[k] = v;
        else if (
          isObj(v) &&
          Object.keys(v).length === 1 &&
          isStr(v.path) &&
          !isAbsolute(v.path) &&
          !v.path.split(/[\\/]/).includes("..")
        )
          scenarioEnv[k] = { path: v.path };
        else
          bad(
            at,
            "must be a string, null (removed), or { path } (a relative path in the checkout)",
          );
      }
    }
  }

  const browser = {};
  if (raw.browser !== undefined) {
    if (!isObj(raw.browser))
      bad("browser", "must be an object of { name: { run, chromium } }");
    else
      for (const [k, v] of Object.entries(raw.browser)) {
        if (
          !isObj(v) ||
          !Array.isArray(v.run) ||
          !v.run.length ||
          !v.run.every(isStr)
        ) {
          bad(
            `browser.${k}`,
            'must be { run: ["command", "arg", ...], chromium: true|false }',
          );
          continue;
        }
        for (const x of Object.keys(v))
          if (!["run", "chromium"].includes(x))
            bad(`browser.${k}.${x}`, "is not a setting (known: run, chromium)");
        if (v.chromium !== undefined && typeof v.chromium !== "boolean")
          bad(`browser.${k}.chromium`, "must be true or false");
        browser[k] = { run: [...v.run], chromium: v.chromium !== false };
      }
  }

  // The commands `factory run` may run, each in the pool it takes a slot in (`slot`), or none.
  // The old `browser` section is the same thing: there `chromium` (true unless it says false)
  // means `slot: "browser"`.
  const run = {};
  for (const [k, v] of Object.entries(browser))
    run[k] = { run: v.run, slot: v.chromium ? "browser" : null };
  if (raw.run !== undefined && raw.run !== null) {
    if (!isObj(raw.run))
      bad(
        "run",
        'must be an object of { name: { run: [...], slot: "<pool>" } }',
      );
    else
      for (const [k, v] of Object.entries(raw.run)) {
        if (
          !isObj(v) ||
          !Array.isArray(v.run) ||
          !v.run.length ||
          !v.run.every(isStr)
        ) {
          bad(
            `run.${k}`,
            'must be { run: ["command", "arg", ...], slot: "<pool>" } (slot is optional)',
          );
          continue;
        }
        for (const x of Object.keys(v))
          if (!["run", "slot", "chromium"].includes(x))
            bad(
              `run.${k}.${x}`,
              "is not a setting (known: run, slot, chromium)",
            );
        if (
          v.slot !== undefined &&
          v.slot !== null &&
          (typeof v.slot !== "string" || !POOL_NAME.test(v.slot))
        )
          bad(
            `run.${k}.slot`,
            'must name a pool: lower case letters, digits and -, e.g. "browser" or "heavy"',
          );
        if (v.chromium !== undefined && typeof v.chromium !== "boolean")
          bad(`run.${k}.chromium`, "must be true or false");
        if (Object.hasOwn(browser, k))
          bad(`run.${k}`, "is named in browser too: name each command once");
        run[k] = {
          run: [...v.run],
          slot:
            typeof v.slot === "string"
              ? v.slot
              : v.slot === undefined && v.chromium === true
                ? "browser"
                : null,
        };
      }
  }

  let ports = null;
  if (raw.ports !== undefined && raw.ports !== null) {
    const p = section("ports", raw.ports);
    ports = {
      env: str("ports.env", p.env, null),
      browser: p.browser,
      scenarios: p.scenarios,
    };
    if (!ports.env)
      bad(
        "ports.env",
        "is needed: the variable the e2e run reads its port from",
      );
    for (const k of ["browser", "scenarios"])
      if (!Number.isInteger(p[k]) || p[k] < 1024 || p[k] > 64000)
        bad(`ports.${k}`, "must be a port number (the first of a range)");
  }

  let stages = null;
  if (raw.stages !== undefined && raw.stages !== null) {
    const s = section("stages", raw.stages);
    if (typeof s.read !== "function")
      bad(
        "stages.read",
        'must be a function (root) => stages (README.md, "Stages")',
      );
    stages = {
      read: s.read,
      where: str("stages.where", s.where, "the stage spec"),
      next: str("stages.next", s.next, null),
    };
  }

  const screens = section("screens", raw.screens);
  const widths =
    screens.widths === undefined
      ? { desktop: 1280, phone: 390 }
      : screens.widths;
  if (!isObj(widths) || !Object.keys(widths).length)
    bad(
      "screens.widths",
      "must be { name: pixels }, e.g. { desktop: 1280, phone: 390 }",
    );
  else
    for (const [k, v] of Object.entries(widths))
      if (!/^[a-z][a-z0-9]*$/.test(k) || !Number.isInteger(v) || v < 200)
        bad(
          `screens.widths.${k}`,
          "must be a width in pixels, named in lower case",
        );
  let checks = null;
  if (screens.checks !== undefined && screens.checks !== null) {
    const c = section("screens.checks", screens.checks);
    checks = {
      files: regex("screens.checks.files", c.files, null),
      note: str("screens.checks.note", c.note, "the screen checks"),
    };
    if (!checks.files)
      bad(
        "screens.checks.files",
        "is needed: which files are the screen checks",
      );
  }

  // The owner's Deploy: a merged item waits at deployable until it runs. None, and merge is done.
  let deploy = null;
  if (raw.deploy !== undefined && raw.deploy !== null) {
    const d = section("deploy", raw.deploy);
    if (isObj(raw.deploy)) {
      if (!isStr(d.run))
        bad(
          "deploy.run",
          'is needed: the shell command that deploys, e.g. "npm ci && npm run deploy"',
        );
      else deploy = { run: d.run };
    }
  }

  // The project's checks: shell commands the engine runs in the item's workspace, in order, before
  // it accepts `built` or `fixed` (checks.mjs). Each may name its `fix`, what to run to mend it;
  // its `slot`, the machine pool it takes a slot in while it runs (issue #215); and its `paths`,
  // a regular expression of the files it covers, so it runs only when the branch changes one
  // (issue #218). With neither, it runs every time, at once.
  const checksSection = section("checks", raw.checks);
  const built = [];
  const SHAPE =
    '{ run: "<shell command>", fix: "<shell command>", slot: "<pool>", paths: /<files>/ }';
  // The pools a check may name: the machine's (its defaults and those the owner set) and those
  // this config's `run` names, which have one slot until set.
  const pools = () => {
    let names = [];
    try {
      names = poolNames();
    } catch {
      names = Object.keys(DEFAULT_POOLS);
    }
    return [
      ...new Set([
        ...names,
        ...Object.values(run)
          .map((r) => r.slot)
          .filter(Boolean),
      ]),
    ];
  };
  if (checksSection.built !== undefined && checksSection.built !== null) {
    if (!Array.isArray(checksSection.built))
      bad("checks.built", `must be a list of ${SHAPE}`);
    else
      checksSection.built.forEach((c, n) => {
        const at = `checks.built[${n}]`;
        if (!isObj(c)) {
          bad(at, `must be ${SHAPE} (only run is needed)`);
          return;
        }
        for (const x of Object.keys(c))
          if (!["run", "fix", "slot", "paths"].includes(x))
            bad(
              `${at}.${x}`,
              "is not a setting (known: run, fix, slot, paths)",
            );
        if (!isStr(c.run)) bad(`${at}.run`, "must be a shell command");
        if (c.fix !== undefined && c.fix !== null && !isStr(c.fix))
          bad(`${at}.fix`, "must be a shell command");
        let slot = null;
        if (c.slot !== undefined && c.slot !== null) {
          const known = pools();
          if (typeof c.slot !== "string" || !known.includes(c.slot))
            bad(
              `${at}.slot`,
              `must name a pool (pools: ${known.join(", ")}; got ${JSON.stringify(c.slot)})`,
            );
          else slot = c.slot;
        }
        // A global or sticky flag would make `test` remember where it stopped: dropped.
        const paths = regex(`${at}.paths`, c.paths, null);
        built.push({
          run: c.run,
          fix: isStr(c.fix) ? c.fix : null,
          slot,
          paths:
            paths instanceof RegExp
              ? new RegExp(paths.source, paths.flags.replace(/[gy]/g, ""))
              : null,
        });
      });
  }

  const guard = section("guard", raw.guard);
  const ci = section("ci", raw.ci);
  const docsReadme = str("docs.readme", docs.readme, null);
  const docsRoles = str("docs.roles", docs.roles, ".factory/roles");

  const config = {
    name: id,
    repo: raw.repo,
    root: root ?? null,
    mainBranch,
    state,
    home,
    launchd: {
      label: str("launchd.label", launchd.label, `dev.factory.${id}`),
      log: path(
        "launchd.log",
        launchd.log,
        `~/Library/Logs/${id}-factory/watch.log`,
      ),
      path: str("launchd.path", launchd.path, null),
    },
    kim: { factory: str("kim.factory", kim.factory, null) },
    docs: {
      readme: docsReadme && root ? resolve(root, docsReadme) : docsReadme,
      roles: root ? resolve(root, docsRoles) : docsRoles,
    },
    models: { ids, roles, ...validateWork(models, ids, bad) },
    commands,
    scenarios: {
      setup: str("scenarios.setup", scenarios.setup, commands.install ?? null),
      listTests,
      env: scenarioEnv,
    },
    browser,
    run,
    ports,
    stages,
    screens: {
      words: regex("screens.words", screens.words, null),
      widths,
      checks,
    },
    guard: { tests: regex("guard.tests", guard.tests, null) },
    ci: {
      workflow: str("ci.workflow", ci.workflow, null),
      fixRounds: LIMITS.ciFixes,
    },
    deploy,
    checks: { built },
  };
  const budgetSection = section("budget", raw.budget);
  let itemBudget = ITEM_BUDGET;
  if (budgetSection.item !== undefined) {
    if (
      typeof budgetSection.item !== "number" ||
      !Number.isFinite(budgetSection.item) ||
      budgetSection.item <= 0
    )
      bad("budget.item", "must be a number of dollars above 0, e.g. 30");
    else itemBudget = budgetSection.item;
  }
  config.budget = { item: itemBudget };
  const planSection = section("plan", raw.plan);
  let planFactor = PLAN_FACTOR;
  if (planSection.factor !== undefined) {
    if (
      typeof planSection.factor !== "number" ||
      !Number.isFinite(planSection.factor) ||
      planSection.factor <= 0
    )
      bad("plan.factor", "must be a number above 0, e.g. 0.045");
    else planFactor = planSection.factor;
  }
  config.plan = { factor: planFactor };
  // How many CI fix rounds an item gets before it is held for the coordinator (machine.mjs).
  if (ci.fixRounds !== undefined) {
    if (!Number.isInteger(ci.fixRounds) || ci.fixRounds < 0)
      bad("ci.fixRounds", "must be a whole number of rounds, e.g. 2");
    else config.ci.fixRounds = ci.fixRounds;
  }
  const effort = { ...ROLE_EFFORT };
  const rawEffort = section("models.effort", models.effort);
  for (const [r, e] of Object.entries(rawEffort)) {
    if (!(r in ROLE_MODELS) && r !== "verifier")
      bad(`models.effort.${r}`, "is not a role");
    else if (e === null) delete effort[r];
    else if (!EFFORTS.includes(e))
      bad(`models.effort.${r}`, `must be one of ${EFFORTS.join(", ")}`);
    else effort[r] = e;
  }
  config.models.effort = effort;
  // Factory sessions (session.mjs): the project's own skills they may see (null: all of them;
  // no one else's ever), and Claude Code's experimental code mode (off).
  const sessions = section("sessions", raw.sessions);
  let skills = null;
  if (sessions.skills !== undefined && sessions.skills !== null) {
    if (
      !Array.isArray(sessions.skills) ||
      !sessions.skills.every((n) => isStr(n))
    )
      bad("sessions.skills", "must be a list of skill names, or null for all");
    else skills = sessions.skills;
  }
  if (sessions.codeMode !== undefined && typeof sessions.codeMode !== "boolean")
    bad("sessions.codeMode", "must be true or false");
  // `tools`: a role's own tool set (Claude Code's --tools), by role name (issue #166). A role
  // without an entry gets Claude Code's default set.
  const tools = {};
  for (const [r, list] of Object.entries(
    section("sessions.tools", sessions.tools),
  )) {
    if (
      !Array.isArray(list) ||
      !list.length ||
      !list.every((n) => isStr(n) && /^[^,\s]+$/.test(n))
    )
      bad(`sessions.tools.${r}`, "must be a list of tool names");
    else tools[r] = [...list];
  }
  // A rebuild's resume trial (sessions.mjs, rebuildPath): on by default.
  if (
    sessions.resumeTrial !== undefined &&
    typeof sessions.resumeTrial !== "boolean"
  )
    bad("sessions.resumeTrial", "must be true or false");
  config.sessions = {
    skills,
    codeMode: sessions.codeMode === true,
    tools,
    resumeTrial: sessions.resumeTrial !== false,
  };
  if (problems.length)
    throw new ConfigError(
      `${file} has ${problems.length} problem(s):\n${problems.map((p) => `  - ${p}`).join("\n")}`,
    );
  return config;
}

// Loads and checks `<root>/.factory/config.mjs`, and its factories (`<root>/.factory/factories.ts`,
// factories.mjs) as `factories`: a bad definition stops every command as a bad config does. The
// guard loads it without them (`factories: false`), so a bad definition doesn't open the sandbox.
export async function loadProject(root, { factories = true } = {}) {
  const dir = resolve(root);
  const file = join(dir, CONFIG);
  if (!existsSync(file))
    throw new ConfigError(
      `no ${CONFIG} in ${dir}: a project needs one (the engine's README.md, "A project's config")`,
    );
  let mod;
  try {
    mod = await import(pathToFileURL(file).href);
  } catch (err) {
    throw new ConfigError(
      `${file} doesn't load: ${err.message.split("\n")[0]}`,
    );
  }
  if (mod.default === undefined)
    throw new ConfigError(`${file}: export default the config object`);
  const config = validate(mod.default, { root: dir, file });
  const defined = factories
    ? await loadFactories(dir, ConfigError)
    : { file: null, factories: [mainFactory()], default: "main" };
  config.factories = defined.factories;
  config.factoriesFile = defined.file;
  config.defaultFactory = defined.default ?? "main";
  return config;
}

// The machine's installed projects (`factory install --project <repo>`), by name: where each
// one's checkout is (the one its rules are read from), its git repository, its state and hidden
// home, its kim factory and launchd label. The stand-in `claude` reads it to tell any project's
// factory chats.
export const registryFile = () => join(engineHome(), "projects.json");

export function readRegistry() {
  const file = registryFile();
  if (!existsSync(file)) return { projects: {} };
  const r = JSON.parse(readFileSync(file, "utf8"));
  return { projects: {}, ...r };
}

export function register(project, { commonDir } = {}) {
  const r = readRegistry();
  for (const p of Object.values(r.projects))
    if (p.name !== project.name) {
      if (p.state === project.state || p.home === project.home)
        throw new ConfigError(
          `${project.name}'s state or home is ${p.name}'s too: each project needs its own (paths.state, paths.home)`,
        );
      if (p.label === project.launchd.label)
        throw new ConfigError(
          `${project.name}'s launchd label is ${p.name}'s too: each project needs its own (launchd.label)`,
        );
      if (project.kim.factory && p.kim === project.kim.factory)
        throw new ConfigError(
          `${project.name}'s kim factory is ${p.name}'s too (kim.factory)`,
        );
    }
  r.projects[project.name] = {
    name: project.name,
    root: project.root,
    commonDir: commonDir ?? gitCommonDir(project.root),
    state: project.state,
    home: project.home,
    kim: project.kim.factory,
    label: project.launchd.label,
  };
  const file = registryFile();
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(r, null, 2)}\n`);
  renameSync(tmp, file);
  return r;
}

// An item that holds a session's place: started and not finished (queued ones haven't started; a
// merged item waiting for the owner's Deploy is off the line, machine.mjs's FINISHED).
export const isBusy = (i) =>
  i.station !== "queued" && !FINISHED.includes(i.station);

// How many items every installed project works now, for the machine's sessions cap (`factory
// sessions`). `me` is the project asking, by its name, state folder or kim factory: its own
// `state`, as it has it loaded, counts in place of its file. A state that can't be read counts
// none.
export function machineBusy({
  name = null,
  stateDir = null,
  kim = null,
  state = null,
} = {}) {
  const byProject = {};
  const busyIn = (s) => Object.values(s?.items ?? {}).filter(isBusy).length;
  const ids = (s) =>
    Object.keys(s?.items ?? {})
      .sort()
      .join(" ");
  // Named, or else (with nothing to name it) the project whose state on disk has the same items.
  const named = name || stateDir || kim;
  const mine = (p, disk) =>
    named
      ? (name && p.name === name) ||
        (stateDir && p.state && resolve(p.state) === resolve(stateDir)) ||
        (kim && p.kim === kim)
      : disk && ids(disk) === ids(state);
  let counted = false;
  for (const p of Object.values(readRegistry().projects)) {
    let disk = null;
    try {
      disk = JSON.parse(readFileSync(join(p.state, "state.json"), "utf8"));
    } catch {
      // Not readable: it counts none.
    }
    if (state && !counted && mine(p, disk)) {
      byProject[p.name] = busyIn(state);
      counted = true;
    } else byProject[p.name] = busyIn(disk);
  }
  if (state && !counted) byProject[name ?? "this project"] = busyIn(state);
  const busy = Object.values(byProject).reduce((a, b) => a + b, 0);
  return { busy, byProject };
}

export function gitCommonDir(dir) {
  try {
    return execFileSync(
      "git",
      ["rev-parse", "--path-format=absolute", "--git-common-dir"],
      {
        cwd: dir,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      },
    ).trim();
  } catch {
    return null;
  }
}

function gitTop(dir) {
  try {
    return execFileSync("git", ["rev-parse", "--show-toplevel"], {
      cwd: dir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

// `--project <dir>` (anywhere in the arguments) taken out of them.
export function takeProject(argv) {
  const at = argv.indexOf("--project");
  if (at < 0) return { project: null, argv };
  if (!argv[at + 1] || argv[at + 1].startsWith("--"))
    throw new ConfigError("--project needs the project's folder");
  return {
    project: argv[at + 1],
    argv: [...argv.slice(0, at), ...argv.slice(at + 2)],
  };
}

// The folder of the project a command runs for: `--project <dir>` (or $FACTORY_PROJECT); else
// the installed project whose repository holds the working folder (any of its worktrees, so an
// item's workspace reads its rules from the installed checkout, not from its own branch); else
// the working folder's repository when it has a config; else the one installed project.
export function projectRoot({
  flag = null,
  cwd = process.cwd(),
  env = process.env,
} = {}) {
  const given = flag ?? env.FACTORY_PROJECT ?? env.FACTORY_REPO;
  if (given) return resolve(given);
  const { projects } = readRegistry();
  const all = Object.values(projects);
  const common = gitCommonDir(cwd);
  if (common) {
    const mine = all.find((p) => p.commonDir === common);
    if (mine) return mine.root;
    const top = gitTop(cwd);
    if (top && existsSync(join(top, CONFIG))) return top;
  }
  if (all.length === 1) return all[0].root;
  throw new ConfigError(
    all.length
      ? `which project? Run factory in a project's checkout, or pass --project <dir> (installed: ${all.map((p) => `${p.name} at ${p.root}`).join(", ")})`
      : `no project here: run factory in a repository with ${CONFIG}, or pass --project <dir>`,
  );
}

// The launchd agent that keeps a project's heartbeat running (`factory watch --merge --feed`).
export function launchAgent(
  project,
  { command, path = process.env.PATH ?? "/usr/bin:/bin" },
) {
  const esc = (s) =>
    String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  const args = [
    command,
    "watch",
    "--merge",
    "--feed",
    "--project",
    project.root,
  ];
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${esc(project.launchd.label)}</string>
  <key>ProgramArguments</key>
  <array>
${args.map((a) => `    <string>${esc(a)}</string>`).join("\n")}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${esc(project.launchd.path ?? [...new Set(path.split(":"))].join(":"))}</string>
    <key>HOME</key><string>${esc(homedir())}</string>
  </dict>
  <key>WorkingDirectory</key><string>${esc(project.root)}</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>60</integer>
  <key>StandardOutPath</key><string>${esc(project.launchd.log)}</string>
  <key>StandardErrorPath</key><string>${esc(project.launchd.log)}</string>
</dict>
</plist>
`;
}
