// A project's checks (its config's `checks.built`): shell commands the engine runs in the item's
// workspace before it accepts `built` or `fixed` (issue #34). Some checks only a wider test covers
// (Composable OS's API contract guard, on generated files) are easy for a builder to miss, and a
// miss costs a verify bounce; so the factory runs them itself rather than trusting a prompt.
//
// They run in order and stop at the first failure. Each runs under the same macOS sandbox as
// `factory browser` (browser.mjs): the check is the builder's code, and the factory's home stays
// hidden from it. A check with a `slot` takes one in that machine pool first (slots.mjs; issue
// #215), and one with `paths` runs only when the branch's diff from the main branch touches a
// file they match (issue #218).
//
// A check runs with CI=1, so the tests' time limits are CI's, and within a time limit (30 minutes;
// check-timer.mjs). A check whose failing tests its runner names by file (node:test, vitest) runs
// each failing file again, alone, once, before it counts (issue #298): a file that passes alone
// was flaky, is listed as such, and doesn't fail the check. The full output of a failing check is
// kept in a file the refusal names.

import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative } from "node:path";
import { profile } from "./browser.mjs";
import { TIMED_OUT } from "./check-timer.mjs";
import { projectNode } from "./node.mjs";
import { takePoolSlot } from "./slots.mjs";

// How much of a failing check's output the refusal shows: its last lines, as CI's log tail does.
const TAIL = 80;
// Lines that name a failed test: node:test's TAP `not ok` and spec `✖`, vitest's `FAIL` and `×`.
const FAILING = /^\s*(not ok \d+|✖ (?!failing tests)|FAIL\s|×\s|✗\s)/;
const FAILING_MAX = 40;
// How long a check may run before it is stopped (FACTORY_CHECK_TIMEOUT_MS overrides it).
export const CHECK_TIMEOUT_MS = 30 * 60_000;
// More failing files than this is no flake: they aren't run again.
const RERUN_MAX = 5;
const TIMER = join(import.meta.dirname, "check-timer.mjs");

// The command that runs one check: `sandbox-exec -p <profile> /bin/sh -c <run>`.
export function checkCommand(run, { home }) {
  return {
    command: "sandbox-exec",
    args: ["-p", profile(home), "/bin/sh", "-c", run],
  };
}

// Whether the checks' sandbox can start here: macOS's sandbox-exec, outside any other sandbox.
// Inside one (a session's, or the checks' own while they run the engine's tests) a sandbox can't
// be applied again ("sandbox_apply: Operation not permitted"), so tests that start it skip there.
export const canSandbox = (spawn = spawnSync) =>
  process.platform === "darwin" &&
  spawn("sandbox-exec", ["-p", "(version 1)(allow default)", "/usr/bin/true"], {
    stdio: "ignore",
  }).status === 0;

// The files the branch in `cwd` changes since it left `main`: committed since the merge-base with
// origin/<main> (else the local <main>), uncommitted, and untracked. Null when git can't say (no
// repository, no such branch), and then every check runs.
export function changedFiles(cwd, { main = "main", spawn = spawnSync } = {}) {
  const git = (...args) => {
    const r = spawn("git", args, { cwd, encoding: "utf8" });
    return r.status === 0 ? String(r.stdout ?? "") : null;
  };
  const base =
    git("merge-base", "HEAD", `origin/${main}`) ??
    git("merge-base", "HEAD", main);
  if (!base?.trim()) return null;
  const diff = git("diff", "--name-only", "--no-renames", base.trim());
  const untracked = git("ls-files", "--others", "--exclude-standard");
  if (diff === null || untracked === null) return null;
  return [...new Set(`${diff}\n${untracked}`.split("\n").filter(Boolean))];
}

// Why a check with `paths` is skipped on `changed`, or null when it runs: it has no `paths`, git
// couldn't say what changed, or a changed file matches.
export function skipReason(check, changed) {
  if (!check.paths || !changed) return null;
  if (changed.some((f) => check.paths.test(f))) return null;
  return `the branch changes no file it covers (${check.paths})`;
}

