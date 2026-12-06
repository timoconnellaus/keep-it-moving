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

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { profile } from "./browser.mjs";
import { projectNode } from "./node.mjs";
import { takePoolSlot } from "./slots.mjs";

// How much of a failing check's output the refusal shows: its last lines, as CI's log tail does.
const TAIL = 80;
// Lines that name a failed test: node:test's TAP `not ok` and spec `✖`, vitest's `FAIL` and `×`.
const FAILING = /^\s*(not ok \d+|✖ (?!failing tests)|FAIL\s|×\s|✗\s)/;
const FAILING_MAX = 40;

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
  for (const check of checks ?? []) {
    const skip = skipReason(check, files);
    if (skip) {
      say(`skipped check ${check.run}: ${skip}`);
      continue;
    }
    const { command, args } = checkCommand(check.run, { home });
    const slot = check.slot ? take(check.slot, check) : null;
    let r;
    try {
      r = spawn(command, args, {
        cwd,
        encoding: "utf8",
        env: { ...env, PATH: `${bin}:${env.PATH ?? ""}` },
        maxBuffer: 64 * 1024 * 1024,
      });
    } finally {
      slot?.release();
    }
    if (r.status !== 0) {
      const output = [r.stdout, r.stderr, r.error?.message]
        .filter((x) => typeof x === "string" && x.trim())
        .join("\n");
      return { check, status: r.status ?? null, output };
    }
  }
  return null;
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
        env: { ...env, PATH: `${bin}:${env.PATH ?? ""}` },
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
  const names = failedNames(failed.output);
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
// listed apart from the branch's own, or a line says why main couldn't be checked.
export function checkRefusal(type, { check, status, output }, main = null) {
  const lines = String(output ?? "")
    .trimEnd()
    .split("\n");
  const tail = lines.slice(-TAIL).join("\n");
  // The failing tests by name, from anywhere in the output: the tail of a long run is often
  // only warnings or the summary (#221, #226).
  const shared =
    main && !main.error ? compareWithMain({ output }, main).shared : [];
  const both = new Set(shared);
  const failing = [
    ...new Set(
      lines
        .map((l) => l.trimEnd())
        .filter((l) => FAILING.test(l) && !both.has(testName(l))),
    ),
  ].slice(0, FAILING_MAX);
  return [
    `${type} needs the project's checks to pass, and this one failed${status == null ? " (it couldn't start)" : ` (exit ${status})`}:`,
    `  run: ${check.run}`,
    check.fix
      ? `  fix: ${check.fix}, commit what it changes, then send ${type} again`
      : `  fix: mend what it reports, commit, then send ${type} again`,
    ...(failing.length ? ["", "failing:", ...failing] : []),
    ...(shared.length
      ? [
          "",
          `also failing on main at ${String(main.sha).slice(0, 7)}:`,
          ...shared.slice(0, FAILING_MAX),
        ]
      : []),
    ...(main?.error ? ["", `main couldn't be checked: ${main.error}`] : []),
    "",
    lines.length > TAIL
      ? `(its last ${TAIL} lines)\n${tail}`
      : tail || "(no output)",
  ].join("\n");
}
