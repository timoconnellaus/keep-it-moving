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
import { dirname } from "node:path";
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

// The refusal a failing check gives the session: what failed, what fixes it, and its output.
export function checkRefusal(type, { check, status, output }) {
  const lines = String(output ?? "")
    .trimEnd()
    .split("\n");
  const tail = lines.slice(-TAIL).join("\n");
  // The failing tests by name, from anywhere in the output: the tail of a long run is often
  // only warnings or the summary (#221, #226).
  const failing = [
    ...new Set(lines.map((l) => l.trimEnd()).filter((l) => FAILING.test(l))),
  ].slice(0, FAILING_MAX);
  return [
    `${type} needs the project's checks to pass, and this one failed${status == null ? " (it couldn't start)" : ` (exit ${status})`}:`,
    `  run: ${check.run}`,
    check.fix
      ? `  fix: ${check.fix}, commit what it changes, then send ${type} again`
      : `  fix: mend what it reports, commit, then send ${type} again`,
    ...(failing.length ? ["", "failing:", ...failing] : []),
    "",
    lines.length > TAIL
      ? `(its last ${TAIL} lines)\n${tail}`
      : tail || "(no output)",
  ].join("\n");
}