// Runs `checks` in order in `cwd`; the first that fails, with its output, or null when all pass.
// `spawn(command, args, options)` is spawnSync's shape (tests pass their own). `changed` is the
// branch's changed files (or a function giving them, called only when a check has `paths`);
// by default `changedFiles(cwd, { main })`. `take(pool, check)` takes a slot for a check with a
// `slot` and returns it with its `release()`; by default the machine's pool's (`takePoolSlot`),
// saying once through `say` when it has to wait.
//
// The checks run on CI's Node (node.mjs): with an `.nvmrc` in `cwd`, that install's `bin` comes
// first on the PATH (NVM_DIR read from `env`); when it isn't installed, no check runs and the
// failure says how to install it. Without one, the engine's own Node's folder comes first.
//
// Each runs with CI=1 and within `timeoutMs`. A failing check whose failing tests are all named
// with their files runs each of those files alone, once, in its slot (`rerunCommand`): the tests
// of a file that passes alone go on `flaky` (an array the caller passes), and when every file
// passes alone the check passes. A failure is `{ check, status, output, outputFile }` and, after
// a rerun, `failing` (the tests that failed again, `{ file, name, key }`); a check cut off by its
// time limit has `timedOut: { ms, unfinished }` (the test files still running). The full output
// is kept in `outputFile`, under `logDir`.
export function runChecks(
  checks,
  {
    cwd,
    home,
    env = process.env,
    spawn = spawnSync,
    main = "main",
    changed = () => (cwd ? changedFiles(cwd, { main }) : null),
    say = console.log,
    label = "check",
    take = (pool, check) =>
      takePoolSlot(pool, { label: `${label}: ${check.run}`, say }),
    flaky = [],
    timeoutMs = Number(process.env.FACTORY_CHECK_TIMEOUT_MS) ||
      CHECK_TIMEOUT_MS,
    logDir = join(tmpdir(), "factory-checks"),
  } = {},
) {
  const node = cwd ? projectNode(cwd, { env }) : null;
  if (node?.missing && checks?.length)
    return {
      check: { run: `Node ${node.major} (the project's .nvmrc)`, fix: null },
      status: null,
      output: node.missing,
    };
  const bin = node?.bin ?? dirname(process.execPath);
  const files = checks?.some((c) => c.paths)
    ? typeof changed === "function"
      ? changed()
      : changed
    : null;
  const runEnv = checkEnv(env, bin);
  const run = (command) => {
    const sandboxed = checkCommand(command, { home });
    const r = spawn(
      process.execPath,
      [TIMER, String(timeoutMs), sandboxed.command, ...sandboxed.args],
      { cwd, encoding: "utf8", env: runEnv, maxBuffer: 64 * 1024 * 1024 },
    );
    return { ...r, ...timedOut(r.stderr) };
  };
  for (const check of checks ?? []) {
    const skip = skipReason(check, files);
    if (skip) {
      say(`skipped check ${check.run}: ${skip}`);
      continue;
    }
    const slot = check.slot ? take(check.slot, check) : null;
    let failure = null;
    try {
      const r = run(check.run);
      if (r.status !== 0) {
        const output = [r.stdout, r.stderr, r.error?.message]
          .filter((x) => typeof x === "string" && x.trim())
          .join("\n");
        failure = { check, status: r.status ?? null, output };
        if (r.timedOut) {
          failure.status = null;
          failure.timedOut = r.timedOut;
        } else {
          const again = rerunAlone(check, output, { cwd, run, say });
          if (again) {
            flaky.push(...again.flaky);
            failure = again.failing.length
              ? { ...failure, failing: again.failing, flaky: again.flaky }
              : null;
          }
        }
      }
    } finally {
      slot?.release();
    }
    if (failure) {
      failure.outputFile = keepOutput(failure, { logDir, label });
      return failure;
    }
  }
  return null;
}

// A check's environment: the project's Node first on PATH, and CI=1, which gives the tests CI's
// time limits. A check run from inside node:test (the engine's own tests) doesn't report to that
// runner as one of its children.
function checkEnv(env, bin) {
  const out = { ...env, CI: env.CI || "1", PATH: `${bin}:${env.PATH ?? ""}` };
  delete out.NODE_TEST_CONTEXT;
  return out;
}

// The time limit's line in a check's stderr (check-timer.mjs): `{ timedOut: { ms, unfinished } }`
// with that line taken off, or nothing.
function timedOut(stderr) {
  const text = String(stderr ?? "");
  const at = text.lastIndexOf(TIMED_OUT);
  if (at < 0) return {};
  try {
    const t = JSON.parse(text.slice(at + TIMED_OUT.length).split("\n")[0]);
    return {
      stderr: text.slice(0, at).trimEnd(),
      timedOut: { ms: t.ms, unfinished: t.unfinished ?? [] },
    };
  } catch {
    return {};
  }
}

