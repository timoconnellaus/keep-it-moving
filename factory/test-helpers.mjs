// A test's item at a station, as a real item is there (i39): its own temp project (a git repo with
// a config and the contract's brief), the hidden scenarios with their manifest and interface.md, a
// workspace on the item's branch with a build commit pushed to a bare origin, and the item's state
// made by applying the events that bring a real item to that station. A test of a new path drives
// the item through the real `factory` command from there, on to the next station:
//
//   const p = itemAt("verify");
//   p.factory(p.work, "event", p.id, "verify-pass", "--no-launch");
//   assert.equal(p.state().station, "ci");
//   assert.equal(p.state().verdict.sha, p.head());
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { apply, newItem } from "./machine.mjs";
import { fakeTools } from "./test-fakes.mjs";

const FACTORY = join(import.meta.dirname, "factory.mjs");
const STATIONS = ["contract", "build", "verify", "ci", "ci-fix"];
const VERIFIER = "fable";

// A scenario that passes, the default file's text.
const passing = (id) =>
  `import { test } from "node:test";\n\ntest("${id}'s agreed example", () => {});\n`;

const base = (to) => to.split("/").at(-1);

// `opts.config` adds lines to the project's config (`commands: { lint: "…" },`, say), and
// `opts.proof` lets contract-ok prove the scenarios on main, as it does for real.
export function itemAt(station, opts = {}) {
  if (!STATIONS.includes(station))
    throw new Error(
      `itemAt: no item at ${station} (one of ${STATIONS.join(", ")})`,
    );
  const id = opts.id ?? "i1";
  const branch = `factory/${id}`;
  const files = opts.files ?? {
    [`tests/factory-${id}.test.js`]: passing(id),
  };
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `item-at-${station}-`)));
  const root = join(dir, "project");
  const work = join(dir, "work");
  const origin = join(dir, "origin.git");
  const stateDir = join(dir, "state");
  const hidden = join(dir, "hidden", "scenarios", id);
  const stateFile = join(stateDir, "state.json");

  const sh = (cwd, ...a) =>
    execFileSync("git", a, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
  const who = ["-c", "user.email=factory@example.com", "-c", "user.name=f"];

  // The project: a git repo on main with the config and the contract's brief, pushed to origin.
  mkdirSync(join(root, ".factory", "roles"), { recursive: true });
  writeFileSync(
    join(root, ".factory", "config.mjs"),
    `export default {
  name: "item-at",
  repo: "me/item-at",
  paths: { state: ${JSON.stringify(stateDir)}, home: ${JSON.stringify(join(dir, "hidden"))} },${opts.config ? `\n  ${opts.config}` : ""}
};
`,
  );
  writeFileSync(
    join(root, ".factory", "roles", "contract.md"),
    "# Role: contract\n",
  );
  sh(dir, "init", "-q", "--bare", "-b", "main", origin);
  sh(root, "init", "-q", "-b", "main");
  sh(root, "add", ".");
  sh(root, ...who, "commit", "-q", "-m", "start");
  sh(root, "remote", "add", "origin", origin);
  sh(root, "push", "-q", "origin", "main");

  // The workspace: a clone on the item's branch, with the build committed and pushed.
  sh(dir, "clone", "-q", origin, work);
  sh(work, "config", "user.email", "factory@example.com");
  sh(work, "config", "user.name", "f");
  sh(work, "checkout", "-q", "-b", branch);
  writeFileSync(join(work, "app.js"), "export const built = true;\n");
  sh(work, "add", ".");
  sh(work, "commit", "-q", "-m", `${id}: the build`);
  sh(work, "push", "-q", "-u", "origin", branch);
  const built = sh(work, "rev-parse", "HEAD");

  // The hidden scenarios, as the contract left them.
  mkdirSync(hidden, { recursive: true });
  const writeScenario = (to, text) =>
    writeFileSync(join(hidden, base(to)), text);
  const manifest = (tos) =>
    writeFileSync(
      join(hidden, "manifest.json"),
      `${JSON.stringify(
        {
          files: tos.map((to) => ({ from: base(to), to })),
          commands: [`node --test ${tos.join(" ")}`],
        },
        null,
        2,
      )}\n`,
    );
  for (const [to, text] of Object.entries(files)) writeScenario(to, text);
  manifest(Object.keys(files));
  writeFileSync(
    join(hidden, "interface.md"),
    "# Interface\n\n- `app.run(input)` returns the result.\n",
  );

  // The item, brought to its station by the events a real one has.
  const pr = opts.item?.pr ?? 1;
  let item = newItem({
    id,
    kind: "factory",
    title: `Item ${id}`,
    source: { issue: Number(id.replace(/\D/g, "")) || 1 },
  });
  item = apply(item, { type: "start", branch, worktree: work });
  if (station !== "contract") {
    item = apply(item, {
      type: "contract-ok",
      work: { kind: "routine", size: "normal" },
      detail: `${Object.keys(files).length} scenarios`,
    });
  }
  if (["verify", "ci", "ci-fix"].includes(station)) {
    item = apply(item, { type: "built", sha: built, pr });
    item = {
      ...item,
      scenarioRun: {
        sha: built,
        passed: true,
        at: new Date().toISOString(),
        started: new Date().toISOString(),
      },
    };
  } else item = { ...item, pr };
  if (["ci", "ci-fix"].includes(station)) {
    item = apply(item, { type: "verify-pass", sha: built, model: VERIFIER });
    // The adoption: the scenarios join the PR, and the verdict moves to that commit.
    for (const [to, text] of Object.entries(files)) {
      mkdirSync(dirname(join(work, to)), { recursive: true });
      writeFileSync(join(work, to), text);
    }
    sh(work, "add", ...Object.keys(files));
    sh(
      work,
      "commit",
      "-q",
      "-m",
      `Factory ${id}: the agreed scenarios as regression tests`,
      "-m",
      `Factory-Item: ${id}`,
    );
    sh(work, "push", "-q", "origin", "HEAD");
    item = {
      ...item,
      scenarioFiles: Object.keys(files),
      verdict: {
        ...item.verdict,
        sha: sh(work, "rev-parse", "HEAD"),
        scenariosAdded: true,
      },
    };
  }
  if (station === "ci-fix")
    item = apply(item, {
      type: "ci-failed",
      detail: "CI failed: lint",
    });
  item = { ...item, ...opts.item };
  if (station === "ci-fix" && !(item.ciFixes >= 1)) item.ciFixes = 1;

  mkdirSync(stateDir, { recursive: true });
  writeFileSync(
    stateFile,
    JSON.stringify(
      {
        version: 1,
        items: { [id]: item },
        ranking: [],
        line: "running",
        parallel: 1,
      },
      null,
      2,
    ),
  );

  // The fake gh and orca (test-fakes.mjs), first on the PATH of every factory command it runs, and
  // a stand-in guard in the engine's home, so a session launches with no more setup.
  const fakes = fakeTools(dir, opts.answers);
  mkdirSync(join(dir, "engine", "bin"), { recursive: true });
  writeFileSync(join(dir, "engine", "bin", "guard.mjs"), "");

  // The real factory command for this project, with nothing of the caller's factory in its env.
  const env = { ...process.env };
  env.PATH = fakesFirst(fakes.bin, process.env.PATH);
  for (const k of Object.keys(env)) if (k.startsWith("FACTORY_")) delete env[k];
  Object.assign(env, {
    FACTORY_PROJECT: root,
    FACTORY_ENGINE_HOME: join(dir, "engine"),
    FACTORY_NO_RETRO: "1",
    // The fake gh's PR is this workspace's (test-fakes.mjs).
    FAKES_WORKSPACE: work,
  });
  // contract-ok proves the scenarios on main (prove.mjs, #301), and the default scenario passes
  // there: only a test of the proof (`proof: true`) runs it.
  // The proof's own `node --test` mustn't report to this test's runner (NODE_TEST_CONTEXT).
  if (!opts.proof) env.FACTORY_NO_PROOF = "1";
  else delete env.NODE_TEST_CONTEXT;
  const run = (cwd, ...args) => {
    const r = spawnSync(process.execPath, [FACTORY, ...args], {
      cwd,
      env,
      encoding: "utf8",
    });
    return {
      status: r.status ?? 1,
      stdout: r.stdout ?? "",
      stderr: r.stderr || (r.error ? String(r.error) : ""),
    };
  };
  const factory = (cwd, ...args) => {
    const r = run(cwd, ...args);
    if (r.status !== 0) {
      const err = new Error(
        `factory ${args.join(" ")} exited ${r.status}: ${r.stderr.trim()}`,
      );
      Object.assign(err, r);
      throw err;
    }
    return r.stdout;
  };
  const all = () => JSON.parse(readFileSync(stateFile, "utf8"));
  const state = () => all().items[id];
  const save = (patch) => {
    const s = all();
    s.items[id] = { ...s.items[id], ...patch };
    writeFileSync(stateFile, JSON.stringify(s, null, 2));
  };
  const git = (...a) => sh(work, ...a);

  return {
    id,
    dir,
    root,
    work,
    origin,
    hidden,
    factory,
    run,
    state,
    save,
    git,
    head: () => git("rev-parse", "HEAD"),
    remoteHead: () => sh(origin, "rev-parse", branch),
    writeScenario,
    manifest,
    fakes,
  };
}

// The PATH with the fakes first, but after a test's own stand-in gh or orca: a folder in the temp
// dir holding one, which an older test put on process.env.PATH before calling itemAt (the files on
// STUB_ALLOW_LIST, and adopted scenarios), so its stand-in still answers.
function fakesFirst(bin, path = "") {
  const tmps = [tmpdir(), realpathSync(tmpdir())];
  const parts = path.split(delimiter).filter(Boolean);
  const own = parts.filter(
    (p) =>
      tmps.some((t) => p.startsWith(t)) &&
      (existsSync(join(p, "gh")) || existsSync(join(p, "orca"))),
  );
  const rest = parts.filter((p) => !own.includes(p));
  return [...own, bin, ...rest].join(delimiter);
}

// Five well-formed examples (issue #47), for a test issue's body that adding and starting it
// must take: withExamples(body) puts them first, so they never run into a section of the body.
export const FIVE_EXAMPLES = [1, 2, 3, 4, 5]
  .map(
    (i) =>
      `${i}. Given a party of ${i}, when they open the invoice, then it shows ${i} lines.`,
  )
  .join("\n");
export const withExamples = (body) => `${FIVE_EXAMPLES}\n\n${body ?? ""}`;
