// The scenario runner (README.md, "Verify"). It runs an item's hidden scenarios as
// tests from a clean checkout of one commit, so a pass means "this commit does what the owner's
// examples say", not "it worked in the builder's worktree".
//
// The contract session writes <home>/scenarios/<item>/ with the scenario files and a
// manifest.json, in the project's own terms (its role brief, roles/contract.md, shows its
// commands):
//
//   {
//     "files": [{ "from": "setup.test.ts", "to": "test/factory-s91-2.test.ts" }],
//     "commands": ["npx vitest run test/factory-s91-2.test.ts"],
//     "walkthrough": {                     // screens only
//       "command": "npx playwright test e2e/factory-s29-6.spec.ts --project=desktop --project=phone",
//       "videos": "test-results"           // copied to <state>/walkthroughs/<item>/<sha>/
//     }
//   }
//
// `files[].to` is where each scenario goes in the checkout, and where it is committed as a
// regression test when the item merges. Its file name carries the item's id (`factory-<id>`, as
// `test/factory-s91-2.test.ts`), so it never lands on a file of the builder's: contract-ok refuses
// a manifest whose target doesn't (`targetProblem`), and a run or the adoption refuses a target the
// build already has that isn't one of the item's own scenario files (`overwrites`). Before the commands, the run sets the checkout up with
// the project's `scenarios.setup` (or its `commands.install`).

import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { WIDTHS } from "./gates.mjs";
import { slotOf, slottedIn } from "./browser.mjs";
import { projectNode } from "./node.mjs";
import { takePoolSlot } from "./slots.mjs";
import { home, paths, shared } from "./store.mjs";
import { recordAtStation } from "./times.mjs";

export function readManifest(id) {
  const file = join(paths.scenarios(id), "manifest.json");
  if (!existsSync(file))
    throw new Error(
      `${id} has no scenarios (${file}): the contract writes them`,
    );
  const m = JSON.parse(readFileSync(file, "utf8"));
  if (
    !Array.isArray(m.files) ||
    !m.files.length ||
    !Array.isArray(m.commands) ||
    !m.commands.length
  )
    throw new Error(`${file} needs files and commands`);
  for (const f of m.files)
    if (f.to.startsWith("/") || f.to.includes(".."))
      throw new Error(`bad target ${f.to}`);
  return m;
}

// What is wrong with the manifest's targets whose file names don't carry the item's id as `factory-<id>` (s39-8,
// 2026-12-04: a target that was the builder's own test file replaced its 15 tests), as a sentence
// for the contract; null when every target does.
export function targetProblem(manifest, id) {
  const esc = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const mark = new RegExp(`factory-${esc}(?![A-Za-z0-9])`);
  const bad = (manifest.files ?? []).filter(
    (f) => !mark.test(String(f.to).split("/").at(-1)),
  );
  if (!bad.length) return null;
  return `every scenario's file name carries the item's id as factory-${id} (as tests/factory-${id}.test.ts), so a scenario never overwrites a file of the builder's: rename ${bad.map((f) => f.to).join(", ")} in the manifest`;
}