// Writes a failing check's full output to a file of its own under `logDir`: its path, or null.
function keepOutput(failure, { logDir, label }) {
  try {
    mkdirSync(logDir, { recursive: true });
    const slug = `${label}-${failure.check.run}`
      .replace(/[^A-Za-z0-9.-]+/g, "-")
      .slice(0, 80);
    const file = join(
      logDir,
      `${new Date().toISOString().replace(/[:.]/g, "-")}-${process.pid}-${slug}.log`,
    );
    writeFileSync(file, `$ ${failure.check.run}\n${failure.output ?? ""}\n`);
    return file;
  } catch {
    return null;
  }
}

// --------------------------------------------------- a failing test file, run again on its own
// The shared helper of issues #298 and #299: a failing test is run again, alone, once, before
// it counts. A test that fails only beside others (a time limit under load, a shared port) is
// a flake, not the change's failure.

// The failing tests a runner's output names with their files, once each: node:test's spec
// reporter lists each under `✖ failing tests:` after a `test at <file>:<line>:<col>` line, its
// TAP reporter (the default when the output isn't a terminal) gives each a `location:`;
// vitest names each `FAIL  <file> > <name>` (a file that fails as a whole, `FAIL  <file>`).
// `{ file, name, key }`: `key` is the name `failedNames` gives it, to compare with main's.
export function failedTests(output, cwd = null) {
  const found = new Map();
  let at = null;
  const rel = (f) => {
    const file = f.replace(/^file:\/\//, "");
    return cwd && isAbsolute(file) ? relative(cwd, file) : file;
  };
  const all = String(output ?? "").split("\n");
  all.forEach((raw, n) => {
    const line = raw.trim();
    const where = /^test at (.+?):\d+:\d+$/.exec(line);
    if (where) {
      at = rel(where[1]);
      return;
    }
    // TAP: `not ok <n> - <name>`, then its YAML block's `location` and `failureType` (a suite
    // whose tests failed is `subtestsFailed`: its tests are listed themselves).
    if (/^not ok \d+/.test(line)) {
      let file = null;
      let suite = false;
      for (const next of all.slice(n + 1)) {
        const l = next.trim();
        if (/^(?:not ok|ok) \d+|^# Subtest:/.test(l)) break;
        const loc = /^location: '(.+?):\d+:\d+'$/.exec(l);
        if (loc) file = rel(loc[1]);
        if (/^failureType: 'subtestsFailed'$/.test(l)) suite = true;
      }
      if (file && !suite) {
        const key = testName(line);
        found.set(key, { file, name: key, key });
      }
      return;
    }
    const v =
      /^FAIL\s+(\S+\.[cm]?[jt]sx?)(?:\s+>\s+(.+?))?(?:\s+\[.*\])?$/.exec(line);
    if (v) {
      const file = rel(v[1]);
      const key = testName(line);
      found.set(key, { file, name: v[2] ? testName(v[2]) : "(the file)", key });
      return;
    }
    if (at && /^✖ /.test(line)) {
      const key = testName(line);
      found.set(key, { file: at, name: key, key });
      at = null;
    }
  });
  return [...found.values()];
}

// How many tests the run says failed (node:test's `ℹ fail <n>` or TAP's `# fail <n>`, vitest's
// `Tests  <n> failed`), or null when it doesn't say.
export function failCount(output) {
  const text = String(output ?? "");
  const m =
    /^\s*(?:ℹ|#) fail (\d+)\s*$/m.exec(text) ??
    /^\s*Tests\s+(\d+) failed/m.exec(text);
  return m ? Number(m[1]) : null;
}

// A shell command's words, honouring single and double quotes.
function words(command) {
  const out = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (let m = re.exec(command); m; m = re.exec(command))
    out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}
const quote = (x) => `'${String(x).replace(/'/g, "'\\''")}'`;

// The command that runs `check`'s `run` on test file `file` alone, or null when the engine can't
// tell how: `npm run <script>` (or `npm test`) read from `cwd`'s package.json, or the command
// itself, when it is one command that runs node:test (`node ... --test <files>`, its files
// swapped for `file`) or vitest (`file` added as its filter).
export function rerunCommand(run, file, { cwd } = {}) {
  let text = String(run ?? "").trim();
  let script = null;
  const npm = /^(?:npm|pnpm|bun|yarn)\s+(?:run\s+)?(\S+)$/.exec(text);
  if (npm) {
    script = npm[1];
    try {
      const pkg = JSON.parse(
        readFileSync(join(cwd ?? ".", "package.json"), "utf8"),
      );
      text = String(pkg.scripts?.[script] ?? "").trim();
    } catch {
      return null;
    }
    if (!text) return null;
  }
  if (/&&|\|\||[;|<>`$]/.test(text)) return null;
  const w = words(text);
  if (w[0] === "node" && w.includes("--test")) {
    const at = w.indexOf("--test");
    const kept = [
      ...w.slice(0, at + 1),
      ...w.slice(at + 1).filter((x) => x.startsWith("-")),
    ];
    return [
      ...kept.map((x) => (/^[\w./=:@-]+$/.test(x) ? x : quote(x))),
      quote(file),
    ].join(" ");
  }
  if (w.includes("vitest"))
    return script
      ? `npm run ${script} -- ${quote(file)}`
      : `${text} ${quote(file)}`;
  return null;
}

// A failing check's failing test files, each run again alone, once, through `run(command)`:
// `{ flaky, failing }` (the tests of the files that passed alone, and of those that failed
// again: as the rerun names them, else as the first run did), or null when the failure can't
// be run again by file (its runner names no file for some failing test, too many files, no way
// to run one file alone).
export function rerunAlone(check, output, { cwd, run, say = console.log }) {
  const tests = failedTests(output, cwd);
  if (!tests.length) return null;
  const count = failCount(output);
  if (
    count != null &&
    tests.filter((t) => t.name !== "(the file)").length < count
  )
    return null;
  const files = [...new Set(tests.map((t) => t.file))];
  if (files.length > RERUN_MAX) return null;
  const commands = files.map((f) => rerunCommand(check.run, f, { cwd }));
  if (commands.some((c) => !c)) return null;
  const flaky = [];
  const failing = [];
  files.forEach((file, n) => {
    say(`${check.run}: ${file} failed; running it again alone`);
    const r = run(commands[n]);
    const mine = tests.filter((t) => t.file === file);
    if (r.status === 0) {
      say(`${file} passes alone: flaky`);
      flaky.push(...mine.map((t) => ({ check: check.run, ...t })));
      return;
    }
    const again = failedTests(
      [r.stdout, r.stderr].filter((x) => typeof x === "string").join("\n"),
      cwd,
    );
    failing.push(...(again.length ? again : mine));
  });
  return { flaky, failing };
}

// ------------------------------------------------------------- a failing check, run on main too
// A check that fails on the branch may fail on main as well (issue #237): then the failure isn't
// the item's, and a builder sent to fix it would fix main's bug in every item at once. So the
// engine runs that check on a clean checkout of origin/<main> and compares the two by the failed
// tests' names.

// A failing line's test name: its marker (`not ok <n> -`, `✖`, `FAIL`, `×`, `✗`) and any
// trailing duration (`(12ms)`, vitest's `12ms`) taken off.
export function testName(line) {
  return String(line)
    .trim()
    .replace(/^not ok \d+\s*(?:-\s*)?/, "")
    .replace(/^(?:✖|×|✗)\s*/, "")
    .replace(/^FAIL\s+/, "")
    .replace(/\s*\(\d+(?:\.\d+)?\s*m?s\)$/, "")
    .replace(/\s+\d+(?:\.\d+)?\s*ms$/, "")
    .trim();
}

// The failed tests a check's output names, once each, in order.
export function failedNames(output) {
  const names = String(output ?? "")
    .split("\n")
    .filter((l) => FAILING.test(l))
    .map(testName)
    .filter(Boolean);
  return [...new Set(names)];
}

// Fetches origin/<main> in `cwd` (the item's workspace): its commit, or why it couldn't.
export function fetchMain(cwd, { main = "main", spawn = spawnSync } = {}) {
  const git = (...args) => spawn("git", args, { cwd, encoding: "utf8" });
  const f = git("fetch", "origin", main);
  if (f.status !== 0)
    return { error: `git fetch origin ${main} failed${why(f)}` };
  for (const ref of [`origin/${main}`, "FETCH_HEAD"]) {
    const r = git("rev-parse", "--verify", "--quiet", `${ref}^{commit}`);
    const sha = String(r.stdout ?? "").trim();
    if (r.status === 0 && /^[0-9a-f]{40,64}$/.test(sha)) return { sha };
  }
  return { error: `origin/${main} has no commit after the fetch` };
}

// A failed command's first line of output, as ": <line>" (or its exit).
function why(r) {
  const line = [r.stderr, r.stdout, r.error?.message]
    .filter((x) => typeof x === "string" && x.trim())
    .join("\n")
    .trim()
    .split("\n")[0];
  return line
    ? `: ${line.slice(0, 200)}`
    : r.status == null
      ? " (it couldn't start)"
      : ` (exit ${r.status})`;
}

// Runs `check` on a clean checkout of main's commit `sha`: a detached worktree of the item's
// workspace (`cwd`) in a fresh folder under the system's temporary folder (the checks' sandbox
// hides the factory's home), set up with `setup` (the project's scenarios.setup, as a scenario
// run is), then the check, whatever its `paths`, on the checkout's CI Node and in its slot. Both
// run under the checks' sandbox. The folder is removed afterwards. Returns
// `{ sha, failed, status, names, output }`, or `{ sha, error }` when main couldn't be checked.
export function checkOnMain(
  check,
  {
    cwd,
    sha,
    home,
    setup = null,
    env = process.env,
    spawn = spawnSync,
    say = console.log,
    label = "check on main",
    take = (pool, c) =>
      takePoolSlot(pool, { label: `${label}: ${c.run}`, say }),
    tmp = tmpdir(),
  } = {},
) {
  const git = (...args) => spawn("git", args, { cwd, encoding: "utf8" });
  let parent;
  try {
    parent = mkdtempSync(join(tmp, "factory-main-"));
  } catch (err) {
    return { sha, error: `no temporary folder: ${err.message}` };
  }
  const dir = join(parent, "main");
  try {
    const add = git("worktree", "add", "--detach", dir, sha);
    if (add.status !== 0)
      return { sha, error: `its checkout failed${why(add)}` };
    const node = projectNode(dir, { env });
    if (node?.missing) return { sha, error: node.missing.split("\n")[0] };
    const bin = node?.bin ?? dirname(process.execPath);
    const sandboxed = (run) => {
      const { command, args } = checkCommand(run, { home });
      return spawn(command, args, {
        cwd: dir,
        encoding: "utf8",
        env: checkEnv(env, bin),
        maxBuffer: 64 * 1024 * 1024,
      });
    };
    if (setup) {
      const s = sandboxed(setup);
      if (s.status !== 0)
        return { sha, error: `its setup (${setup}) failed${why(s)}` };
    }
    const slot = check.slot ? take(check.slot, check) : null;
    let r;
    try {
      r = sandboxed(check.run);
    } finally {
      slot?.release();
    }
    if (r.status == null)
      return { sha, error: `the check couldn't start there${why(r)}` };
    const output = [r.stdout, r.stderr]
      .filter((x) => typeof x === "string" && x.trim())
      .join("\n");
    return {
      sha,
      failed: r.status !== 0,
      status: r.status,
      names: r.status !== 0 ? failedNames(output) : [],
      output,
    };
  } finally {
    git("worktree", "remove", "--force", dir);
    try {
      rmSync(parent, { recursive: true, force: true });
    } catch {
      // Left for the system to clear.
    }
    git("worktree", "prune");
  }
}

// The branch's failure beside main's result (`{ failed, names }`): the tests failing only on the
// branch (`own`) and on both (`shared`), and whether the whole failure is main's (`onMain`). A
// branch output naming no failed test (typecheck, lint) is main's when the check fails on main.
export function compareWithMain(failed, main) {
  const names = failed.failing?.length
    ? [...new Set(failed.failing.map((t) => t.key))]
    : failedNames(failed.output);
  const on = new Set(main?.failed ? (main.names ?? []) : []);
  if (!names.length)
    return { names, own: [], shared: [], onMain: !!main?.failed };
  const own = names.filter((n) => !on.has(n));
  const shared = names.filter((n) => on.has(n));
  return { names, own, shared, onMain: !own.length && !!main?.failed };
}

// What a hold for a check failing on main says: a plain sentence for the owner (also the shared
// issue's title, which is public), the hold's reason and detail naming the check, its failing
// tests and main's commit, and what would have prevented it.
export function mainHoldWords(failed, main, issue = null) {
  const { names } = compareWithMain(failed, main);
  const sha7 = String(main.sha).slice(0, 7);
  const tests = names.length ? ` (${names.join("; ")})` : "";
  return {
    summary: `A project check (${failed.check.run}) fails on the main branch too, so this item waits for one shared fix there.`,
    reason: `factory problem: ${failed.check.run} fails on main too at ${sha7}${tests}: the failure is main's, not this item's${issue ? ` (#${issue})` : ""}`,
    detail: [
      `The check \`${failed.check.run}\` failed on the branch, and fails the same way on a clean checkout of main at ${main.sha}.`,
      "",
      ...(names.length
        ? ["Failing on both:", ...names.map((n) => `- ${n}`)]
        : [
            `It names no failed test; it exits ${main.status ?? "non-zero"} on main.`,
          ]),
      "",
      issue
        ? `The item waits on the shared factory-fix issue #${issue}, and retries when it closes.`
        : "The shared factory-fix issue couldn't be filed.",
    ].join("\n"),
    prevent:
      "main kept passing the project's checks (CI on main, and its fix merged before other items build on it)",
  };
}

// The refusal a failing check gives the session: what failed, what fixes it, and its output.
// `main`, when the check ran on main too (`checkOnMain`): the tests failing on main as well are
// listed apart from the branch's own, or a line says why main couldn't be checked. A failure run
// again by file (`failing`) lists each test that failed again by its file and name, and those
// that passed alone as flaky; one naming no failing test says so; one cut off by its time limit
// says after how long and which test files hadn't finished; the full output's file is named.
export function checkRefusal(type, failure, main = null) {
  const { check, status, output, timedOut: late, outputFile } = failure;
  const lines = String(output ?? "")
    .trimEnd()
    .split("\n");
  const tail = lines.slice(-TAIL).join("\n");
  // The failing tests by name, from anywhere in the output: the tail of a long run is often
  // only warnings or the summary (#221, #226).
  const shared =
    main && !main.error ? compareWithMain(failure, main).shared : [];
  const both = new Set(shared);
  const failing = failure.failing?.length
    ? failure.failing
        .filter((t) => !both.has(t.key))
        .map((t) => `${t.file}: ${t.name}`)
        .slice(0, FAILING_MAX)
    : [
        ...new Set(
          lines
            .map((l) => l.trimEnd())
            .filter((l) => FAILING.test(l) && !both.has(testName(l))),
        ),
      ].slice(0, FAILING_MAX);
  const named = failing.length || shared.length;
  const how = late
    ? ` (it timed out after ${minutes(late.ms)})`
    : status == null
      ? " (it couldn't start)"
      : named
        ? ` (exit ${status})`
        : ` (exit ${status}, no failing test named)`;
  return [
    `${type} needs the project's checks to pass, and this one ${late ? "didn't finish" : "failed"}${how}:`,
    `  run: ${check.run}`,
    check.fix
      ? `  fix: ${check.fix}, commit what it changes, then send ${type} again`
      : `  fix: mend what it reports, commit, then send ${type} again`,
    ...(late
      ? [
          "",
          late.unfinished?.length
            ? `test files not finished after ${minutes(late.ms)}:`
            : "no test file was still running by name when it was stopped",
          ...(late.unfinished ?? []).slice(0, FAILING_MAX),
        ]
      : []),
    ...(failing.length
      ? [
          "",
          failure.failing?.length ? "failing (again, run alone):" : "failing:",
          ...failing,
        ]
      : []),
    ...(failure.flaky?.length
      ? [
          "",
          "flaky (passed run alone):",
          ...failure.flaky.map((t) => `${t.file}: ${t.name}`),
        ]
      : []),
    ...(shared.length
      ? [
          "",
          `also failing on main at ${String(main.sha).slice(0, 7)}:`,
          ...shared.slice(0, FAILING_MAX),
        ]
      : []),
    ...(main?.error ? ["", `main couldn't be checked: ${main.error}`] : []),
    ...(outputFile ? ["", `full output: ${outputFile}`] : []),
    "",
    lines.length > TAIL
      ? `(its last ${TAIL} lines)\n${tail}`
      : tail || "(no output)",
  ].join("\n");
}

const minutes = (ms) =>
  ms >= 60_000
    ? `${Math.round(ms / 60_000)} min`
    : `${Math.round(ms / 1000)} s`;