// Whether a test file's source writes its own gh or orca program (issue #238), as
// `writeFileSync(join(bin, "gh"), "#!/bin/sh\n…")`, a `script(bin, "orca", …)` helper, or a
// `["gh", FAKE]` pair or a loop over the names: a shebang written, beside a file named gh or orca.
// The engine's tests share one fake of each instead (factory/test-fakes.mjs, fakeTools).
const STUB_NAME = [
  /join\([^()]*,\s*["'`](gh|orca)["'`]\s*\)/,
  /\(\s*[\w.]*(bin|dir|stub|fake)\w*\s*,\s*["'`](gh|orca)["'`]/i,
  /\[\s*["'`](gh|orca)["'`]\s*,\s*[`A-Za-z_$]/,
  /for\s*\(\s*const\s+\w+\s+of\s+\[[^\]]*["'`](gh|orca)["'`]/,
  /\$\{\s*\w+\s*\}\/(gh|orca)["'`]/,
];
export const writesOwnStub = (source) =>
  /#!/.test(source) &&
  /write(File)?(Sync)?\(/.test(source) &&
  STUB_NAME.some((re) => re.test(source));

// An adopted scenario's file name carries its item's id, as factory-i48.test.mjs.
export const isAdoptedScenario = (name) => /factory-[a-z]\d/.test(name);

// The scenario files bound for the engine's own tests (factory/….test.mjs) that write their own
// gh or orca program, as a sentence for the contract; null when none does.
export function engineStubProblem(manifest, id) {
  const bad = (manifest?.files ?? []).filter((f) => {
    if (!/^factory\/.+\.test\.mjs$/.test(String(f.to))) return false;
    const file = join(paths.scenarios(id), f.from);
    return existsSync(file) && writesOwnStub(readFileSync(file, "utf8"));
  });
  if (!bad.length) return null;
  return `${bad.map((f) => f.to).join(", ")} ${bad.length > 1 ? "write their" : "writes its"} own gh or orca program: use fakeTools from factory/test-fakes.mjs (the one fake gh and orca every engine test shares, which answers every call the engine makes and logs it), or itemAt, whose items already run with it`;
}

// The interface the examples assume (i63; Composable OS s89-5, whose scenarios called party.add and
// party.list, names the builder never saw). The contract writes it beside the manifest, as
// <home>/scenarios/<item>/interface.md: the operations, routes, components or commands the examples
// call, with their inputs and outputs. contract-ok is refused without it, and its text (never the
// scenarios themselves) goes into the builder's and the verifier's prompts.
export const interfaceFile = (id) => join(paths.scenarios(id), "interface.md");

// The interface's text, trimmed; null when the file is missing or holds only whitespace.
export function interfaceText(id) {
  const file = interfaceFile(id);
  if (!existsSync(file)) return null;
  const text = readFileSync(file, "utf8").trim();
  return text || null;
}

// The contract's map of the work (map.md beside interface.md): the files to change, the pattern to
// copy (file:line), the tests to run and how, the commands. A hint for the builder, so it needn't
// explore the code the contract already read; contract-ok goes without it, but not with one that
// calls work optional (mapProblem). Null when missing or empty.
export const mapFile = (id) => join(paths.scenarios(id), "map.md");
export function mapText(id) {
  const file = mapFile(id);
  if (!existsSync(file)) return null;
  const text = readFileSync(file, "utf8").trim();
  return text || null;
}

// Why contract-ok can't go yet for want of the interface, as a sentence for the contract; null when
// it is written.
export function interfaceProblem(id) {
  if (interfaceText(id)) return null;
  const file = interfaceFile(id);
  return `${file} ${existsSync(file) ? "is empty" : "is missing"}. Write interface.md beside the manifest: the interface the examples assume, which the builder and the verifier see (the scenarios stay hidden). Name each operation, route, component or command the examples call, with its inputs and outputs, in the project's own terms`;
}

// A map is a hint, so nothing in it may weaken the interface: a builder reads "optionally" and leaves
// the work out (i161). The bare word "optional" describes fields and flags, so it passes.
const OPTIONAL_WORK = /\b(optionally|is optional|if time|nice to have)/i;

// Why contract-ok can't go yet for what the map says, as a sentence for the contract; null when no
// line of it calls work optional.
export function mapProblem(id) {
  const line = mapText(id)
    ?.split(/\r?\n/)
    .find((l) => OPTIONAL_WORK.test(l));
  if (!line) return null;
  return `${mapFile(id)} calls work optional: "${line.trim()}". The builder reads the map, and everything in interface.md is required; drop the word, or drop the behaviour from the interface if the agreed examples don't ask for it`;
}

// The files an earlier adoption committed (its commit's message is the factory's), so a second run
// or adoption may replace them.
function adoptedAt(id, sha, cwd) {
  try {
    return execFileSync(
      "git",
      [
        "log",
        "--format=",
        "--name-only",
        "--diff-filter=AM",
        "--fixed-strings",
        `--grep=Factory ${id}: the agreed scenarios as regression tests`,
        sha,
      ],
      { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    )
      .split("\n")
      .filter(Boolean);
  } catch {
    return [];
  }
}

const inCommit = (sha, path, cwd) =>
  spawnSync("git", ["cat-file", "-e", `${sha}:${path}`], {
    cwd,
    stdio: "ignore",
  }).status === 0;

// The manifest's targets that the build already has at `sha` and that aren't the item's own
// scenario files (`own`, the item's scenarioFiles, or an earlier adoption's): adding the scenarios
// there would overwrite the builder's file.
export function overwrites({ manifest, id, sha, cwd, own = [] }) {
  const mine = new Set([...own, ...adoptedAt(id, sha, cwd)]);
  return manifest.files
    .map((f) => f.to)
    .filter((to) => !mine.has(to) && inCommit(sha, to, cwd));
}

export function overwriteRefusal(id, sha, files) {
  return `refused: ${files.join(", ")} ${files.length > 1 ? "are" : "is"} already in the build at ${sha.slice(0, 12)} and ${files.length > 1 ? "aren't" : "isn't"} one of ${id}'s scenario files, so adding the scenarios would overwrite the builder's file. Nothing was changed: the contract names each scenario's file factory-${id} and sends contract-ok again`;
}

// The same finding at `built` or `fixed`, worded for the session that can rename its file. It
// names only files the build already has.
export function reservedRefusal(id, type, files) {
  return `refused: ${files.join(", ")}: names carrying factory-${id} are reserved for the factory's scenarios; rename your file, commit and send ${type} again`;
}

// A file's bytes at a commit, or null when the commit hasn't it.
function contentAt(sha, path, cwd) {
  const r = spawnSync("git", ["show", `${sha}:${path}`], {
    cwd,
    stdio: ["ignore", "pipe", "ignore"],
    maxBuffer: 64 * 1024 * 1024,
  });
  return r.status === 0 ? r.stdout : null;
}

const same = (a, b) => (a === null || b === null ? a === b : a.equals(b));

// The item's adopted scenario files (`scenarioFiles`) that the branch changed at `sha`: their
// content differs from the latest adoption commit's reachable from `sha` and from the stored
// scenario (the manifest's `from`), so the next verdict's adoption would silently copy over the
// change (i186). A file equal to either is not changed; a file the manifest no longer names is
// left out (the adoption takes it out anyway). No adoption commit, or no scenario files: none.
export function changedScenarios({ id, scenarioFiles, sha, cwd }) {
  if (!scenarioFiles?.length || !sha || !cwd || !existsSync(cwd)) return [];
  let adoption;
  try {
    adoption = execFileSync(
      "git",
      [
        "log",
        "-1",
        "--format=%H",
        "--fixed-strings",
        `--grep=Factory ${id}: the agreed scenarios as regression tests`,
        sha,
      ],
      { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
  } catch {
    return [];
  }
  if (!adoption) return [];
  let files = [];
  try {
    files = readManifest(id).files;
  } catch {
    files = [];
  }
  return scenarioFiles.filter((to) => {
    const at = contentAt(sha, to, cwd);
    if (same(at, contentAt(adoption, to, cwd))) return false;
    const entry = files.find((f) => f.to === to);
    if (!entry) return false;
    const file = join(paths.scenarios(id), entry.from);
    const stored = existsSync(file) ? readFileSync(file) : null;
    return !same(at, stored);
  });
}

// Why `resolve`, `built` or `fixed` is refused while the branch has changed an adopted scenario,
// with the way out: revert it and fix the cause elsewhere, or have the contract change it.
export function changedScenarioRefusal(id, type, files) {
  const many = files.length > 1;
  return `refused: ${files.join(", ")} ${many ? "are" : "is"} the factory's copy of ${many ? "agreed scenarios" : "an agreed scenario"} of ${id}, and the branch changed ${many ? "them" : "it"}; the next verdict would overwrite ${many ? "them" : "it"} with the stored scenario${many ? "s" : ""}, silently undoing the change. Nothing was saved. An adopted scenario file changes only through the contract: revert ${many ? "them" : "it"} (\`git checkout <adoption commit> -- <file>\`) and fix the cause elsewhere (the project's config or a test helper), commit, and send ${type} again; or, if the scenario itself is wrong, have the contract change it: the verifier (at verify) or the CI fixer (at ci-fix) sends \`factory event ${id} scenarios-wrong --summary "..." --detail "..."\`. From a station that can't send it (build, design, ci, or a hold there), revert the file and carry on (resolve, built or fixed); when the scenario then fails, the verifier or the CI fixer sends scenarios-wrong.`;
}

// `ports` is the project's (its config): the variable its e2e reads its port from, and where
// the scenario runs' ports start. A run takes one at random, clear of the browser slots' ports.
// Returns the command's whole output, and its exit (a signal's name when one stopped it).
// `bin` (the checkout's `.nvmrc` Node, node.mjs) goes first on the PATH when there is one.
// `env` is the project's `scenarios.env` (project.mjs), applied over the factory's own.
export function run(cmd, cwd, logFile, ports = null, bin = null, env = null) {
  const port = ports
    ? { [ports.env]: String(ports.scenarios + Math.floor(Math.random() * 600)) }
    : {};
  // The command writes to a file, not a pipe: a command that exits right after printing a lot
  // loses the end of a pipe's output on Linux (CI), and a file keeps all of it, in order.
  const tmpDir = mkdtempSync(join(tmpdir(), "factory-run-"));
  const outFile = join(tmpDir, "out");
  const fd = openSync(outFile, "w");
  let r;
  try {
    r = spawnSync("sh", ["-c", cmd], {
      cwd,
      stdio: ["ignore", fd, fd],
      env: runEnv(process.env, cwd, env, {
        CI: "1",
        ...port,
        ...(bin ? { PATH: `${bin}:${process.env.PATH ?? ""}` } : {}),
      }),
    });
  } finally {
    closeSync(fd);
  }
  const output = `${readFileSync(outFile, "utf8")}${r.error ? `${r.error.message}\n` : ""}`;
  rmSync(tmpDir, { recursive: true, force: true });
  writeFileSync(logFile, `$ ${cmd}\n${output}\n[exit ${r.status}]\n`, {
    flag: "a",
  });
  return {
    ok: r.status === 0,
    command: cmd,
    exit: r.status ?? r.signal ?? "none",
    output,
  };
}

// A scenario command's environment: the factory's (`base`), the run's own settings (`extra`), then
// the project's `scenarios.env`: a string sets a variable, null removes it, and { path } sets it to
// that path in the run's checkout (`cwd`), made absolute. kim's sets the git settings its engine
// tests run under (factory/test-env.mjs), so a scenario sees what `npm run test:factory` gives.
export function runEnv(base, cwd, env = null, extra = {}) {
  const out = { ...base, ...extra };
  for (const [k, v] of Object.entries(env ?? {})) {
    if (v === null) delete out[k];
    else if (typeof v === "string") out[k] = v;
    else out[k] = resolve(cwd, v.path);
  }
  return out;
}

// The pool a scenario step takes a slot in: the pool of the slotted command it runs (the
// project's `run`, browser.mjs), or none. A project that names no slotted command at all keeps
// the old rule: the whole run holds a browser slot (`whole`).
export function stepPool(cmd, run = {}) {
  return slottedIn(cmd, run)[0]?.slot ?? null;
}
const slotsNamed = (run) => Object.values(run ?? {}).some((e) => slotOf(e));

// Runs the item's scenarios at `sha` in a fresh worktree under the factory's home. `setup` sets
// the checkout up first. Each step that runs a slotted command (the project's `run`) waits for a
// slot in its pool for as long as it runs, as `factory run` does; a walkthrough takes a browser
// slot.
export function runScenarios({
  id,
  sha,
  repoRoot,
  walkthrough = false,
  keep = false,
  setup = null,
  ports = null,
  own = [],
  run: commands = {},
  typecheck = null,
  env = null,
}) {
  const manifest = readManifest(id);
  const dir = join(home(), "runs", `${id}-${sha.slice(0, 12)}`);
  const log = join(home(), "runs", `${id}-${sha.slice(0, 12)}.log`);
  mkdirSync(dirname(dir), { recursive: true });
  rmSync(log, { force: true });
  if (existsSync(dir))
    execFileSync("git", ["worktree", "remove", "--force", dir], {
      cwd: repoRoot,
      stdio: "ignore",
    });
  execFileSync("git", ["fetch", "origin", sha], {
    cwd: repoRoot,
    stdio: "ignore",
  });
  // A scenario never overwrites a file of the builder's: the run is refused before it starts.
  const over = overwrites({ manifest, id, sha, cwd: repoRoot, own });
  if (over.length) throw new Error(overwriteRefusal(id, sha, over));
  execFileSync("git", ["worktree", "add", "--detach", dir, sha], {
    cwd: repoRoot,
    stdio: "ignore",
  });
  // CI's Node (node.mjs): the checkout's `.nvmrc` names it, and every step runs with its `bin`
  // first on the PATH; the log's first line says which. When it isn't installed, nothing runs.
  const node = projectNode(dir);
  if (node?.bin)
    writeFileSync(
      log,
      `Node ${node.version} (.nvmrc: ${node.major}), ${node.bin}\n`,
    );
  let passed = false;
  let videos = null;
  // The step that failed, with its whole output: every failing test's name and message is in it,
  // however many there are (s89-5's verifier saw only the last 40 lines of the log).
  let failure = null;
  const whole = !slotsNamed(commands);
  // The item's time (times.mjs): each wait for a slot is a `slot` span; the run around them is
  // working time, from its first slot (or its start) to its end.
  let workFrom = new Date().toISOString();
  let worked = false;
  const stateDir = (() => {
    try {
      return shared();
    } catch {
      return null;
    }
  })();
  const takeTimed = (pool) => {
    const asked = new Date().toISOString();
    if (worked) recordAtStation(stateDir, id, "working", workFrom, asked);
    const slot = takePoolSlot(pool, { label: `${id} scenarios` });
    if (slot.waited)
      recordAtStation(stateDir, id, "slot", slot.waitedFrom ?? asked, slot.at, {
        pool,
        run: "scenarios",
      });
    if (worked || slot.waited) workFrom = slot.at ?? new Date().toISOString();
    return slot;
  };
  const step = (cmd, pool = whole ? null : stepPool(cmd, commands)) => {
    const slot = pool ? takeTimed(pool) : null;
    worked = true;
    try {
      const r = run(cmd, dir, log, ports, node?.bin ?? null, env);
      if (!r.ok)
        failure = { command: r.command, exit: r.exit, output: r.output };
      return r.ok;
    } finally {
      slot?.release();
    }
  };
  // A project that names no slotted command: the whole run holds a browser slot, as before.
  const slot = whole ? takeTimed("browser") : null;
  try {
    if (node?.missing) {
      failure = {
        command: `Node ${node.major} (the checkout's .nvmrc)`,
        exit: "none",
        output: node.missing,
      };
      writeFileSync(log, `${node.missing}\n`);
    }
    // A clean checkout: set it up the way a contributor would.
    passed = node?.missing ? false : setup ? step(setup) : true;
    for (const f of manifest.files) {
      const to = join(dir, f.to);
      mkdirSync(dirname(to), { recursive: true });
      cpSync(join(paths.scenarios(id), f.from), to);
    }
    for (const cmd of manifest.commands) if (passed) passed = step(cmd);
    // The project's typecheck (`commands.typecheck`), once, with the scenarios in place: an error
    // in a scenario file is the contract's fault, not the build's (i52).
    if (passed && typecheck) {
      const pool = whole ? null : stepPool(typecheck, commands);
      const held = pool ? takeTimed(pool) : null;
      worked = true;
      try {
        const r = run(typecheck, dir, log, ports, node?.bin ?? null, env);
        if (!r.ok) {
          passed = false;
          const errors = scenarioErrors(
            r.output,
            manifest.files.map((f) => f.to),
          );
          failure = {
            command: r.command,
            exit: r.exit,
            output: r.output,
            ...(errors.length ? { fault: "scenarios", errors } : {}),
          };
        }
      } finally {
        held?.release();
      }
    }
    if (passed && walkthrough && manifest.walkthrough) {
      passed = step(
        `FACTORY_VIDEO=1 ${manifest.walkthrough.command}`,
        whole ? null : "browser",
      );
      videos = join(paths.walkthroughs(id), sha.slice(0, 12));
      const from = join(dir, manifest.walkthrough.videos);
      if (existsSync(from)) cpSync(from, videos, { recursive: true });
      shrinkVideos(videos, log);
    }
  } finally {
    slot?.release();
    recordAtStation(
      stateDir,
      id,
      "working",
      workFrom,
      new Date().toISOString(),
      {
        run: "scenarios",
      },
    );
    if (!keep)
      execFileSync("git", ["worktree", "remove", "--force", dir], {
        cwd: repoRoot,
        stdio: "ignore",
      });
  }
  return { sha, passed, at: new Date().toISOString(), log, videos, failure };
}

// The typecheck's error lines (tsc's) that name a scenario file, in the order printed. tsc prints
// `<path>(<line>,<col>): error TS<code>: <message>`, or with --pretty
// `<path>:<line>:<col> - error TS<code>: <message>`, possibly behind a workspace runner's prefix
// (`@pkg/core:typecheck: `), which is left out of the line kept. A workspace's typecheck prints
// paths relative to its package, so a path that is the end of a scenario's `to` names it.
const TSC_ERROR =
  /(?:^|\s)((\S+?)(?:\(\d+,\d+\): |:\d+:\d+ - )error TS\d+:.*)$/;
// eslint-disable-next-line no-control-regex -- a colour code is an escape character
const ANSI = /\x1b\[[0-9;]*m/g;
const stripAnsi = (s) => s.replace(ANSI, "");
const slashes = (p) => p.replace(/\\/g, "/").replace(/^(?:\.\/)+/, "");
export function isScenarioPath(path, tos) {
  const p = slashes(path);
  return tos.some((t) => {
    const to = slashes(t);
    return (
      to === p ||
      to.endsWith(`/${p}`) ||
      (p.startsWith("/") && p.endsWith(`/${to}`))
    );
  });
}
export function scenarioErrors(output, tos) {
  const errors = [];
  for (const line of stripAnsi(String(output ?? "")).split("\n")) {
    const m = TSC_ERROR.exec(line.trimEnd());
    if (m && isScenarioPath(m[2], tos)) errors.push(m[1]);
  }
  return errors;
}

// What `factory scenarios` prints for a failing run, for the verifier: the step that failed and
// its whole output, so every failing test's name and message is there, however many failed (the
// run's log is in the factory's home, closed to the verifier). Stack frames inside Node itself
// (`node:internal/...`) say nothing about the item and are left out.
//
// A browser step (issue #94) puts the test runner's failures first, each with its title, error and
// location, and leaves out the web server's lines (`[WebServer] ...`, thousands of them in a
// Composable OS run), saying how many; when the web server itself didn't start, its last 40 lines
// are shown, since they say why. A step with no web server lines is reported as it was.
export function failureReport(failure) {
  if (!failure) return "";
  // The scenarios don't typecheck (i52): every error in a scenario file, one per line, first.
  if (failure.fault === "scenarios" && failure.errors?.length)
    return [
      `The scenarios don't typecheck: the fault is the contract's, not the build's (${failure.command}, exit ${failure.exit}).`,
      `The errors in the scenario files (${failure.errors.length}):`,
      "",
      ...failure.errors,
      "",
      "The typecheck's whole output:",
      "",
      stripAnsi(String(failure.output ?? "")).trimEnd() ||
        "(it printed nothing)",
    ].join("\n");
  const lines = String(failure.output ?? "")
    .split("\n")
    // The last frame before an error's own fields ends with their opening brace: keep that.
    .flatMap((l) => {
      const m = NODE_FRAME.exec(l);
      return !m ? [l] : m[2] ? [`${m[1]}{`] : [];
    });
  const head = `The step that failed: ${failure.command} (exit ${failure.exit})`;
  const server = lines.filter((l) => WEB_SERVER.test(l));
  if (!server.length) {
    const output = lines.join("\n").trimEnd();
    return [
      head,
      "Its whole output:",
      "",
      output || "(it printed nothing)",
    ].join("\n");
  }
  const rest = lines.filter((l) => !WEB_SERVER.test(l));
  const dropped = `(${server.length} web server line${server.length > 1 ? "s" : ""} left out)`;
  if (serverDidNotStart(failure.output)) {
    const tail = server.slice(-40);
    return [
      head,
      `The web server didn't start. Its last ${tail.length} lines${server.length > tail.length ? ` (${server.length - tail.length} before them left out)` : ""}:`,
      "",
      ...tail,
      "",
      "The rest of its output:",
      "",
      rest.join("\n").trim() || "(nothing else)",
    ].join("\n");
  }
  const { failures, others } = runnerFailures(rest);
  return [
    head,
    ...(failures.length
      ? [
          `The test runner's failures (${failures.length}):`,
          "",
          ...failures.flatMap((f) => [...f, ""]),
          `The rest of its output, without the web server's lines ${dropped}:`,
        ]
      : [`Its output, without the web server's lines ${dropped}:`]),
    "",
    others.join("\n").trim() || "(nothing else)",
  ].join("\n");
}

// A web server's line, as Playwright prints it (`[WebServer] ...`), with colour codes or not.
// eslint-disable-next-line no-control-regex -- a colour code is an escape character
const WEB_SERVER = /^\s*(?:\x1b\[[0-9;]*m)*\[WebServer\]/;

// Whether Playwright's web server failed to start: "Timed out waiting 120000ms from
// config.webServer", "Process from config.webServer was not able to start" or "... exited early".
export const serverDidNotStart = (output) =>
  /Timed out waiting \d+ms from config\.webServer|Process from config\.webServer (?:was not able to start|exited early)/.test(
    String(output ?? ""),
  );

// Playwright's failures, each a block from its heading (`  1) [desktop] › e2e/a.spec.ts:12:3 ›
// title ───`) to the next heading or the summary (`  3 failed`), and every other line.
const FAILURE_HEAD = /^\s*\d+\) .*›/;
const SUMMARY =
  /^\s*\d+ (?:failed|passed|flaky|skipped|did not run|interrupted)\b/;
function runnerFailures(lines) {
  const failures = [];
  const others = [];
  let block = null;
  for (const l of lines) {
    if (FAILURE_HEAD.test(l)) {
      block = [l.replace(/\s*─+\s*$/, "").trim()];
      failures.push(block);
    } else if (block && SUMMARY.test(l)) {
      block = null;
      others.push(l);
    } else if (block) {
      if (l.trim() || block.at(-1) !== "") block.push(l.trimEnd());
    } else others.push(l);
  }
  for (const b of failures) while (b.at(-1) === "") b.pop();
  return { failures, others };
}
// A frame inside Node ends in its location, `node:PATH:LINE` with an optional `:COL`. Some Node
// versions print a frame without its `at`: then it is `Name (LOCATION)`, or the bare location
// indented. A line that only mentions a module, as `Error: Cannot find module (node:fs)`, or a
// bare location at the start of a line (an uncaught error's header) is not a frame, and stays.
const NODE_LOCATION = String.raw`node:[\w/.-]+:\d+(?::\d+)?`;
const NODE_FRAME = new RegExp(
  String.raw`^(\s*)(?:` +
    String.raw`at (?:async )?(?:[^()]*\()?${NODE_LOCATION}\)?` +
    String.raw`|(?:async )?[^\s()][^()]* \(${NODE_LOCATION}\)` +
    String.raw`|(?<=\s)${NODE_LOCATION}` +
    String.raw`)( \{)?\s*$`,
);

// Walkthroughs are uploaded for the owner to watch, so each is made small first: H.264 at most
// 960 wide, 10 frames a second, no sound, and clips under 2 seconds dropped. App screens are
// mostly still, so a minute is about 200 KB. Without ffmpeg the recordings stay as they are.
// A walkthrough starts on its first scene, not on the sign-in and loading before it: each scene's
// file (`scene-<n>-<width>.json`, written by e2e/factory-scene.ts) holds its `start`, seconds from
// the page's recording, and every video in a folder (one folder per test and width) is cut at the
// earliest start among that folder's scene files, when it is half a second or more.
export function videoCut(folder) {
  let files;
  try {
    files = readdirSync(folder).filter((f) => /^scene-.*\.json$/.test(f));
  } catch {
    return 0;
  }
  let cut = Infinity;
  for (const f of files) {
    try {
      const start = JSON.parse(readFileSync(join(folder, f), "utf8"))?.start;
      if (typeof start === "number" && Number.isFinite(start) && start >= 0)
        cut = Math.min(cut, start);
    } catch {
      // An unreadable scene file names no start.
    }
  }
  return cut !== Infinity && cut >= 0.5 ? cut : 0;
}

export function shrinkVideos(dir, log) {
  if (!existsSync(dir)) return;
  const webms = readdirSync(dir, { recursive: true })
    .map(String)
    .filter((f) => f.endsWith(".webm"));
  for (const f of webms) {
    const from = join(dir, f);
    const to = from.replace(/\.webm$/, ".mp4");
    const cut = videoCut(dirname(from));
    const r = spawnSync(
      "ffmpeg",
      [
        "-y",
        "-loglevel",
        "error",
        // Before -i while re-encoding, the seek is accurate: the first frame is the scene's.
        ...(cut ? ["-ss", cut.toFixed(3)] : []),
        "-i",
        from,
        "-vf",
        "scale='min(960,iw)':-2,fps=10",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "30",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        "-an",
        to,
      ],
      { encoding: "utf8" },
    );
    if (r.status === 0) {
      rmSync(from);
      // A page that opened and closed (a sign-in, a second tab) leaves a blank second or so.
      const d = spawnSync(
        "ffprobe",
        [
          "-v",
          "error",
          "-show_entries",
          "format=duration",
          "-of",
          "csv=p=0",
          to,
        ],
        { encoding: "utf8" },
      );
      if (Number(d.stdout) < 2) rmSync(to);
    } else if (log)
      writeFileSync(
        log,
        `\nffmpeg left ${f} as it was: ${r.stderr ?? r.error}\n`,
        { flag: "a" },
      );
  }
}

// For a project whose script tests (`node --test`) run only when a package.json script names
// them (its config's `scenarios.listTests`: { script, pattern }), unlike test files its runner
// finds on its own. Adds each scenario file the pattern matches to that script's `node --test`
// list; returns the new package.json text, or null when nothing changed.
export const SCRIPT_TESTS = /(^|\/)scripts\/.*\.test\.(mjs|ts)$/;
export function registerScriptTests(
  pkgText,
  files,
  { script = "lint", pattern = SCRIPT_TESTS } = {},
) {
  const pkg = JSON.parse(pkgText);
  const lint = pkg.scripts?.[script];
  if (!lint) return null;
  const parts = lint.split(" && ");
  const at = parts.findIndex((p) => p.startsWith("node --test "));
  if (at < 0) return null;
  const listed = new Set(parts[at].split(" ").slice(2));
  const add = files.filter((f) => pattern.test(f) && !listed.has(f));
  if (!add.length) return null;
  parts[at] = `${parts[at]} ${add.join(" ")}`;
  return pkgText.replace(
    JSON.stringify(lint),
    JSON.stringify(parts.join(" && ")),
  );
}

// The other way: a scenario file the contract removed or renamed after it joined the PR leaves
// the script's `node --test` list. Returns the new package.json text, or null when nothing changed.
export function unregisterScriptTests(
  pkgText,
  files,
  { script = "lint" } = {},
) {
  const pkg = JSON.parse(pkgText);
  const lint = pkg.scripts?.[script];
  if (!lint) return null;
  const parts = lint.split(" && ");
  const at = parts.findIndex((p) => p.startsWith("node --test "));
  if (at < 0) return null;
  const words = parts[at].split(" ");
  const kept = words.filter((w, n) => n < 2 || !files.includes(w));
  if (kept.length === words.length) return null;
  parts[at] = kept.join(" ");
  return pkgText.replace(
    JSON.stringify(lint),
    JSON.stringify(parts.join(" && ")),
  );
}

// What a screen item's walkthrough must record (roles/contract.md): the owner watches it at
// every width (the project's `screens.widths`), so its command runs each width's e2e project.
// Null when fine.
export function walkthroughProblem(manifest, widths = WIDTHS) {
  const cmd = manifest?.walkthrough?.command;
  if (!cmd || !manifest.walkthrough.videos)
    return "a screen item's manifest needs a walkthrough block: { command, videos }";
  const missing = Object.keys(widths).filter(
    (p) => !cmd.includes(`--project=${p}`),
  );
  return missing.length
    ? `the walkthrough must record every width: add ${missing.map((p) => `--project=${p}`).join(" ")} to its command`
    : null;
}
